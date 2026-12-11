use super::{hex_key, origin, validation::validate_event, Result};
use crate::identity::{ArtifactSourceIdentity, EventTemplate, IdentityHost};
use nostr::{event::Event, key::PublicKey};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const COMMAND_KIND: u16 = 45012;
const MAX_COMMAND_BYTES: usize = 4_096;

#[derive(Deserialize)]
pub(crate) struct Signer {
    community: String,
    viewer: String,
    relay_author: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Command {
        channel: Uuid,
        command: Command,
    },
    Revision {
        event: EventTemplate,
        binding: Declaration,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Command {
    Reserve {
        scope: Uuid,
        operation: Uuid,
        resource: String,
        mode: Mode,
        #[serde(skip_serializing_if = "Option::is_none")]
        proof: Option<Box<Event>>,
    },
    Release {
        scope: Uuid,
        operation: Uuid,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Mode {
    Dispatch,
    Sweep,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum Declaration {
    Bound(Binding),
    Unbound(Unbound),
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Unbound {
    Unbound,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Binding {
    scope: Uuid,
    resource: String,
    source: String,
    worker: String,
    channel: Uuid,
    root: Option<String>,
    archived: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    dispatch: Option<Uuid>,
}

fn invalid() -> String {
    "Invalid artifact source request".into()
}

impl Command {
    fn event(self, channel: Uuid) -> Result<EventTemplate> {
        let (scope, operation) = match &self {
            Self::Reserve {
                scope,
                operation,
                resource,
                mode,
                proof,
            } => {
                if !hex_key(resource) || matches!(mode, Mode::Sweep) != proof.is_some() {
                    return Err(invalid());
                }
                (scope, operation)
            }
            Self::Release { scope, operation } => (scope, operation),
        };
        if [*scope, *operation, channel].iter().any(Uuid::is_nil) {
            return Err(invalid());
        }
        let content = serde_json::to_string(&self).map_err(|_| invalid())?;
        if content.len() > MAX_COMMAND_BYTES {
            return Err(invalid());
        }
        Ok(EventTemplate {
            created_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| invalid())?
                .as_secs(),
            kind: COMMAND_KIND,
            content,
            tags: vec![vec!["h".into(), channel.to_string()]],
        })
    }
}

impl Declaration {
    fn plaintext(self) -> Result<Option<String>> {
        let Self::Bound(binding) = self else {
            return Ok(None);
        };
        let ids = [Some(binding.scope), Some(binding.channel), binding.dispatch];
        if ids.into_iter().flatten().any(|id| id.is_nil()) {
            return Err(invalid());
        }
        let keys = [
            Some(binding.resource.as_str()),
            Some(binding.worker.as_str()),
            binding.root.as_deref(),
        ];
        if keys.into_iter().flatten().any(|value| !hex_key(value)) {
            return Err(invalid());
        }
        if !(1..=1024).contains(&binding.source.len()) || binding.source.contains('\0') {
            return Err(invalid());
        }
        serde_json::to_string(&binding)
            .map(Some)
            .map_err(|_| invalid())
    }
}

#[tauri::command]
pub(crate) async fn relay_artifact_source_sign(
    host: tauri::State<'_, IdentityHost>,
    signer: Signer,
    request: Request,
) -> Result<serde_json::Value> {
    origin(&signer.community)?;
    if !hex_key(&signer.relay_author) || !hex_key(&signer.viewer) {
        return Err(invalid());
    }
    match request {
        Request::Command { channel, command } => host.sign(command.event(channel)?).await,
        Request::Revision { event, binding } => {
            if event.kind != 45010
                || event.tags.iter().any(|tag| {
                    matches!(
                        tag.first().map(String::as_str),
                        None | Some("ar-source" | "auth" | "ms" | "client-id")
                    )
                })
            {
                return Err(invalid());
            }
            validate_event(&signer.community, &event)?;
            let identity = ArtifactSourceIdentity {
                viewer: signer.viewer,
                relay: PublicKey::from_hex(&signer.relay_author).map_err(|_| invalid())?,
            };
            host.sign_source_revision(identity, event, binding.plaintext()?)
                .await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nostr::{key::Keys, nips::nip44};
    use serde_json::json;

    #[tokio::test]
    async fn source_revision_signs_the_opaque_declaration_for_the_relay() {
        let owner = IdentityHost::fixture();
        let viewer = "1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f";
        let relay = Keys::generate();
        let expected = json!({
            "scope": "7519bd4c-ebe4-4fec-8b70-28efac5254f3",
            "channel": "71b6981b-aa4f-40de-b896-d97b5c4047b8",
            "resource": "a".repeat(64),
            "worker": "b".repeat(64),
            "source": "  opaque é  ",
            "root": null,
            "archived": true
        });
        let binding: Declaration = serde_json::from_value(expected.clone()).unwrap();
        let event = EventTemplate {
            created_at: 123,
            kind: 45010,
            tags: vec![],
            content: "{}".into(),
        };
        let signed: Event = serde_json::from_value(
            owner
                .sign_source_revision(
                    ArtifactSourceIdentity {
                        viewer: viewer.into(),
                        relay: relay.public_key(),
                    },
                    event,
                    binding.plaintext().unwrap(),
                )
                .await
                .unwrap(),
        )
        .unwrap();
        signed.verify().unwrap();
        let tag = signed.tags.iter().next().unwrap().as_slice();
        assert_eq!(tag[0], "ar-source");
        let decoded = nip44::decrypt(relay.secret_key(), &signed.pubkey, &tag[1]).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&decoded).unwrap(),
            expected
        );
    }
}
