//! Authenticated, fixed-purpose requests to the native sign-in adapter.
//! No URL, header, response body or credential is accepted from the renderer.
use super::{Result, CHANGED, INVALID, LARGE};
use crate::federated_identity::FederatedIdentity;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;
use uuid::Uuid;

pub(super) const UNAVAILABLE: &str = "Moving agents is unavailable for this account";
pub(super) const CONFLICT: &str = "The transfer changed. Refresh it before trying again.";
pub(super) const LOST_CLAIM: &str =
    "This device no longer holds the transfer. Refresh to check its status.";
const OFFLINE: &str =
    "Could not reach the transfer service. Check the transfer before trying again.";
const SIGN_IN: &str = "Sign in again to move agents";
const LIMITED: &str = "Too many transfers. Try again later.";
const MAX_BODY: usize = 4 * 1024 * 1024;
pub(super) const MAX_ITEM: usize = 2 * 1024 * 1024;
pub(super) const MAX_TOTAL: usize = 32 * 1024 * 1024;
pub(super) const MAX_ITEMS: usize = 200;

pub(super) fn uuid(id: &str) -> Result<()> {
    if Uuid::parse_str(id).is_ok_and(|parsed| parsed.to_string() == id) {
        Ok(())
    } else {
        Err(INVALID.into())
    }
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy, Debug)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(super) enum State {
    Uploading,
    Ready,
    Claimed,
    Completed,
    Canceled,
    Expired,
    ClaimExpired,
    #[serde(skip_deserializing)]
    Unknown,
}

#[derive(Deserialize)]
pub(super) struct Receipt {
    pub transfer_id: String,
    pub owner_pubkey: String,
    pub state: State,
    pub item_count: usize,
    pub item_ids: Vec<String>,
    pub installed_item_ids: Vec<String>,
    pub claim_id: Option<String>,
    pub expires_at: i64,
}

impl Receipt {
    fn validate(&self) -> Result<()> {
        uuid(&self.transfer_id)?;
        if let Some(id) = &self.claim_id {
            uuid(id)?;
        }
        if !(1..=MAX_ITEMS).contains(&self.item_count)
            || self.item_ids.len() > self.item_count
            || self.item_ids.iter().collect::<HashSet<_>>().len() != self.item_ids.len()
            || self.installed_item_ids.iter().collect::<HashSet<_>>().len()
                != self.installed_item_ids.len()
            || self
                .installed_item_ids
                .iter()
                .any(|id| !self.item_ids.contains(id))
            || self.state != State::Completed && !self.installed_item_ids.is_empty()
            || matches!(
                self.state,
                State::Ready | State::Claimed | State::Completed | State::ClaimExpired
            ) && self.item_ids.len() != self.item_count
            || matches!(
                self.state,
                State::Claimed | State::Completed | State::ClaimExpired
            ) && self.claim_id.is_none()
            || self.state == State::Expired && self.claim_id.is_some()
        {
            return Err(INVALID.into());
        }
        for id in &self.item_ids {
            uuid(id)?;
        }
        Ok(())
    }
    pub fn cancelable(&self) -> bool {
        matches!(
            self.state,
            State::Uploading | State::Ready | State::ClaimExpired
        )
    }
    pub fn resumable(&self, id: &str) -> bool {
        matches!(self.state, State::Expired | State::Canceled)
            || self.state == State::Completed
                && self.item_ids.iter().any(|item| item == id)
                && !self.installed_item_ids.iter().any(|item| item == id)
    }
}

#[derive(Deserialize)]
pub(super) struct Listing {
    pub transfers: Vec<Receipt>,
    pub limits: Limits,
}
#[derive(Deserialize)]
pub(super) struct Limits {
    pub max_item_bytes: usize,
    pub max_items_per_transfer: usize,
    pub max_transfer_bytes: usize,
}

