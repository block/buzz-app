//! Reads and writes the owner's agent records (NIP-PMA, kind 30179) for native
//! code only. Their contents never pass through here decrypted.
use super::{relay_info, request_url, send, verify_signature, Result};
use crate::{federated_identity::FederatedIdentity, identity::IdentityHost};
use serde_json::{json, Value};

pub(crate) const KIND: u16 = 30179;
/// More than an owner has agents; a full page is not proof one is missing.
pub(crate) const PAGE: usize = 500;
const MAX_READ: usize = 16 * 1024 * 1024;

/// Whether the community's relay checks which version a record replaces. An
/// older one would let one computer silently undo another's change.
pub(crate) async fn supported(community: &str) -> Result<bool> {
    let info = relay_info(community).await?;
    Ok(info["supported_extensions"]
        .as_array()
        .is_some_and(|list| list.iter().any(|item| item == "nip-pma")))
}

/// The newest version of each record `owner` has there, or only `agent`'s, from
/// the relay's main database. Anything but a complete, signed answer is an error.
pub(crate) async fn read(
    host: &IdentityHost,
    fi: &FederatedIdentity,
    community: &str,
    owner: &str,
    agent: Option<&str>,
) -> Result<Vec<Value>> {
    let mut filter = json!({
        "kinds": [KIND], "authors": [owner], "limit": PAGE, "consistency": "strong",
    });
    if let Some(agent) = agent {
        filter["#d"] = json!([agent]);
    }
    let answer = send(
        host,
        Some(fi),
        request_url(community, "/query", "POST")?,
        "POST",
        Some(json!([filter]).to_string()),
        true,
        MAX_READ,
    )
    .await?;
    if answer.status != 200 {
        return Err("The relay did not return the agent's record".into());
    }
    let events: Vec<Value> =
        serde_json::from_str(&answer.body).map_err(|_| "The relay returned an invalid record")?;
    for event in &events {
        verify_signature(event)?;
        let found = d_tag(event);
        if event["kind"] != KIND
            || event["pubkey"] != owner
            || found.is_none()
            || agent.is_some_and(|agent| found != Some(agent))
        {
            return Err("The relay returned an invalid record".into());
        }
    }
    Ok(events)
}

pub(crate) fn d_tag(event: &Value) -> Option<&str> {
    event["tags"]
        .as_array()?
        .iter()
        .find(|tag| tag[0] == "d")?
        .get(1)?
        .as_str()
}

/// Sends a signed record. `Err` holds the reason when the relay said no to it
/// for good; a conflict or a missing answer is `Ok`, as only reading the record
/// back tells which version won.
pub(crate) async fn publish(
    host: &IdentityHost,
    fi: &FederatedIdentity,
    community: &str,
    event: &Value,
) -> Result<()> {
    let url = request_url(community, "/events", "POST")?;
    let body = Some(event.to_string());
    match send(host, Some(fi), url, "POST", body, true, 64 * 1024).await {
        Ok(answer)
            if (400..500).contains(&answer.status) && !matches!(answer.status, 408 | 409 | 429) =>
        {
            Err(format!(
                "The relay refused the agent's record: {}",
                answer.body.chars().take(200).collect::<String>()
            ))
        }
        _ => Ok(()),
    }
}
