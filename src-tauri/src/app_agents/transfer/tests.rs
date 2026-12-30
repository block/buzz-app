use super::*;
use crate::app_agents::tests::{attestation, Gated};
use crate::federated_identity::{
    agent::tests::{enrolled, fixture, issued, issuer, settled},
    testing::signed_in_at,
};
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{body::Incoming, server::conn::http1, service::service_fn, Request, Response};
use serde_json::{json, Value};
use std::{convert::Infallible, sync::Mutex};

/// A loopback adapter, scripted at the wire boundary. It has no ability
/// to decrypt a payload. All identities, grants and credentials are fixtures.
#[derive(Default)]
struct Adapter {
    receipt: Value,
    items: BTreeMap<String, String>,
    lose_ack: bool,
    cancel_at_complete: bool,
    max_item: Option<usize>,
}

impl Adapter {
    fn reply(&mut self, route: &str, body: Value) -> (u16, Value) {
        let receipt = &mut self.receipt;
        if route != "create" && body.get("transfer_id").is_some() {
            assert_eq!(body["transfer_id"], receipt["transfer_id"]);
        }
        match route {
            "list" => {
                return (
                    200,
                    json!({
                        "transfers":if receipt.is_null(){vec![]}else{vec![receipt.clone()]},
                        "limits":{"max_item_bytes":self.max_item.unwrap_or(client::MAX_ITEM),"max_transfer_bytes":33554432,"max_items_per_transfer":200,"max_active_transfers":3}
                    }),
                )
            }
            "create" => {
                assert!(receipt.is_null());
                *receipt = json!({"transfer_id":body["transfer_id"],"owner_pubkey":body["owner_pubkey"],
                    "item_count":body["item_count"],"item_ids":[],"installed_item_ids":[],
                    "state":"UPLOADING","expires_at":1900000000,"claim_id":null});
            }
            "put-item" => {
                let item = body["item_id"].as_str().unwrap();
                self.items
                    .insert(item.into(), body["payload"].as_str().unwrap().into());
                receipt["item_ids"] = json!(self.items.keys().collect::<Vec<_>>());
            }
            "ready" => {
                assert_eq!(receipt["item_count"], self.items.len());
                receipt["state"] = "READY".into();
            }
            "claim" => {
                assert_eq!(receipt["state"], "READY");
                assert_eq!(body["take_over"], false);
                receipt["state"] = "CLAIMED".into();
                receipt["claim_id"] = body["claim_id"].clone();
            }
            "get-item" => {
                assert_eq!(body["claim_id"], receipt["claim_id"]);
                let item = body["item_id"].as_str().unwrap();
                return (
                    200,
                    json!({"transfer_id":body["transfer_id"],"item_id":item,"payload":self.items[item]}),
                );
            }
            "complete" => {
                assert_eq!(body["claim_id"], receipt["claim_id"]);
                self.items.clear();
                if self.cancel_at_complete {
                    receipt["state"] = "CANCELED".into();
                    return (409, json!({"error":"invalid_state","state":"CANCELED"}));
                }
                if receipt["state"] == "COMPLETED" {
                    assert_eq!(receipt["installed_item_ids"], body["installed_item_ids"]);
                }
                receipt["installed_item_ids"] = body["installed_item_ids"].clone();
                receipt["state"] = "COMPLETED".into();
                if std::mem::take(&mut self.lose_ack) {
                    return (503, json!({"error":"lost"}));
                }
            }
            "cancel" => {
                assert_eq!(receipt["state"], "READY");
                self.items.clear();
                receipt["state"] = "CANCELED".into();
            }
            _ => panic!("unexpected route"),
        }
        (200, receipt.clone())
    }
}