#[derive(Deserialize)]
struct Download {
    transfer_id: String,
    item_id: String,
    payload: String,
}

pub(super) struct Client {
    fi: FederatedIdentity,
    revision: String,
    http: reqwest::Client,
    pub owner: String,
}

fn failure(status: u16, bytes: &[u8]) -> &'static str {
    let error: Value = serde_json::from_slice(bytes).unwrap_or(Value::Null);
    match (status, error["error"].as_str()) {
        (404, Some("item_not_found" | "transfer_not_found")) => CONFLICT,
        (404, _) => UNAVAILABLE,
        (401, _) => SIGN_IN,
        (403, Some("owner_mismatch")) => CHANGED,
        (403, _) => UNAVAILABLE,
        (409, Some("limit_reached")) => {
            "Transfer limit reached. Finish an earlier transfer or send fewer agents."
        }
        (409, _) => CONFLICT,
        (413, _) => LARGE,
        (429, _) => LIMITED,
        _ => OFFLINE,
    }
}

impl Client {
    pub fn new(fi: &FederatedIdentity, owner: String) -> Result<Self> {
        if fi.config().is_none() {
            return Err(UNAVAILABLE.into());
        }
        let (_, revision) = fi.authorization().ok_or(SIGN_IN)?;
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| OFFLINE)?;
        Ok(Self {
            fi: fi.clone(),
            revision,
            http,
            owner,
        })
    }

    pub fn current(&self) -> bool {
        self.fi.current(&self.revision)
    }

    async fn post<T: DeserializeOwned>(&self, route: &'static str, body: Value) -> Result<T> {
        // All eight routes are idempotent for an identical request. Wait
        // through one rate window and sign the retry with a fresh proof.
        match self.post_once(route, &body).await {
            Err(error) if error == LIMITED => {
                let cancel = self
                    .fi
                    .cancellation_for(&self.revision)
                    .map_err(|_| CHANGED)?;
                tokio::select! {
                    _ = cancel.cancelled() => Err(CHANGED.into()),
                    _ = tokio::time::sleep(Duration::from_secs(61)) => self.post_once(route, &body).await,
                }
            }
            result => result,
        }
    }
    async fn post_once<T: DeserializeOwned>(&self, route: &'static str, body: &Value) -> Result<T> {
        let (auth, revision) = self.fi.authorization().ok_or(SIGN_IN)?;
        if revision != self.revision {
            return Err(CHANGED.into());
        }
        let cancel = self.fi.cancellation_for(&revision).map_err(|_| CHANGED)?;
        let target = self
            .fi
            .config()
            .ok_or(UNAVAILABLE)?
            .endpoint(&format!("/v1/buzz/agent-transfers/{route}"));
        let request = self
            .http
            .post(target.clone())
            .header("Content-Type", "application/json")
            .body(serde_json::to_vec(body).map_err(|_| INVALID)?);
        let request = auth
            .authorize(request, "POST", &target)
            .await
            .map_err(|_| SIGN_IN)?;
        let read = async {
            let mut response = request.send().await.map_err(|_| OFFLINE)?;
            let status = response.status().as_u16();
            // A definite losing claim is distinct from a missing receipt,
            // a malformed success or an interrupted reply. Only the former
            // authorizes throwing away the inactive receiver's staged copy.
            if route == "complete" && status == 409 {
                return Err(LOST_CLAIM.into());
            }
            let limit = if status == 200 { MAX_BODY } else { 8192 };
            let mut bytes = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| OFFLINE)? {
                if chunk.len() > limit - bytes.len() {
                    return Err(if status == 200 {
                        LARGE
                    } else {
                        failure(status, &[])
                    }
                    .to_owned());
                }
                bytes.extend_from_slice(&chunk);
            }
            if !self.current() {
                return Err(CHANGED.into());
            }
            if status != 200 {
                return Err(failure(status, &bytes).into());
            }
            serde_json::from_slice(&bytes).map_err(|_| INVALID.into())
        };
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(CHANGED.into()),
            result = read => result,
        }
    }

    pub async fn list(&self, id: Option<&str>) -> Result<Listing> {
        let mut result: Listing = self
            .post(
                "list",
                match id {
                    Some(id) => {
                        uuid(id)?;
                        json!({"transfer_id":id})
                    }
                    None => json!({}),
                },
            )
            .await?;
        result.transfers.retain(|r| r.owner_pubkey == self.owner);
        let mut seen = HashSet::new();
        for receipt in &result.transfers {
            receipt.validate()?;
            if !seen.insert(&receipt.transfer_id) || id.is_some_and(|id| id != receipt.transfer_id)
            {
                return Err(INVALID.into());
            }
        }
        Ok(result)
    }

    pub async fn status(&self, id: &str) -> Result<Receipt> {
        self.list(Some(id))
            .await?
            .transfers
            .pop()
            .ok_or_else(|| CONFLICT.into())
    }

    async fn change(
        &self,
        route: &'static str,
        id: &str,
        body: Value,
        expected: State,
    ) -> Result<Receipt> {
        let reply: Receipt = self.post(route, body).await?;
        reply.validate()?;
        if reply.transfer_id != id || reply.owner_pubkey != self.owner || reply.state != expected {
            return Err(CONFLICT.into());
        }
        Ok(reply)
    }

    pub async fn create(&self, id: &str, count: usize) -> Result<()> {
        self.change(
            "create",
            id,
            json!({"transfer_id":id,"owner_pubkey":self.owner,"item_count":count}),
            State::Uploading,
        )
        .await?;
        Ok(())
    }

    pub async fn put(&self, id: &str, item: &str, payload: &str) -> Result<()> {
        let reply = self
            .change(
                "put-item",
                id,
                json!({"transfer_id":id,"item_id":item,"payload":payload}),
                State::Uploading,
            )
            .await?;
        if !reply.item_ids.iter().any(|i| i == item) {
            return Err(INVALID.into());
        }
        Ok(())
    }

    pub async fn ready(&self, id: &str) -> Result<()> {
        self.change("ready", id, json!({"transfer_id":id}), State::Ready)
            .await?;
        Ok(())
    }

    pub async fn claim(&self, id: &str, claim: &str) -> Result<Receipt> {
        let reply = self
            .change(
                "claim",
                id,
                json!({"transfer_id":id,"claim_id":claim,"take_over":false}),
                State::Claimed,
            )
            .await?;
        if reply.claim_id.as_deref() != Some(claim) {
            return Err(CONFLICT.into());
        }
        Ok(reply)
    }

    pub async fn get(&self, id: &str, claim: &str, item: &str) -> Result<String> {
        let reply: Download = self
            .post(
                "get-item",
                json!({"transfer_id":id,"claim_id":claim,"item_id":item}),
            )
            .await?;
        if reply.item_id != item
            || reply.transfer_id != id
            || reply.payload.is_empty()
            || reply.payload.len() > MAX_ITEM
        {
            return Err(INVALID.into());
        }
        Ok(reply.payload)
    }

    pub async fn complete(&self, id: &str, claim: &str, installed: &[String]) -> Result<Receipt> {
        let reply = self
            .change(
                "complete",
                id,
                json!({"transfer_id":id,"claim_id":claim,"installed_item_ids":installed}),
                State::Completed,
            )
            .await?;
        if reply.claim_id.as_deref() != Some(claim)
            || installed.len() != reply.installed_item_ids.len()
            || installed
                .iter()
                .any(|i| !reply.installed_item_ids.contains(i))
        {
            return Err(CONFLICT.into());
        }
        Ok(reply)
    }

    pub async fn cancel(&self, id: &str) -> Result<Receipt> {
        self.change("cancel", id, json!({"transfer_id":id}), State::Canceled)
            .await
    }
}
