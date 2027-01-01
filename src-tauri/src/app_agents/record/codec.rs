//! The encrypted contents of an agent record (NIP-PMA, kind 30179). Nothing
//! here is an IPC argument or result: a record holds the agent's private key.
use super::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use buzz_agent_controller::{ProtectionBinding, Secret};
use nostr::nips::nip44::v2::{decrypt_to_bytes, encrypt_to_bytes_with_nonce, ConversationKey};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

pub(super) const UNREADABLE: &str = "This agent's record on the relay can't be read";
const MAX_PLAIN: usize = 65_535;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Computer {
    pub id: String,
    pub name: String,
}

pub(super) struct Live {
    pub key: Secret,
    pub runs_on: Computer,
    pub ready: bool,
    pub protection: Option<ProtectionBinding>,
}

pub(super) enum Record {
    Live(Live),
    Deleted,
}

/// A field this build doesn't know may change what the record means, so it
/// makes the record unreadable, which starts nothing.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Wire {
    version: u8,
    agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    runs_on: Option<Computer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ready: Option<bool>,
    /// Always written for a live agent, `null` for none, so a record without
    /// it is unreadable rather than unprotected.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    protection: Option<Option<ProtectionBinding>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    deleted: bool,
}
fn present<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> std::result::Result<Option<Option<ProtectionBinding>>, D::Error> {
    Option::deserialize(value).map(Some)
}
impl Drop for Wire {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

pub(super) fn seal(agent: &str, record: &Record, conversation: &[u8; 32]) -> Result<String> {
    let wire = match record {
        Record::Live(live) => Wire {
            version: 1,
            agent: agent.into(),
            key: Some(live.key.hex().to_string()),
            runs_on: Some(live.runs_on.clone()),
            ready: Some(live.ready),
            protection: Some(live.protection.clone()),
            deleted: false,
        },
        Record::Deleted => Wire {
            version: 1,
            agent: agent.into(),
            key: None,
            runs_on: None,
            ready: None,
            protection: None,
            deleted: true,
        },
    };
    // Not UTF-8, so a command that decrypts to text refuses it instead of
    // returning the key.
    let mut plain = Zeroizing::new(Vec::with_capacity(MAX_PLAIN));
    plain.push(0xff);
    serde_json::to_writer(&mut *plain, &wire).map_err(|_| UNREADABLE)?;
    if plain.len() > MAX_PLAIN {
        return Err("This agent's protection policy is too large to save on the relay".into());
    }
    let mut nonce = [0; 32];
    getrandom::fill(&mut nonce).map_err(|_| "Could not encrypt the agent's record")?;
    let key = ConversationKey::new(*conversation);
    let sealed = encrypt_to_bytes_with_nonce(&key, &plain, nonce).map_err(|_| UNREADABLE)?;
    Ok(STANDARD.encode(sealed))
}

/// Opens `agent`'s record and checks that the key in it is that agent's.
pub(super) fn open(agent: &str, content: &str, conversation: &[u8; 32]) -> Result<Record> {
    let sealed = STANDARD.decode(content).map_err(|_| UNREADABLE)?;
    // The low-level decoder leaves the version to its caller.
    if sealed.first() != Some(&2) {
        return Err(UNREADABLE.into());
    }
    let key = ConversationKey::new(*conversation);
    let plain = Zeroizing::new(decrypt_to_bytes(&key, &sealed).map_err(|_| UNREADABLE)?);
    let json = plain.strip_prefix(&[0xff]).ok_or(UNREADABLE)?;
    let mut wire: Wire = serde_json::from_slice(json).map_err(|_| UNREADABLE)?;
    if wire.version != 1 || wire.agent != agent {
        return Err(UNREADABLE.into());
    }
    if wire.deleted {
        return match (&wire.key, &wire.runs_on, wire.ready, &wire.protection) {
            (None, None, None, None) => Ok(Record::Deleted),
            _ => Err(UNREADABLE.into()),
        };
    }
    let text = Zeroizing::new(wire.key.take().ok_or(UNREADABLE)?);
    let runs_on = wire.runs_on.take().ok_or(UNREADABLE)?;
    if uuid::Uuid::parse_str(&runs_on.id).is_err() || runs_on.name.len() > 256 {
        return Err(UNREADABLE.into());
    }
    let protection = wire.protection.take().ok_or(UNREADABLE)?;
    if let Some(binding) = &protection {
        binding.validate().map_err(|_| UNREADABLE)?;
    }
    Ok(Record::Live(Live {
        key: Secret::parse(&text, agent).map_err(|_| UNREADABLE)?,
        runs_on,
        ready: wire.ready.ok_or(UNREADABLE)?,
        protection,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn live(key: Secret) -> Record {
        Record::Live(Live {
            key,
            runs_on: Computer {
                id: uuid::Uuid::new_v4().to_string(),
                name: "Studio Mac".into(),
            },
            ready: true,
            protection: None,
        })
    }

    #[test]
    fn a_record_opens_only_for_its_agent_and_never_as_text() {
        let key = Secret::generate().unwrap();
        let agent = key.pubkey().to_owned();
        let hex = key.hex();
        let sealed = seal(&agent, &live(key), &[5; 32]).unwrap();
        let Record::Live(opened) = open(&agent, &sealed, &[5; 32]).unwrap() else {
            panic!("not live")
        };
        assert_eq!(opened.key.hex().as_str(), hex.as_str());
        assert!(open(&agent, &sealed, &[6; 32]).is_err());
        let other = Secret::generate().unwrap();
        assert!(open(other.pubkey(), &sealed, &[5; 32]).is_err());
        // A record naming one agent but holding another's key.
        let forged = seal(&agent, &live(other), &[5; 32]).unwrap();
        assert!(open(&agent, &forged, &[5; 32]).is_err());
        assert!(crate::identity::decrypt_with_conversation(&[5; 32], &sealed).is_err());
    }

    #[test]
    fn a_deleted_record_has_no_key_and_an_unknown_field_is_unreadable() {
        let agent = Secret::generate().unwrap().pubkey().to_owned();
        let sealed = seal(&agent, &Record::Deleted, &[5; 32]).unwrap();
        assert!(matches!(
            open(&agent, &sealed, &[5; 32]),
            Ok(Record::Deleted)
        ));
        let encode = |json: String| {
            let plain = [&[0xff][..], json.as_bytes()].concat();
            let key = ConversationKey::new([5; 32]);
            STANDARD.encode(encrypt_to_bytes_with_nonce(&key, &plain, [7; 32]).unwrap())
        };
        let deleted = format!(r#"{{"version":1,"agent":"{agent}","deleted":true}}"#);
        assert!(open(&agent, &encode(deleted.clone()), &[5; 32]).is_ok());
        for json in [
            deleted.replace("true", "true,\"pending\":true"),
            deleted.replace("true", "true,\"ready\":true"),
            deleted.replace("\"version\":1", "\"version\":2"),
            format!(r#"{{"version":1,"agent":"{agent}"}}"#),
        ] {
            assert!(open(&agent, &encode(json), &[5; 32]).is_err());
        }
    }
}
