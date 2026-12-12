//! Read the owner's encrypted receipt and verify the exact post as the viewer.
//! This path needs the viewer's usual channel access and no agent custody.
use super::{
    supports_reservations, MessageProof, PublicationReader, PublicationSlot, ReservationContents,
};
use crate::federated_identity::FederatedIdentity;
use crate::identity::IdentityHost;
use nostr::{
    key::{PublicKey, SecretKey},
    nips::nip44,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ConfirmSentOnceInput {
    operation_id: String,
    channel_id: String,
    author: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ViewerScope {
    community: String,
    viewer: String,
}

pub(super) struct ReceiptAudience {
    pub(super) author: PublicKey,
    pub(super) viewer: String,
}

#[tauri::command]
pub(crate) async fn app_agent_confirm_sent_once(
    identity: tauri::State<'_, IdentityHost>,
    fi: tauri::State<'_, FederatedIdentity>,
    scope: ViewerScope,
    input: ConfirmSentOnceInput,
) -> Result<Option<String>, String> {
    Ok(async {
        let slot = PublicationSlot::parse(&input.operation_id, input.channel_id).ok()?;
        let author = PublicKey::from_hex(&input.author).ok()?;
        if author.to_hex() != input.author || identity.viewer().await.ok()? != scope.viewer {
            return None;
        }
        let info = crate::relay::relay_info(&scope.community).await.ok()?;
        if !supports_reservations(&info) {
            return None;
        }
        let relay = ViewerRelay {
            identity: identity.inner(),
            fi: fi.inner(),
            community: &scope.community,
        };
        confirm(
            identity.inner(),
            &relay,
            &slot,
            ReceiptAudience {
                author,
                viewer: scope.viewer,
            },
        )
        .await
    }
    .await)
}

pub(super) async fn confirm(
    identity: &IdentityHost,
    relay: &impl PublicationReader,
    slot: &PublicationSlot,
    audience: ReceiptAudience,
) -> Option<String> {
    let author_hex = audience.author.to_hex();
    let rows = slot.read(relay).await.ok()?;
    let [row] = rows.as_slice() else { return None };
    let record = slot.record(&author_hex, row)?;
    let contents: ReservationContents = serde_json::from_str(&record.content).ok()?;
    let expected_viewer = audience.viewer.clone();
    let proof = owner_proof(identity, contents.owner_receipt, audience).await?;
    if !proof.confirmed(relay, slot, &author_hex).await.ok()?
        || identity.viewer().await.ok()? != expected_viewer
    {
        return None;
    }
    Some(proof.event_id.to_hex())
}

async fn owner_proof(
    identity: &IdentityHost,
    ciphertext: String,
    audience: ReceiptAudience,
) -> Option<MessageProof> {
    identity
        .with_key(move |key, current| {
            let invalid = "Publication receipt is unavailable";
            if current != audience.viewer || ciphertext.len() > 1024 {
                return Err(invalid.into());
            }
            let secret = SecretKey::from_slice(key).map_err(|_| invalid)?;
            let plaintext =
                nip44::decrypt(&secret, &audience.author, &ciphertext).map_err(|_| invalid)?;
            serde_json::from_str(&plaintext).map_err(|_| invalid.into())
        })
        .await
        .ok()
}

struct ViewerRelay<'a> {
    identity: &'a IdentityHost,
    fi: &'a FederatedIdentity,
    community: &'a str,
}

impl PublicationReader for ViewerRelay<'_> {
    async fn query(&self, filter: Value) -> Result<Vec<Value>, String> {
        let body =
            crate::relay::read_as_viewer(self.identity, self.fi, self.community, filter).await?;
        serde_json::from_value(body).map_err(|_| "Invalid publication read".into())
    }
}
