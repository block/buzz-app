use super::*;
use crate::app_agents::tests::{attestation, Gated};
use crate::federated_identity::{
    agent::tests::fixture,
    testing::{acceptor, signed_in},
};
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{body::Incoming, server::conn::http1, service::service_fn, Request, Response};
use serde_json::json;
use std::convert::Infallible;

/// A relay that keeps the newest version of each record and applies the
/// `expected-revision` check, as block/buzz does for kind 30179.
#[derive(Default)]
struct Relay {
    records: HashMap<String, Value>,
    old: bool,
    /// Answers no read or write.
    down: bool,
    /// Stores the next record but loses the answer, and the next read.
    lose: bool,
    accepted: usize,
}

impl Relay {
    fn reply(&mut self, path: &str, body: &[u8]) -> (u16, Value) {
        let extensions = if self.old {
            json!([])
        } else {
            json!(["nip-pma"])
        };
        if path == "/" || path == "/info" {
            return (200, json!({ "supported_extensions": extensions }));
        }
        if self.down {
            return (503, json!({}));
        }
        let body: Value = serde_json::from_slice(body).unwrap();
        if path == "/query" {
            let filter = &body[0];
            assert_eq!(filter["consistency"], "strong");
            let wanted = filter["#d"][0].as_str();
            let found = self.records.iter();
            return (
                200,
                found
                    .filter(|(d, _)| wanted.is_none_or(|wanted| wanted == *d))
                    .map(|(_, event)| event.clone())
                    .collect(),
            );
        }
        assert_eq!(path, "/events");
        let d = relay::d_tag(&body).unwrap().to_owned();
        let tag = |event: &Value| event["tags"][1][1].as_str().unwrap().to_owned();
        let current = self
            .records
            .get(&d)
            .map_or("none", |e| e["id"].as_str().unwrap());
        assert_eq!(body["tags"][1][0], "expected-revision");
        if current == body["id"] {
            return (200, json!({ "accepted": true }));
        }
        if current != tag(&body) {
            return (409, json!({ "error": "conflict: " }));
        }
        self.records.insert(d, body);
        self.accepted += 1;
        if std::mem::take(&mut self.lose) {
            self.down = true;
            return (503, json!({}));
        }
        (200, json!({ "accepted": true }))
    }
}