async fn server() -> (String, Arc<Mutex<Adapter>>) {
    let adapter = Arc::new(Mutex::new(Adapter::default()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/mount", listener.local_addr().unwrap());
    let shared = adapter.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let service = shared.clone();
            tokio::spawn(async move {
                let handle = service_fn(move |request: Request<Incoming>| {
                    let service = service.clone();
                    async move {
                        let (parts, body) = request.into_parts();
                        assert_eq!(parts.method, "POST");
                        assert_eq!(
                            parts.headers["authorization"],
                            "Bearer fixture-session-token"
                        );
                        assert_eq!(parts.headers["content-type"], "application/json");
                        assert!(!parts.headers.contains_key("content-encoding"));
                        let route = parts
                            .uri
                            .path()
                            .strip_prefix("/mount/v1/buzz/agent-transfers/")
                            .unwrap();
                        let body = body.collect().await.unwrap().to_bytes();
                        let (code, reply) = service
                            .lock()
                            .unwrap()
                            .reply(route, serde_json::from_slice(&body).unwrap());
                        Ok::<_, Infallible>(
                            Response::builder()
                                .status(code)
                                .body(Full::new(Bytes::from(reply.to_string())))
                                .unwrap(),
                        )
                    }
                });
                let _ = http1::Builder::new()
                    .serve_connection(hyper_util::rt::TokioIo::new(stream), handle)
                    .await;
            });
        }
    });
    (base, adapter)
}

fn device(root: &std::path::Path, base: &str, grants: &str) -> TransferHost {
    let mut secret = [0; 32];
    secret[31] = 2;
    let mut host = AppAgentHost::new(
        Ok(root.join("identities.json")),
        Err("unused".into()),
        true,
        fixture(grants.into()).tokens,
    );
    host.credentials = Arc::new(Gated::default());
    TransferHost {
        host,
        state: AgentState::new(Ok(root.join("state"))),
        identity: IdentityHost::fixture_with_secret(secret),
        fi: signed_in_at(base.into()),
    }
}

fn create(device: &TransferHost) -> (AppAgent, Secret) {
    let key = Secret::generate().unwrap();
    let auth = attestation(key.pubkey());
    let prepared = AppAgents::adopt(
        "https://relay.example",
        &auth[1],
        "p/t",
        key,
        "Ada",
        None,
        None,
    )
    .unwrap();
    device
        .host
        .agents()
        .unwrap()
        .commit(prepared, &auth, device.host.credentials.as_ref())
        .unwrap()
}

fn local(row: &AppAgent) -> String {
    json!({"pubkey":row.pubkey,"config":{"instructions":"Read the handbook","model":"model-1","mcpServers":["private-command"],"folder":"/private/path"},
        "attentionEnabled":true,"attention":{"watch/tick":{"slug":"watch/tick","value":{"type":"timer","interest_paused":{"history":{"output":"prior event"},"completed":true}}}},
        "timers":{"watch/tick":{"armedAt":7,"nextDue":9,"used":1,"delivery":"handing-off"}},
        "attentionHistory":{"watch/secret":{"output":"prior event"}}}).to_string()
}
fn keys(row: &AppAgent) -> BTreeSet<String> {
    BTreeSet::from([row.pubkey.clone()])
}

