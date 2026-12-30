//! No file or transport access. Authentication includes the purpose and
//! coordinates inside *every* piece. Nothing here is an IPC argument/result.
use super::{Result, INVALID, LARGE};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{bufread::GzDecoder, write::GzEncoder, Compression};
use nostr::nips::nip44::v2::{decrypt_to_bytes, encrypt_to_bytes_with_nonce, ConversationKey};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use zeroize::{Zeroize, Zeroizing};

const PIECE: usize = 32 * 1024;
const CLEAR_LIMIT: usize = 32 * 1024 * 1024;
const MAX_CHUNK: usize = 65_535;
const MAX_ENCODED: usize = 87_472;
pub(super) const LOCAL_LIMIT: usize = 72 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    version: u8,
    pieces: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Chunk {
    purpose: String,
    version: u8,
    owner: String,
    transfer_id: String,
    item_id: String,
    index: usize,
    count: usize,
    sha256: String,
    data: String,
}
impl Drop for Chunk {
    fn drop(&mut self) {
        self.data.zeroize();
    }
}

pub(super) struct Context<'a> {
    pub owner: &'a str,
    pub transfer_id: &'a str,
    pub item_id: &'a str,
    pub key: &'a [u8; 32],
}
#[derive(Clone, Copy)]
pub(super) enum Purpose {
    Send,
    Rollback,
}
impl Purpose {
    fn tag(self) -> &'static str {
        match self {
            Self::Send => "buzz-agent-transfer",
            Self::Rollback => "buzz-agent-rollback",
        }
    }
}