async fn relay() -> (String, Arc<Mutex<Relay>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let home = format!("wss://{}", listener.local_addr().unwrap());
    let relay = Arc::new(Mutex::new(Relay::default()));
    let (shared, tls) = (relay.clone(), acceptor());
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let (shared, tls) = (shared.clone(), tls.clone());
            tokio::spawn(async move {
                let Ok(stream) = tls.accept(stream).await else {
                    return;
                };
                let handle = service_fn(move |request: Request<Incoming>| {
                    let shared = shared.clone();
                    async move {
                        let path = request.uri().path().to_owned();
                        let body = request.into_body().collect().await.unwrap().to_bytes();
                        let (code, reply) = shared.lock().unwrap().reply(&path, &body);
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
    (home, relay)
}

/// One computer of the fixture owner's. Its ID file is its own, though every
/// one here has this machine's hardware.
struct Device {
    records: RecordHost,
    _dir: tempfile::TempDir,
}
fn device(home: &str) -> Device {
    let dir = tempfile::tempdir().unwrap();
    let mut secret = [0; 32];
    secret[31] = 2;
    let mut host = AppAgentHost::new(
        Ok(dir.path().join("identities.json")),
        Err("unused".into()),
        true,
        fixture("http://127.0.0.1:9".into()).tokens,
    );
    host.credentials = Arc::new(Gated::default());
    fs::create_dir_all(dir.path().join("records")).unwrap();
    fs::write(
        dir.path().join("records/computer.json"),
        json!({ "id": uuid::Uuid::new_v4().to_string(), "machine": null }).to_string(),
    )
    .unwrap();
    Device {
        records: RecordHost::new(
            host,
            IdentityHost::fixture_with_secret(secret),
            signed_in("http://127.0.0.1:9".into(), home, false),
        ),
        _dir: dir,
    }
}
impl Device {
    fn agents(&self) -> AppAgents {
        self.records.host.agents().unwrap()
    }
    fn create(&self, home: &str) -> String {
        let key = buzz_agent_controller::Secret::generate().unwrap();
        let auth = attestation(key.pubkey());
        let prepared = AppAgents::adopt(home, &auth[1], "p/t", key, "Ada", None, None).unwrap();
        let credentials = self.records.host.credentials.as_ref();
        let (row, _) = self.agents().commit(prepared, &auth, credentials).unwrap();
        row.pubkey
    }
    async fn fresh(&self, pubkey: &str) -> Result<Answer> {
        self.records.memory().failures.clear();
        self.records.decide(pubkey, Some(0)).await
    }
    async fn seen(&self, home: &str, pubkey: &str) -> Summary {
        let listing = self.records.list(&https(home)).await.unwrap();
        let mut records = listing.records.into_iter();
        records.find(|record| record.pubkey == pubkey).unwrap()
    }
    async fn take(&self, home: &str, pubkey: &str, revision: String) -> Result<Moved> {
        self.records
            .move_here(Move {
                pubkey: pubkey.into(),
                home: home.into(),
                revision,
                name: "Ada".into(),
                agent_type: "p/t".into(),
                memberships: vec![Membership {
                    relay: home.into(),
                    picture: None,
                    about: Some("Reviews".into()),
                }],
            })
            .await
    }
    fn has_key(&self, pubkey: &str, home: &str) -> bool {
        let row = self.agents().get(pubkey, home);
        row.is_ok_and(|row| row.read_key(self.records.host.credentials.as_ref()).is_ok())
    }
}

fn answer(at: &std::result::Result<Answer, String>) -> &str {
    match at {
        Ok(Answer::Here) => "here",
        Ok(Answer::Elsewhere(_)) => "elsewhere",
        Ok(Answer::Deleted) => "deleted",
        Err(_) => "unsure",
    }
}

#[tokio::test]
async fn an_agent_moves_and_the_old_computer_keeps_only_its_key() {
    let (home, relay) = relay().await;
    let (old, new) = (device(&home), device(&home));
    let ada = old.create(&home);
    assert_eq!(old.seen(&home, &ada).await.state, State::Here);
    let record = new.seen(&home, &ada).await;
    assert_eq!(record.state, State::Elsewhere);
    // A failed read never stops it for good, and never answers.
    relay.lock().unwrap().down = true;
    assert_eq!(answer(&old.fresh(&ada).await), "unsure");
    assert!(old.records.move_away(&ada).await.is_err());
    relay.lock().unwrap().down = false;
    assert_eq!(answer(&old.fresh(&ada).await), "here");
    assert!(!old.records.move_away(&ada).await.unwrap());

    let moved = new.take(&home, &ada, record.revision.clone()).await;
    assert!(matches!(moved, Ok(Moved::Here { .. })), "{moved:?}");
    assert!(new.has_key(&ada, &home));
    assert_eq!(answer(&new.fresh(&ada).await), "here");
    // The old computer still believes its last read until a turn asks again.
    assert_eq!(answer(&old.records.decide(&ada, None).await), "here");
    assert_eq!(answer(&old.fresh(&ada).await), "elsewhere");
    assert!(old.records.move_away(&ada).await.unwrap());
    assert!(old.agents().list().unwrap().is_empty());
    assert_eq!(old.agents().with_moved_away().unwrap().len(), 1);

    // Back again, over the key it kept; an out-of-date offer changes nothing.
    let stale = old.take(&home, &ada, record.revision).await;
    assert!(matches!(stale, Ok(Moved::Changed { .. })));
    let current = old.seen(&home, &ada).await.revision;
    old.take(&home, &ada, current).await.unwrap();
    assert!(old.has_key(&ada, &home));
    assert!(old.agents().moved_away().unwrap().is_empty());
    assert_eq!(answer(&new.fresh(&ada).await), "elsewhere");
}

#[tokio::test]
async fn two_computers_with_a_copied_agent_agree_on_one() {
    let (home, relay) = relay().await;
    let (one, two) = (device(&home), device(&home));
    let ada = one.create(&home);
    let row = one.agents().get(&ada, &home).unwrap();
    let key = row.read_key(one.records.host.credentials.as_ref()).unwrap();
    two.agents()
        .move_here(
            &row.owner,
            std::slice::from_ref(&row),
            &key,
            two.records.host.credentials.as_ref(),
        )
        .unwrap();
    let (a, b) = tokio::join!(one.fresh(&ada), two.fresh(&ada));
    let mut answers = [answer(&a), answer(&b)];
    answers.sort_unstable();
    assert_eq!(answers, ["elsewhere", "here"]);
    assert_eq!(relay.lock().unwrap().accepted, 1);
}

#[tokio::test]
async fn a_move_with_no_answer_settles_from_the_record() {
    let (home, relay) = relay().await;
    let (old, new) = (device(&home), device(&home));
    let ada = old.create(&home);
    old.seen(&home, &ada).await;
    let revision = new.seen(&home, &ada).await.revision;
    relay.lock().unwrap().lose = true;
    assert!(new.take(&home, &ada, revision).await.is_err());
    assert!(new.agents().list().unwrap().is_empty());
    relay.lock().unwrap().down = false;
    let settled = new.records.resume_moves(&https(&home)).await.unwrap();
    assert!(matches!(settled[..], [Moved::Here { .. }]), "{settled:?}");
    assert!(new.has_key(&ada, &home));

    // This time the old computer takes it back before the new one hears.
    let back = device(&home);
    let revision = back.seen(&home, &ada).await.revision;
    relay.lock().unwrap().lose = true;
    assert!(back.take(&home, &ada, revision).await.is_err());
    relay.lock().unwrap().down = false;
    let revision = old.seen(&home, &ada).await.revision;
    old.take(&home, &ada, revision).await.unwrap();
    let settled = back.records.resume_moves(&https(&home)).await.unwrap();
    assert!(matches!(settled[..], [Moved::Changed { .. }]));
    assert!(back.agents().list().unwrap().is_empty());
    assert!(back
        .records
        .resume_moves(&https(&home))
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_delete_wins_and_reaches_a_computer_that_was_offline() {
    let (home, _relay) = relay().await;
    let (old, new) = (device(&home), device(&home));
    let ada = old.create(&home);
    old.seen(&home, &ada).await;
    let revision = new.seen(&home, &ada).await.revision;
    new.take(&home, &ada, revision.clone()).await.unwrap();
    // Deleted from the computer that no longer runs it.
    old.records.delete(&ada).await.unwrap();
    assert_eq!(answer(&new.fresh(&ada).await), "deleted");
    let moved = new.take(&home, &ada, revision).await;
    assert!(matches!(moved, Ok(Moved::Changed { .. })));
    assert_eq!(old.seen(&home, &ada).await.state, State::Deleted);
}

#[tokio::test]
async fn an_older_relay_runs_agents_as_before_and_gets_no_record() {
    let (home, relay) = relay().await;
    relay.lock().unwrap().old = true;
    let device = device(&home);
    let ada = device.create(&home);
    assert_eq!(answer(&device.fresh(&ada).await), "here");
    assert!(!device.records.list(&https(&home)).await.unwrap().supported);
    assert_eq!(relay.lock().unwrap().accepted, 0);
    relay.lock().unwrap().old = false;
    device.records.memory().support.clear();
    assert_eq!(answer(&device.fresh(&ada).await), "here");
    assert_eq!(relay.lock().unwrap().accepted, 1);
    // "No record" after one was seen is never taken for a first run.
    relay.lock().unwrap().records.clear();
    assert_eq!(answer(&device.fresh(&ada).await), "unsure");
    assert_eq!(relay.lock().unwrap().accepted, 1);
}

#[tokio::test]
async fn a_policy_is_saved_in_the_record_before_it_applies() {
    let (home, relay) = relay().await;
    let (old, new) = (device(&home), device(&home));
    for device in [&old, &new] {
        device.agents().upgrade_protection_storage().unwrap();
    }
    let ada = old.create(&home);
    old.seen(&home, &ada).await;
    old.records.host.claim_for_test(&ada);
    let set = |policy: Value| {
        let revision = old.agents().get(&ada, &home).unwrap().protection_revision;
        old.records
            .set_protection(&ada, revision, "guard".into(), Some(policy))
    };
    relay.lock().unwrap().down = true;
    assert!(set(json!({"deny": ["Bash"]})).await.is_err());
    let row = || old.agents().get(&ada, &home).unwrap();
    assert_eq!(row().protection, None);
    relay.lock().unwrap().down = false;
    old.records.memory().failures.clear();
    set(json!({"deny": ["Bash"]})).await.unwrap();
    assert!(row().protection.is_some());
    assert_eq!(answer(&old.fresh(&ada).await), "here");

    let revision = new.seen(&home, &ada).await.revision;
    new.take(&home, &ada, revision).await.unwrap();
    let moved = new.agents().get(&ada, &home).unwrap();
    assert_eq!(moved.protection, row().protection);
    // The old computer can no longer change it.
    assert!(set(json!({})).await.is_err());

    assert_eq!(moved.about.as_deref(), Some("Reviews"));

    // An older Buzz on the new computer changes only its own copy of the
    // policy, which goes to the record rather than being undone.
    let agents = new.agents();
    let policy = || agents.get(&ada, &home).unwrap().protection;
    for changed in [None, moved.protection.clone()] {
        agents.adopt_protection(&ada, changed.as_ref()).unwrap();
        assert_eq!(answer(&new.fresh(&ada).await), "here");
        assert_eq!(policy(), changed);
        assert_eq!(new.seen(&home, &ada).await.protection, changed);
    }
    // One set in the record since is applied here before it answers.
    agents.adopt_protection(&ada, None).unwrap();
    new.records.agree(&ada, &None).await.unwrap();
    assert_eq!(new.fresh(&ada).await.unwrap_err(), PROTECTION);
    assert_eq!(policy(), moved.protection);
    assert_eq!(answer(&new.fresh(&ada).await), "here");
}

#[test]
fn a_policy_is_never_dropped_for_a_record_without_one() {
    let policy = |name: &str| {
        Some(ProtectionBinding {
            provider: name.into(),
            policy: json!({}),
        })
    };
    let (a, b) = (policy("a"), policy("b"));
    let agreed = |binding: &Option<ProtectionBinding>| Agreed {
        binding: binding.clone(),
    };
    assert!(changed_here(None, &a, &None));
    assert!(!changed_here(None, &a, &b));
    assert!(!changed_here(None, &None, &a));
    assert!(changed_here(Some(&agreed(&b)), &a, &None));
    assert!(!changed_here(Some(&agreed(&a)), &a, &None));
    assert!(changed_here(Some(&agreed(&a)), &None, &a));
}

#[tokio::test]
async fn a_kept_key_is_deleted_only_while_the_relay_has_the_record() {
    let (home, relay) = relay().await;
    let (old, new) = (device(&home), device(&home));
    let ada = old.create(&home);
    old.seen(&home, &ada).await;
    let revision = new.seen(&home, &ada).await.revision;
    new.take(&home, &ada, revision).await.unwrap();
    old.records.move_away(&ada).await.unwrap();
    let (envs, _) = crate::agent_env::tests::envs();
    let kept = || old.agents().moved_away().unwrap().len();
    let records = std::mem::take(&mut relay.lock().unwrap().records);
    assert!(old.records.forget(&ada, &envs).await.is_err());
    assert_eq!(kept(), 1);
    relay.lock().unwrap().records = records;
    old.records.forget(&ada, &envs).await.unwrap();
    assert_eq!(kept(), 0);
    // And it can still move back.
    let revision = old.seen(&home, &ada).await.revision;
    let moved = old.take(&home, &ada, revision).await;
    assert!(matches!(
        moved,
        Ok(Moved::Here {
            signed_in: true,
            ..
        })
    ));
}