#[tokio::test]
async fn agent_transfer_lost_completion_reply_recovers_only_on_the_winning_device() {
    let (base, adapter) = server().await;
    let (from, to) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let old = device(from.path(), &base, "http://unused");
    let (row, secret) = create(&old);
    let (grant, requests) = issuer(vec![
        (200, enrolled(&row.owner)),
        (200, issued(&row, json!({}))),
    ])
    .await;
    let new = device(to.path(), &base, &grant);
    let record = format!("buzz.agent.v1:{}", row.pubkey);
    old.state.set(&record, Some(&local(&row))).unwrap();
    let old_session = old.session(row.owner.clone(), true).await.unwrap();
    let previous = old
        .host
        .caller_stamp(row.pubkey.clone(), row.relay.clone())
        .await
        .unwrap()
        .1;
    assert!(old.host.hosting.claim(&row.pubkey).unwrap());
    let id = old_session.send(keys(&row)).await.unwrap();
    assert!(!old.host.caller_live(
        &row.pubkey,
        &row.relay,
        previous,
        old.host.caller_retirements()
    ));
    assert!(AppAgents::open(from.path().join("identities.json"))
        .list()
        .unwrap()
        .is_empty());
    assert!(old_session.receive(id.clone()).await.is_err());
    for payload in adapter.lock().unwrap().items.values() {
        assert!(!payload.contains(secret.hex().as_str()));
        assert!(!payload.contains("handbook"));
    }
    adapter.lock().unwrap().lose_ack = true;
    let owner = row.owner.clone();
    let receiver = new.session(owner.clone(), true).await.unwrap();
    assert!(receiver.receive(id.clone()).await.is_err());
    assert!(new.host.agents().unwrap().list().unwrap().is_empty());
    assert!(new.state.read(&record).unwrap().is_none());
    assert!(row.read_key(new.host.credentials.as_ref()).is_err());
    let journal =
        fs::read_to_string(to.path().join(format!("transfers/receiving/{id}.json"))).unwrap();
    assert!(!journal.contains(secret.hex().as_str()));
    assert!(old_session
        .restore(id.clone(), Some(keys(&row)), None)
        .await
        .is_err());
    drop(receiver);
    let third = tempfile::tempdir().unwrap();
    let other = device(third.path(), &base, "http://unused");
    assert!(other
        .session(owner.clone(), true)
        .await
        .unwrap()
        .receive(id.clone())
        .await
        .is_err());
    let receiver = new.session(owner, true).await.unwrap();
    assert!(receiver.list().await.unwrap().transfers[0].can_receive);
    let results = receiver.receive(id.clone()).await.unwrap();
    assert_eq!(results[0].status, "installed");
    assert!(!serde_json::to_string(&results)
        .unwrap()
        .contains(secret.hex().as_str()));
    assert_eq!(
        row.read_key(new.host.credentials.as_ref()).unwrap().hex(),
        secret.hex()
    );
    let saved = new.state.read(&record).unwrap().unwrap();
    assert!(saved.contains("Read the handbook"));
    assert!(saved.contains("uncertain"));
    assert!(saved.contains("completed"));
    assert!(!saved.contains("prior event") && !saved.contains("private"));
    assert!(receiver.list().await.unwrap().transfers.is_empty());
    assert_eq!(settled(requests).await.len(), 2);
    let envs = crate::agent_env::tests::envs().0;
    old_session
        .restore(id, Some(keys(&row)), Some(&envs))
        .await
        .unwrap();
    assert!(row.read_key(old.host.credentials.as_ref()).is_err());
    assert!(row.read_key(new.host.credentials.as_ref()).is_ok());
}

#[tokio::test]
async fn agent_transfer_preflights_size_and_restores_pruned_state_only_after_cancel() {
    let (base, adapter) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let old = device(dir.path(), &base, "http://unused");
    let (row, _) = create(&old);
    let record = format!("buzz.agent.v1:{}", row.pubkey);
    let original = local(&row);
    old.state.set(&record, Some(&original)).unwrap();
    let session = old.session(row.owner.clone(), true).await.unwrap();
    adapter.lock().unwrap().max_item = Some(10);
    assert_eq!(session.send(keys(&row)).await.unwrap_err(), LARGE);
    assert_eq!(old.host.agents().unwrap().list().unwrap().len(), 1);
    adapter.lock().unwrap().max_item = None;
    let id = session.send(keys(&row)).await.unwrap();
    old.state.set(&record, None).unwrap();
    assert!(session
        .restore(id.clone(), Some(keys(&row)), None)
        .await
        .is_err());
    assert!(old.host.agents().unwrap().list().unwrap().is_empty());
    session.restore(id, None, None).await.unwrap();
    assert_eq!(old.host.agents().unwrap().list().unwrap(), [row]);
    assert_eq!(old.state.read(&record).unwrap(), Some(original));
}

#[tokio::test]
async fn agent_transfer_cancel_wins_at_completion_and_no_key_is_installed() {
    let (base, adapter) = server().await;
    let (src, dst) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let old = device(src.path(), &base, "http://unused");
    let new = device(dst.path(), &base, "http://unused");
    let (row, _) = create(&old);
    let sender = old.session(row.owner.clone(), true).await.unwrap();
    let id = sender.send(keys(&row)).await.unwrap();
    adapter.lock().unwrap().cancel_at_complete = true;
    let receiver = new.session(row.owner.clone(), true).await.unwrap();
    assert!(receiver.receive(id.clone()).await.is_err());
    assert!(new.host.agents().unwrap().list().unwrap().is_empty());
    assert!(row.read_key(new.host.credentials.as_ref()).is_err());
    assert!(!dst
        .path()
        .join(format!("transfers/receiving/{id}.json"))
        .exists());
    sender.restore(id, Some(keys(&row)), None).await.unwrap();
    assert_eq!(old.host.agents().unwrap().list().unwrap(), [row]);
}

