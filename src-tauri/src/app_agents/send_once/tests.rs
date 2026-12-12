use super::*;
use crate::identity::IdentityHost;
use nostr::key::PublicKey;
use std::sync::Mutex;
use tokio::sync::Barrier;

const CHANNEL: &str = "7fe01c29-2508-4562-b47f-97d8e7a1efcf";
const OTHER_CHANNEL: &str = "66d2857b-1dd5-4c6d-9bd5-832e4e50f8ef";
const TEXT: &str = "The repairs passed the final inspection.";

fn intent(channel: &str, text: &str) -> Intent {
    Intent::parse(SendOnceInput {
        operation_id: "825ebdaf-c6ec-4024-b5d0-391c9ad2bf6e".into(),
        channel: channel.into(),
        text: text.into(),
    })
    .unwrap()
}

fn agent(key: &Secret, proof: &str) -> AppAgent {
    let owner = nostr::key::Keys::new(nostr::key::SecretKey::from_slice(&[1; 32]).unwrap());
    serde_json::from_value(json!({
        "pubkey": key.pubkey(),
        "relay": "wss://example.org",
        "owner": owner.public_key().to_hex(),
        "auth": json!(["auth", proof]).to_string(),
    }))
    .unwrap()
}

#[derive(Default)]
struct RelayState {
    reservation: Option<Value>,
    message: Option<String>,
    attempts: Vec<String>,
    fail_next: Option<Loss>,
    hide_next_read: bool,
    deny_write: Option<StatusCode>,
}

#[derive(PartialEq, Eq)]
enum Loss {
    ReserveAck,
    MessageAck,
    MessageBeforeCommit,
}

impl RelayState {
    fn take_loss(&mut self, loss: Loss) -> bool {
        if self.fail_next.as_ref() != Some(&loss) {
            return false;
        }
        self.fail_next = None;
        true
    }

    fn reserve(&mut self, bytes: &str) -> Result<(), PostFailure> {
        if self.reservation.is_some() {
            return Err(PostFailure::Refused {
                status: StatusCode::CONFLICT,
                reason: "identity taken".into(),
            });
        }
        self.reservation = Some(serde_json::from_str(bytes).unwrap());
        if self.take_loss(Loss::ReserveAck) {
            self.hide_next_read = true;
            return Err(PostFailure::Unconfirmed);
        }
        Ok(())
    }

    fn publish(&mut self, bytes: &str) -> Result<(), PostFailure> {
        assert!(self.reservation.is_some(), "submitted before reservation");
        self.attempts.push(bytes.into());
        if self.take_loss(Loss::MessageBeforeCommit) {
            return Err(PostFailure::Unconfirmed);
        }
        assert!(self.message.is_none(), "submitted despite exact readback");
        self.message = Some(bytes.into());
        if self.take_loss(Loss::MessageAck) {
            self.hide_next_read = true;
            return Err(PostFailure::Unconfirmed);
        }
        Ok(())
    }
}

#[derive(Default)]
struct SimulatedRelay {
    state: Mutex<RelayState>,
    race: Option<Barrier>,
}

impl PublicationReader for SimulatedRelay {
    async fn query(&self, filter: Value) -> Result<Vec<Value>, String> {
        let mut state = self.state.lock().unwrap();
        if std::mem::take(&mut state.hide_next_read) {
            return Err("simulated read failure".into());
        }
        let events = if filter["artifact"] == "head" {
            state.reservation.clone().filter(|row| {
                let tags = row["tags"].as_array().unwrap();
                tags.contains(&json!(["h", filter["#h"][0]]))
                    && tags.contains(&json!(["d", filter["#d"][0]]))
            })
        } else {
            assert_eq!(filter["consistency"], "strong");
            state.message.as_ref().map(|bytes| {
                let row: Value = serde_json::from_str(bytes).unwrap();
                assert_eq!(row["id"], filter["ids"][0]);
                row
            })
        };
        Ok(events.into_iter().collect())
    }
}