impl Context<'_> {
    pub fn seal<T: Serialize>(&self, purpose: Purpose, value: &T, limit: usize) -> Result<String> {
        let plain = Zeroizing::new(serde_json::to_vec(value).map_err(|_| INVALID)?);
        if plain.len() > CLEAR_LIMIT {
            return Err(LARGE.into());
        }
        let mut gzip = Zeroizing::new(Vec::new());
        let mut encoder = GzEncoder::new(&mut *gzip, Compression::default());
        encoder.write_all(&plain).map_err(|_| INVALID)?;
        encoder.finish().map_err(|_| INVALID)?;
        drop(plain);
        let key = ConversationKey::new(*self.key);
        let sha256 = hex::encode(Sha256::digest(&*gzip));
        let mut pieces = Vec::new();
        let mut total = 0;
        for (index, bytes) in gzip.chunks(PIECE).enumerate() {
            let chunk = Chunk {
                purpose: purpose.tag().into(),
                version: 1,
                owner: self.owner.into(),
                transfer_id: self.transfer_id.into(),
                item_id: self.item_id.into(),
                index,
                count: gzip.len().div_ceil(PIECE),
                sha256: sha256.clone(),
                data: STANDARD.encode(bytes),
            };
            // A transfer isn't a text record. Even an owner-to-self text
            // decryptor must reject these bytes before returning plaintext.
            let mut clear = Zeroizing::new(vec![0xff]);
            serde_json::to_writer(&mut *clear, &chunk).map_err(|_| INVALID)?;
            if clear.len() > MAX_CHUNK {
                return Err(LARGE.into());
            }
            let mut nonce = [0; 32];
            getrandom::fill(&mut nonce).map_err(|_| "Could not create a secure agent transfer")?;
            let sealed = encrypt_to_bytes_with_nonce(&key, &clear, nonce).map_err(|_| INVALID)?;
            let text = STANDARD.encode(sealed);
            total += text.len();
            if total > limit {
                return Err(LARGE.into());
            }
            pieces.push(text);
        }
        let result =
            serde_json::to_string(&Envelope { version: 1, pieces }).map_err(|_| INVALID)?;
        if result.len() > limit {
            return Err(LARGE.into());
        }
        Ok(result)
    }

    pub fn open<T: DeserializeOwned>(
        &self,
        purpose: Purpose,
        body: &str,
        limit: usize,
    ) -> Result<T> {
        if body.len() > limit {
            return Err(LARGE.into());
        }
        let envelope: Envelope = serde_json::from_str(body).map_err(|_| INVALID)?;
        let count = envelope.pieces.len();
        if envelope.version != 1 || count == 0 || count > CLEAR_LIMIT / PIECE + 2 {
            return Err(INVALID.into());
        }
        let key = ConversationKey::new(*self.key);
        let mut gzip = Zeroizing::new(Vec::new());
        let mut digest = None;
        for (index, text) in envelope.pieces.iter().enumerate() {
            if text.len() > MAX_ENCODED {
                return Err(INVALID.into());
            }
            let sealed = STANDARD.decode(text).map_err(|_| INVALID)?;
            // The low-level decoder leaves version checking to the caller.
            if sealed.first() != Some(&2) {
                return Err(INVALID.into());
            }
            let clear = Zeroizing::new(decrypt_to_bytes(&key, &sealed).map_err(|_| INVALID)?);
            let chunk: Chunk = serde_json::from_slice(clear.strip_prefix(&[0xff]).ok_or(INVALID)?)
                .map_err(|_| INVALID)?;
            if chunk.purpose != purpose.tag()
                || chunk.version != 1
                || chunk.owner != self.owner
                || chunk.transfer_id != self.transfer_id
                || chunk.item_id != self.item_id
                || chunk.index != index
                || chunk.count != count
                || digest.get_or_insert_with(|| chunk.sha256.clone()) != &chunk.sha256
            {
                return Err(INVALID.into());
            }
            let part = Zeroizing::new(STANDARD.decode(&chunk.data).map_err(|_| INVALID)?);
            if part.is_empty() || part.len() > PIECE || (index + 1 < count && part.len() != PIECE) {
                return Err(INVALID.into());
            }
            gzip.extend_from_slice(&part);
        }
        if digest != Some(hex::encode(Sha256::digest(&*gzip))) {
            return Err(INVALID.into());
        }
        let mut input = gzip.as_slice();
        let mut plain = Zeroizing::new(Vec::new());
        GzDecoder::new(&mut input)
            .take(CLEAR_LIMIT as u64 + 1)
            .read_to_end(&mut plain)
            .map_err(|_| INVALID)?;
        if !input.is_empty() || plain.len() > CLEAR_LIMIT {
            return Err(INVALID.into());
        }
        serde_json::from_slice(&plain).map_err(|_| INVALID.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn agent_transfer_round_trip_binds_owner_slot_order_and_purpose() {
        let context = Context {
            owner: "owner",
            transfer_id: "transfer",
            item_id: "item",
            key: &[5; 32],
        };
        // Distinct data so even after compression this spans several pieces.
        let body = (0u32..5000)
            .map(|i| hex::encode(Sha256::digest(i.to_be_bytes())))
            .collect::<String>();
        let limit = 1024 * 1024;
        let text = context.seal(Purpose::Send, &body, limit).unwrap();
        let receive = |context: &Context, payload: &str| {
            context.open::<String>(Purpose::Send, payload, limit)
        };
        assert_eq!(receive(&context, &text).unwrap(), body);
        assert!(context.seal(Purpose::Send, &body, 1024).is_err());
        assert!(context
            .open::<String>(Purpose::Rollback, &text, limit)
            .is_err());
        for wrong in [
            Context {
                owner: "other",
                ..context
            },
            Context {
                item_id: "other",
                ..context
            },
            Context {
                transfer_id: "other",
                ..context
            },
            Context {
                key: &[6; 32],
                ..context
            },
        ] {
            assert!(receive(&wrong, &text).is_err());
        }
        let mut envelope: Envelope = serde_json::from_str(&text).unwrap();
        assert!(envelope.pieces.len() > 2);
        // Text record APIs must never decode an agent-key payload.
        assert!(
            crate::identity::decrypt_with_conversation(context.key, &envelope.pieces[0]).is_err()
        );
        envelope.pieces.swap(0, 1);
        assert!(receive(&context, &serde_json::to_string(&envelope).unwrap()).is_err());
        envelope.pieces.swap(0, 1);
        envelope.pieces.pop();
        assert!(receive(&context, &serde_json::to_string(&envelope).unwrap()).is_err());
    }
}