#[tokio::test]
async fn agent_transfer_repairs_a_copied_identity_and_leaves_a_conflict_on_the_sender() {
    let (base, adapter) = server().await;
    let (from, to) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let old = device(from.path(), &base, "http://unused");
    let (repair, secret) = create(&old);
    fs::copy(
        from.path().join("identities.json"),
        to.path().join("identities.json"),
    )
    .unwrap();
    let (conflict, _) = create(&old);
    let (grant, requests) = issuer(vec![
        (200, enrolled(&repair.owner)),
        (200, issued(&repair, json!({}))),
    ])
    .await;
    let new = device(to.path(), &base, &grant);
    let record = format!("buzz.agent.v1:{}", repair.pubkey);
    let changed = local(&repair).replace("handbook", "local copy");
    old.state.set(&record, Some(&local(&repair))).unwrap();
    new.state.set(&record, Some(&changed)).unwrap();
    let stale = format!("buzz.agent.v1:{}", conflict.pubkey);
    new.state.set(&stale, Some(&local(&conflict))).unwrap();
    let sender = old.session(repair.owner.clone(), true).await.unwrap();
    let id = sender
        .send(BTreeSet::from([
            repair.pubkey.clone(),
            conflict.pubkey.clone(),
        ]))
        .await
        .unwrap();
    let receiver = new.session(repair.owner.clone(), true).await.unwrap();
    let outcomes = receiver.receive(id.clone()).await.unwrap();
    assert!(outcomes
        .iter()
        .any(|r| r.pubkey == repair.pubkey && r.status == "repaired"));
    assert!(outcomes
        .iter()
        .any(|r| r.pubkey == conflict.pubkey && r.status == "blocked"));
    assert_eq!(new.state.read(&record).unwrap(), Some(changed));
    assert_eq!(
        repair
            .read_key(new.host.credentials.as_ref())
            .unwrap()
            .hex(),
        secret.hex()
    );
    assert!(conflict.read_key(new.host.credentials.as_ref()).is_err());
    assert_eq!(
        adapter.lock().unwrap().receipt["installed_item_ids"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(sender
        .restore(id.clone(), Some(keys(&repair)), None)
        .await
        .is_err());
    sender
        .restore(id, Some(keys(&conflict)), None)
        .await
        .unwrap();
    assert_eq!(old.host.agents().unwrap().list().unwrap(), [conflict]);
    settled(requests).await;
}

#[tokio::test]
async fn agent_transfer_an_absent_receipt_or_expired_claim_never_restarts_the_source() {
    let (base, adapter) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let old = device(dir.path(), &base, "http://unused");
    let (row, _) = create(&old);
    let session = old.session(row.owner.clone(), true).await.unwrap();
    let id = session.send(keys(&row)).await.unwrap();
    let mut receipt = adapter.lock().unwrap().receipt.take();
    let paused = session.list().await.unwrap();
    assert_eq!(paused.transfers[0].state, State::Unknown);
    assert!(!paused.transfers[0].can_cancel);
    receipt["state"] = "CLAIM_EXPIRED".into();
    receipt["claim_id"] = Uuid::new_v4().to_string().into();
    adapter.lock().unwrap().receipt = receipt.clone();
    assert!(session
        .restore(id.clone(), Some(keys(&row)), None)
        .await
        .is_err());
    assert!(old.host.agents().unwrap().list().unwrap().is_empty());
    receipt["state"] = "EXPIRED".into();
    receipt["claim_id"] = Value::Null;
    adapter.lock().unwrap().receipt = receipt;
    session.restore(id, Some(keys(&row)), None).await.unwrap();
    assert_eq!(old.host.agents().unwrap().list().unwrap(), [row]);
}

#[tokio::test]
async fn agent_transfer_unknown_route_is_distinct_from_an_unknown_receipt() {
    let (base, requests) = issuer(vec![
        (404, json!({"error":"transfer_not_found"})),
        (404, json!({})),
        (401, json!({"error":"never echo this"})),
    ])
    .await;
    let api = Client::new(&signed_in_at(base), "a".repeat(64)).unwrap();
    assert_eq!(api.list(None).await.err().unwrap(), CONFLICT);
    assert_eq!(api.list(None).await.err().unwrap(), UNAVAILABLE);
    assert!(!api.list(None).await.err().unwrap().contains("never echo"));
    settled(requests).await;
}