impl PublicationRelay for SimulatedRelay {
    async fn post(&self, event: &SignedEvent) -> Result<(), PostFailure> {
        let artifact = event.event.kind.as_u16() == ARTIFACT_KIND;
        if let Some(race) = self.race.as_ref().filter(|_| artifact) {
            race.wait().await;
        }
        let mut state = self.state.lock().unwrap();
        if let Some(status) = state.deny_write {
            return Err(PostFailure::Refused {
                status,
                reason: "write denied".into(),
            });
        }
        if artifact {
            state.reserve(&event.bytes)
        } else {
            state.publish(&event.bytes)
        }
    }
}

#[tokio::test]
async fn another_device_reads_the_exact_event_after_a_lost_acknowledgement() {
    let key = Secret::generate().unwrap();
    let first = agent(&key, "first device attestation");
    let second = agent(&key, "second device attestation");
    let relay = SimulatedRelay::default();
    relay.state.lock().unwrap().fail_next = Some(Loss::MessageAck);

    let SendOnceReceipt::Unconfirmed {
        event_id: Some(event_id),
    } = send_once(&first, &key, &relay, &intent(CHANNEL, TEXT))
        .await
        .unwrap()
    else {
        panic!("expected the reserved event ID")
    };

    let viewer = IdentityHost::fixture();
    let author = PublicKey::from_hex(key.pubkey()).unwrap();
    assert_eq!(
        confirm::confirm(
            &viewer,
            &relay,
            &intent(CHANNEL, TEXT).slot,
            confirm::ReceiptAudience {
                author,
                viewer: first.owner.clone()
            },
        )
        .await,
        Some(event_id.clone()),
    );

    assert_eq!(
        send_once(&second, &key, &relay, &intent(CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Confirmed { event_id }
    );
    let state = relay.state.lock().unwrap();
    assert_eq!(
        state.attempts.as_slice(),
        std::slice::from_ref(state.message.as_ref().unwrap())
    );
    assert!(!state
        .reservation
        .as_ref()
        .unwrap()
        .to_string()
        .contains(TEXT));
}

#[tokio::test]
async fn restart_recovers_a_lost_reservation_ack_and_replays_the_exact_bytes() {
    let key = Secret::generate().unwrap();
    let first = agent(&key, "first device attestation");
    let second = agent(&key, "second device attestation");
    let relay = SimulatedRelay::default();
    relay.state.lock().unwrap().fail_next = Some(Loss::ReserveAck);
    assert_eq!(
        send_once(&first, &key, &relay, &intent(CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Unconfirmed { event_id: None },
    );
    let reservation = {
        let mut state = relay.state.lock().unwrap();
        assert!(state.attempts.is_empty());
        state.fail_next = Some(Loss::MessageBeforeCommit);
        state.reservation.clone().unwrap()
    };
    let original = intent(CHANNEL, TEXT).open(&key, &reservation).unwrap();

    assert_eq!(
        send_once(&second, &key, &relay, &intent(CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Unconfirmed {
            event_id: Some(original.event.id.to_hex())
        }
    );
    let viewer = IdentityHost::fixture();
    let author = PublicKey::from_hex(key.pubkey()).unwrap();
    assert_eq!(
        confirm::confirm(
            &viewer,
            &relay,
            &intent(CHANNEL, TEXT).slot,
            confirm::ReceiptAudience {
                author,
                viewer: first.owner.clone()
            },
        )
        .await,
        None,
    );
    assert_eq!(relay.state.lock().unwrap().attempts.len(), 1);
    assert_eq!(
        send_once(&second, &key, &relay, &intent(CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Confirmed {
            event_id: original.event.id.to_hex()
        }
    );
    assert_eq!(
        relay.state.lock().unwrap().attempts,
        [original.bytes.clone(), original.bytes]
    );
}

#[tokio::test]
async fn competing_devices_cannot_replace_the_winning_binding() {
    let key = Secret::generate().unwrap();
    let first = agent(&key, "first device attestation");
    let second = agent(&key, "second device attestation");
    let relay = SimulatedRelay {
        race: Some(Barrier::new(2)),
        ..Default::default()
    };
    let a = intent(CHANNEL, TEXT);
    let b = intent(CHANNEL, "The inspection found a fault.");
    let (a, b) = tokio::join!(
        send_once(&first, &key, &relay, &a),
        send_once(&second, &key, &relay, &b)
    );
    let receipts = [a.unwrap(), b.unwrap()];
    assert!(receipts.contains(&SendOnceReceipt::Conflict));
    assert!(receipts
        .iter()
        .any(|r| matches!(r, SendOnceReceipt::Confirmed { .. })));
    assert_eq!(relay.state.lock().unwrap().attempts.len(), 1);
}

#[tokio::test]
async fn the_operation_key_conflicts_across_destinations_and_authors() {
    let key = Secret::generate().unwrap();
    let other = Secret::generate().unwrap();
    let original = agent(&key, "original agent");
    let other_agent = agent(&other, "other agent");
    let relay = SimulatedRelay::default();
    assert!(matches!(
        send_once(&original, &key, &relay, &intent(CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Confirmed { .. }
    ));

    assert_eq!(
        send_once(&original, &key, &relay, &intent(OTHER_CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Conflict
    );
    assert_eq!(
        send_once(&other_agent, &other, &relay, &intent(CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Conflict
    );
    assert_eq!(relay.state.lock().unwrap().attempts.len(), 1);
}

#[tokio::test]
async fn an_expired_reservation_cannot_sign_a_replacement() {
    let key = Secret::generate().unwrap();
    let agent = agent(&key, "agent attestation");
    let intent = intent(CHANNEL, TEXT);
    let relay = SimulatedRelay::default();
    let then = Timestamp::now().as_secs() - REPLAY_WINDOW_SECS - 1;
    let old = SignedEvent::new(
        agent
            .sign_built(&key, 9, TEXT.into(), intent.slot.message_tags(), then)
            .unwrap(),
    )
    .unwrap();
    let artifact = intent.reservation(&agent, &key, &old).unwrap();
    relay.state.lock().unwrap().reservation = Some(serde_json::from_str(&artifact.bytes).unwrap());

    assert_eq!(
        send_once(&agent, &key, &relay, &intent).await.unwrap(),
        SendOnceReceipt::Expired {
            event_id: old.event.id.to_hex()
        }
    );
    assert!(relay.state.lock().unwrap().attempts.is_empty());
    relay.state.lock().unwrap().message = Some(old.bytes);
    assert_eq!(
        send_once(&agent, &key, &relay, &intent).await.unwrap(),
        SendOnceReceipt::Confirmed {
            event_id: old.event.id.to_hex()
        }
    );
}

#[tokio::test]
async fn retry_rechecks_the_destination_write_permission() {
    let key = Secret::generate().unwrap();
    let agent = agent(&key, "agent attestation");
    let relay = SimulatedRelay::default();
    relay.state.lock().unwrap().fail_next = Some(Loss::MessageBeforeCommit);
    let SendOnceReceipt::Unconfirmed {
        event_id: Some(event_id),
    } = send_once(&agent, &key, &relay, &intent(CHANNEL, TEXT))
        .await
        .unwrap()
    else {
        panic!("expected the reserved event ID")
    };
    relay.state.lock().unwrap().deny_write = Some(StatusCode::FORBIDDEN);

    assert_eq!(
        send_once(&agent, &key, &relay, &intent(CHANNEL, TEXT))
            .await
            .unwrap(),
        SendOnceReceipt::Rejected {
            event_id,
            reason: "write denied".into()
        }
    );
    assert!(relay.state.lock().unwrap().message.is_none());
}
