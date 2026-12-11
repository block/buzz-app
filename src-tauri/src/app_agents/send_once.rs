//! A create-only NIP-AR artifact reserves one signed message across devices.
//! Only the agent can decrypt the saved outgoing event.
use super::{post_bytes, read, Admission, AppAgent, AppAgentHost, EventBody, PostFailure, Secret};
use nostr::{event::Event, types::Timestamp};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(crate) mod confirm;

const ARTIFACT_KIND: u16 = 45010;
const RESERVATION_TYPE: &str = "buzz.message.publication";
const OPERATION_TAG: &str = "buzz:send-once";
// The relay checks timestamp drift before checking for duplicate messages.
const REPLAY_WINDOW_SECS: u64 = 900;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SendOnceInput {
    operation_id: String,
    channel: String,
    text: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum SendOnceReceipt {
    Confirmed { event_id: String },
    Conflict,
    Unconfirmed { event_id: Option<String> },
    Expired { event_id: String },
    Rejected { event_id: String, reason: String },
}

#[tauri::command]
pub(crate) async fn app_agent_send_once(
    state: tauri::State<'_, AppAgentHost>,
    pubkey: String,
    relay: String,
    input: SendOnceInput,
) -> Result<SendOnceReceipt, String> {
    let intent = Intent::parse(input)?;
    let (agent, key, admission) = state.signer(pubkey, relay).await?;
    let info = crate::relay::relay_info(&agent.relay).await?;
    if !supports_reservations(&info) {
        return Err("This community does not support shared message reservations".into());
    }
    let relay = AgentRelay {
        agent: &agent,
        key: &key,
        admission,
    };
    send_once(&agent, &key, &relay, &intent).await
}

fn supports_reservations(info: &Value) -> bool {
    let artifacts = &info["artifacts"];
    artifacts["version"] == 1
        && artifacts["revision_kind"] == ARTIFACT_KIND
        && artifacts["modes"]
            .as_array()
            .is_some_and(|modes| modes.iter().any(|mode| mode == "head"))
}

struct Intent {
    slot: PublicationSlot,
    text: String,
}

struct PublicationSlot {
    reservation_id: String,
    channel: String,
}

impl Intent {
    fn parse(input: SendOnceInput) -> Result<Self, String> {
        if input.text.trim().is_empty() {
            return Err("Give the message text".into());
        }
        Ok(Self {
            slot: PublicationSlot::parse(&input.operation_id, input.channel)?,
            text: input.text,
        })
    }

    fn sign(&self, agent: &AppAgent, key: &Secret) -> Result<SignedEvent, String> {
        SignedEvent::new(agent.sign(key, 9, self.text.clone(), self.slot.message_tags())?)
    }

    fn reservation(
        &self,
        agent: &AppAgent,
        key: &Secret,
        message: &SignedEvent,
    ) -> Result<SignedEvent, String> {
        let proof = serde_json::to_string(&MessageProof::from(&message.event))
            .map_err(|_| "Invalid publication proof")?;
        let contents = ReservationContents {
            signed_message: key.nip44_encrypt(&agent.pubkey, &message.bytes)?,
            owner_receipt: key.nip44_encrypt(&agent.owner, &proof)?,
        };
        let content = serde_json::to_string(&contents).map_err(|_| "Invalid reservation")?;
        SignedEvent::new(agent.sign(key, ARTIFACT_KIND, content, self.slot.reservation_tags())?)
    }

    async fn recover(
        &self,
        key: &Secret,
        relay: &impl PublicationReader,
    ) -> Result<Reservation, String> {
        let rows = self.slot.read(relay).await?;
        Ok(match rows.as_slice() {
            [] => Reservation::Absent,
            [row] => self
                .open(key, row)
                .map(Box::new)
                .map_or(Reservation::Conflict, Reservation::Saved),
            _ => Reservation::Conflict,
        })
    }

    fn open(&self, key: &Secret, row: &Value) -> Option<SignedEvent> {
        let author = key.pubkey();
        let record = self.slot.record(author, row)?;
        let ciphertext = serde_json::from_str::<ReservationContents>(&record.content)
            .map(|contents| contents.signed_message)
            .unwrap_or(record.content);
        let plaintext = key.nip44_decrypt(author, &ciphertext).ok()?;
        let event = parse_event(serde_json::from_str(&plaintext).ok()?).ok()?;
        if event.content != self.text || !self.slot.matches_message(author, &event) {
            return None;
        }
        Some(SignedEvent {
            event,
            bytes: plaintext.to_string(),
        })
    }
}

impl PublicationSlot {
    fn parse(operation_id: &str, channel: String) -> Result<Self, String> {
        let operation = canonical_uuid(operation_id).ok_or("Invalid operation ID")?;
        canonical_uuid(&channel).ok_or("Invalid channel ID")?;
        // Destination and author belong to the binding, not the slot key.
        let mut hash = Sha256::new();
        hash.update(b"buzz-message-publication-v1\0");
        hash.update(operation.as_bytes());
        let mut id: [u8; 16] = hash.finalize()[..16].try_into().expect("SHA-256 prefix");
        id[6] = (id[6] & 0x0f) | 0x80;
        id[8] = (id[8] & 0x3f) | 0x80;
        Ok(Self {
            reservation_id: Uuid::from_bytes(id).to_string(),
            channel,
        })
    }

    fn message_tags(&self) -> Vec<Vec<String>> {
        vec![
            tag("h", &self.channel),
            tag("audience", "details"),
            tag(OPERATION_TAG, &self.reservation_id),
        ]
    }

    fn reservation_tags(&self) -> Vec<Vec<String>> {
        vec![
            tag("ar", "1"),
            tag("h", &self.channel),
            tag("d", &self.reservation_id),
            tag("type", RESERVATION_TYPE),
            tag("op", "create"),
            tag("title", "Message publication"),
        ]
    }

    fn matches_message(&self, author: &str, event: &Event) -> bool {
        matches_binding(event, 9, author, self.message_tags())
    }

    async fn read(&self, relay: &impl PublicationReader) -> Result<Vec<Value>, String> {
        relay
            .query(json!({
                "artifact": "head", "kinds": [ARTIFACT_KIND], "#d": [&self.reservation_id],
                "#h": [&self.channel], "limit": 1,
            }))
            .await
    }

    fn record(&self, author: &str, row: &Value) -> Option<Event> {
        let record = parse_event(row.clone()).ok()?;
        matches_binding(&record, ARTIFACT_KIND, author, self.reservation_tags()).then_some(record)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReservationContents {
    signed_message: String,
    owner_receipt: String,
}

fn canonical_uuid(value: &str) -> Option<Uuid> {
    Uuid::parse_str(value)
        .ok()
        .filter(|id| !id.is_nil() && id.to_string() == value)
}

fn tag(name: &str, value: &str) -> Vec<String> {
    vec![name.into(), value.into()]
}

fn matches_binding(event: &Event, kind: u16, author: &str, expected: Vec<Vec<String>>) -> bool {
    if (event.kind.as_u16(), event.pubkey.to_hex().as_str()) != (kind, author) {
        return false;
    }
    event
        .tags
        .iter()
        .map(|tag| tag.as_slice())
        .filter(|tag| !matches!(tag.first().map(String::as_str), Some("auth" | "ms")))
        .eq(expected.iter().map(Vec::as_slice))
}

fn parse_event(value: Value) -> Result<Event, String> {
    let event: Event = serde_json::from_value(value).map_err(|_| "Invalid publication event")?;
    event
        .verify()
        .map_err(|_| "Invalid publication signature")?;
    Ok(event)
}

struct SignedEvent {
    event: Event,
    bytes: String,
}

impl SignedEvent {
    fn new(value: Value) -> Result<Self, String> {
        let bytes = serde_json::to_string(&value).map_err(|_| "Invalid publication event")?;
        Ok(Self {
            event: parse_event(value)?,
            bytes,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MessageProof {
    event_id: nostr::event::EventId,
    signature: String,
}

impl From<&Event> for MessageProof {
    fn from(event: &Event) -> Self {
        Self {
            event_id: event.id,
            signature: event.sig.to_string(),
        }
    }
}

impl MessageProof {
    async fn confirmed(
        &self,
        relay: &impl PublicationReader,
        slot: &PublicationSlot,
        author: &str,
    ) -> Result<bool, String> {
        let rows = relay
            .query(json!({
                "ids": [self.event_id.to_hex()], "kinds": [9], "#h": [&slot.channel],
                "limit": 1, "consistency": "strong",
            }))
            .await?;
        match rows.as_slice() {
            [] => Ok(false),
            [row] => {
                let found = parse_event(row.clone())?;
                if (found.id, found.sig.to_string()) != (self.event_id, self.signature.clone())
                    || !slot.matches_message(author, &found)
                {
                    return Err("Readback did not match the reserved message".into());
                }
                Ok(true)
            }
            _ => Err("Readback did not match the reserved message".into()),
        }
    }
}

enum Reservation {
    Absent,
    Saved(Box<SignedEvent>),
    Conflict,
}

async fn send_once(
    agent: &AppAgent,
    key: &Secret,
    relay: &impl PublicationRelay,
    intent: &Intent,
) -> Result<SendOnceReceipt, String> {
    let message = match intent.recover(key, relay).await? {
        Reservation::Saved(message) => *message,
        Reservation::Conflict => return Ok(SendOnceReceipt::Conflict),
        Reservation::Absent => match reserve(agent, key, relay, intent).await? {
            Ok(message) => message,
            Err(receipt) => return Ok(receipt),
        },
    };
    deliver(relay, intent, &message).await
}

async fn reserve(
    agent: &AppAgent,
    key: &Secret,
    relay: &impl PublicationRelay,
    intent: &Intent,
) -> Result<Result<SignedEvent, SendOnceReceipt>, String> {
    let message = intent.sign(agent, key)?;
    let artifact = intent.reservation(agent, key, &message)?;
    let failure = match relay.post(&artifact).await {
        Ok(()) => return Ok(Ok(message)),
        Err(failure) => failure,
    };
    let recovered = match intent.recover(key, relay).await {
        Ok(recovered) => recovered,
        Err(_) => return Ok(Err(SendOnceReceipt::Unconfirmed { event_id: None })),
    };
    match recovered {
        Reservation::Saved(winner) => Ok(Ok(*winner)),
        Reservation::Conflict => Ok(Err(SendOnceReceipt::Conflict)),
        Reservation::Absent => match failure {
            PostFailure::Refused {
                status: StatusCode::CONFLICT,
                ..
            } => Ok(Err(SendOnceReceipt::Conflict)),
            PostFailure::Refused { status, reason } if status.is_client_error() => Err(format!(
                "The community refused the message reservation: {reason}"
            )),
            PostFailure::Local(error) => Err(error),
            _ => Ok(Err(SendOnceReceipt::Unconfirmed { event_id: None })),
        },
    }
}

async fn deliver(
    relay: &impl PublicationRelay,
    intent: &Intent,
    message: &SignedEvent,
) -> Result<SendOnceReceipt, String> {
    let event_id = message.event.id.to_hex();
    let confirmed = || SendOnceReceipt::Confirmed {
        event_id: event_id.clone(),
    };
    let unconfirmed = || SendOnceReceipt::Unconfirmed {
        event_id: Some(event_id.clone()),
    };
    let proof = MessageProof::from(&message.event);
    let author = message.event.pubkey.to_hex();
    match proof.confirmed(relay, &intent.slot, &author).await {
        Ok(true) => return Ok(confirmed()),
        Ok(false) => {}
        Err(_) => return Ok(unconfirmed()),
    }
    if Timestamp::now().as_secs()
        > message
            .event
            .created_at
            .as_secs()
            .saturating_add(REPLAY_WINDOW_SECS)
    {
        return Ok(SendOnceReceipt::Expired { event_id });
    }
    let failure = match relay.post(message).await {
        Ok(()) => return Ok(confirmed()),
        Err(failure) => failure,
    };
    Ok(reconcile_delivery(relay, intent, message, failure).await)
}

async fn reconcile_delivery(
    relay: &impl PublicationRelay,
    intent: &Intent,
    message: &SignedEvent,
    failure: PostFailure,
) -> SendOnceReceipt {
    let event_id = message.event.id.to_hex();
    let unconfirmed = || SendOnceReceipt::Unconfirmed {
        event_id: Some(event_id.clone()),
    };
    let proof = MessageProof::from(&message.event);
    match proof
        .confirmed(relay, &intent.slot, &message.event.pubkey.to_hex())
        .await
    {
        Ok(true) => return SendOnceReceipt::Confirmed { event_id },
        Ok(false) => {}
        Err(_) => return unconfirmed(),
    }
    match failure {
        PostFailure::Refused { status, reason } if status.is_client_error() => {
            SendOnceReceipt::Rejected { event_id, reason }
        }
        PostFailure::Local(reason) => SendOnceReceipt::Rejected { event_id, reason },
        _ => unconfirmed(),
    }
}

trait PublicationReader {
    async fn query(&self, filter: Value) -> Result<Vec<Value>, String>;
}

trait PublicationRelay: PublicationReader {
    async fn post(&self, event: &SignedEvent) -> Result<(), PostFailure>;
}

struct AgentRelay<'a> {
    agent: &'a AppAgent,
    key: &'a Secret,
    admission: Admission,
}

impl PublicationReader for AgentRelay<'_> {
    async fn query(&self, filter: Value) -> Result<Vec<Value>, String> {
        let body = self
            .admission
            .run(
                false,
                read(self.agent, self.key, self.admission.header(), &[filter]),
            )
            .await?;
        serde_json::from_value(body).map_err(|_| "Invalid publication read".into())
    }
}

impl PublicationRelay for AgentRelay<'_> {
    async fn post(&self, event: &SignedEvent) -> Result<(), PostFailure> {
        self.admission
            .run(true, async {
                Ok(post_bytes(
                    self.agent,
                    self.key,
                    self.admission.header(),
                    EventBody {
                        id: &event.event.id.to_hex(),
                        bytes: event.bytes.as_bytes().to_vec(),
                    },
                )
                .await)
            })
            .await
            .map_err(|_| PostFailure::Unconfirmed)?
    }
}

#[cfg(test)]
mod tests;
