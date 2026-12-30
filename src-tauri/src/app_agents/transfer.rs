//! Native custody for moving local agents. IPC accepts identifiers only.
//! A sender disappears from the ordinary identity list before upload. A
//! receiver stages ciphertext and cannot activate before a winning receipt.
mod client;
mod codec;
mod receive;
mod source;
mod storage;
#[cfg(test)]
mod tests;

use super::{blocking, lock, open_lock, AppAgent, AppAgentHost, AppAgents, Secret};
use crate::{
    agent_env::AgentEnvs, agent_state::AgentState, federated_identity::FederatedIdentity,
    identity::IdentityHost,
};
use buzz_agent_controller::PausedAgent;
use client::{Client, Receipt, State, CONFLICT, UNAVAILABLE};
use codec::{Context, Purpose};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    path::PathBuf,
    sync::Arc,
};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

type Result<T> = std::result::Result<T, String>;
const CHANGED: &str = "Your identity changed. Sign in again to move agents.";
const INVALID: &str = "Could not verify the agent transfer";
const LARGE: &str = "Transfer too large. Select fewer agents or reduce the agent's local data.";
const BUSY: &str =
    "Another agent operation is in progress. Quit other copies of Buzz and try again.";
const STORAGE: &str = "Could not save or read the local agent transfer";
const KEY: &str = "Unlock this device's credential store and check each agent's key";
const CANCELED: &str = "Agent transfer canceled";

#[derive(Clone)]
pub(crate) struct TransferHost {
    pub host: AppAgentHost,
    pub state: AgentState,
    pub identity: IdentityHost,
    pub fi: FederatedIdentity,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    available: bool,
    transfers: Vec<Transfer>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Transfer {
    transfer_id: String,
    state: State,
    item_count: usize,
    expires_at: Option<i64>,
    direction: &'static str,
    can_receive: bool,
    can_cancel: bool,
    items: Vec<Item>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    item_id: String,
    pubkey: String,
    name: String,
    installed: bool,
}

#[derive(Serialize)]
pub(crate) struct Outcome {
    pubkey: String,
    name: String,
    status: &'static str,
    message: &'static str,
}

/// Never serialize this outside the encrypted codec.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Package {
    rows: Vec<AppAgent>,
    secret: String,
    records: storage::Records,
}
impl Drop for Package {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

fn selected(pubkeys: Vec<String>) -> Result<BTreeSet<String>> {
    let count = pubkeys.len();
    let keys: BTreeSet<_> = pubkeys.into_iter().collect();
    if !(1..=client::MAX_ITEMS).contains(&count)
        || keys.len() != count
        || keys
            .iter()
            .any(|p| p.len() != 64 || !p.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f')))
    {
        return Err(INVALID.into());
    }
    Ok(keys)
}

fn validate<'a>(owner: &str, rows: &'a [AppAgent]) -> Result<&'a AppAgent> {
    let first = AppAgents::validate_transfer(owner, rows).map_err(|_| INVALID)?;
    for row in rows {
        crate::relay_policy::allowed(&row.relay)
            .map_err(|_| "A community isn't allowed on this device")?;
    }
    Ok(first)
}

type Key = Arc<Zeroizing<[u8; 32]>>;

struct Session {
    local: TransferHost,
    api: Client,
    root: PathBuf,
    _exclusive: Option<File>,
}

impl TransferHost {
    async fn session(&self, owner: String, writing: bool) -> Result<Arc<Session>> {
        let api = Client::new(&self.fi, owner)?;
        if self.identity.viewer().await.map_err(|_| CHANGED)? != api.owner {
            return Err(CHANGED.into());
        }
        let root = self.state.agents_root()?.join("transfers");
        let local = self.clone();
        blocking(move || {
            let _exclusive = if writing {
                Some(exclusive(&root)?)
            } else {
                None
            };
            Ok(Arc::new(Session {
                local,
                root,
                api,
                _exclusive,
            }))
        })
        .await
    }
}

#[allow(clippy::incompatible_msrv)] // Same file locks as Hosting.
fn exclusive(dir: &std::path::Path) -> Result<File> {
    fs::create_dir_all(dir).map_err(|_| STORAGE)?;
    let file = open_lock(&dir.join("operation.lock"))?;
    if !lock(file.try_lock())? {
        return Err(BUSY.into());
    }
    Ok(file)
}

impl Session {
    fn current(&self) -> Result<()> {
        if !self.api.current()
            || !matches!(
                self.local.identity.matches_cached_viewer(&self.api.owner),
                Some(Ok(true))
            )
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }
    async fn key(&self) -> Result<Key> {
        let owner = self.api.owner.clone();
        self.local
            .identity
            .with_conversations(move |resolver, viewer| {
                if owner != viewer {
                    return Err(CHANGED.into());
                }
                resolver.conversation_key(viewer)
            })
            .await
            .map_err(|_| CHANGED.into())
    }
    fn context<'a>(&'a self, id: &'a str, item: &'a str, key: &'a Key) -> Context<'a> {
        Context {
            owner: &self.api.owner,
            transfer_id: id,
            item_id: item,
            key,
        }
    }
    async fn work<T: Send + 'static>(
        self: &Arc<Self>,
        f: impl FnOnce(&Self) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let session = self.clone();
        blocking(move || {
            session.current()?;
            f(&session)
        })
        .await
    }
    fn paused(&self) -> Result<Vec<PausedAgent>> {
        let mut paused = self.local.host.agents()?.paused().map_err(|_| STORAGE)?;
        paused.retain(|p| p.rows[0].owner == self.api.owner);
        for p in &paused {
            client::uuid(&p.transfer_id)?;
            client::uuid(&p.item_id)?;
        }
        Ok(paused)
    }

    /// Hold both sides of packaged/dev hosting across a synchronous change.
    /// A lock already held by this process stays held for the duration.
    #[allow(clippy::incompatible_msrv)]
    fn custody<T>(
        &self,
        pubkeys: &BTreeSet<String>,
        detach: bool,
        change: impl FnOnce(&AppAgents) -> Result<T>,
    ) -> Result<T> {
        let host = &self.local.host;
        let mut keys = host.keys();
        let mut held = host.hosting.held();
        let dir = host.hosting.dir.as_ref().map_err(|_| STORAGE)?;
        fs::create_dir_all(dir).map_err(|_| STORAGE)?;
        let mut guards = Vec::new();
        for pk in pubkeys {
            if host.removals().held.contains_key(pk) {
                return Err(BUSY.into());
            }
            for (packaged, extension) in [(true, "packaged"), (false, "lock")] {
                if host.hosting.packaged == packaged && held.contains_key(pk) {
                    continue;
                }
                let file = open_lock(&dir.join(format!("{pk}.{extension}")))?;
                if !lock(file.try_lock())? {
                    return Err(BUSY.into());
                }
                guards.push(file);
            }
        }
        self.current()?;
        let result = change(&host.agents()?)?;
        if detach {
            for pk in pubkeys {
                keys.remove(pk);
                held.remove(pk);
            }
        }
        Ok(result)
    }

    async fn list(self: &Arc<Self>) -> Result<Summary> {
        let listing = self.api.list(None).await?;
        self.work(move |session| {
            let mut outgoing: BTreeMap<String, Vec<Item>> = BTreeMap::new();
            for paused in session.paused()? {
                let row = &paused.rows[0];
                outgoing.entry(paused.transfer_id).or_default().push(Item {
                    pubkey: row.pubkey.clone(),
                    name: row.name.clone(),
                    item_id: paused.item_id,
                    installed: false,
                });
            }
            let mut transfers = Vec::new();
            for receipt in listing.transfers {
                let id = &receipt.transfer_id;
                let mut items = outgoing.remove(id).unwrap_or_default();
                let incoming = items.is_empty();
                let can_receive = incoming && session.receivable(&receipt)?;
                if incoming && !can_receive {
                    continue;
                }
                for item in &mut items {
                    item.installed = receipt.installed_item_ids.contains(&item.item_id);
                }
                transfers.push(Transfer {
                    transfer_id: id.clone(),
                    state: receipt.state,
                    item_count: receipt.item_count,
                    expires_at: Some(receipt.expires_at),
                    direction: if incoming { "incoming" } else { "outgoing" },
                    can_receive,
                    can_cancel: !incoming && receipt.cancelable(),
                    items,
                });
            }
            // Never infer permission to resume from disappearance.
            for (transfer_id, items) in outgoing {
                transfers.push(Transfer {
                    transfer_id,
                    item_count: items.len(),
                    items,
                    state: State::Unknown,
                    expires_at: None,
                    direction: "outgoing",
                    can_receive: false,
                    can_cancel: false,
                });
            }
            Ok(Summary {
                available: true,
                transfers,
            })
        })
        .await
    }
}

async fn confirm(title: &'static str, description: String) -> Result<()> {
    blocking(move || {
        let response = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(title)
            .set_description(description)
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show();
        if response == rfd::MessageDialogResult::Ok {
            Ok(())
        } else {
            Err(CANCELED.into())
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn app_agent_transfer_list(
    host: tauri::State<'_, TransferHost>,
    owner: String,
) -> Result<Summary> {
    let result = async {
        if host.fi.authorization().is_none() {
            return Err(UNAVAILABLE.into());
        }
        host.session(owner, false).await?.list().await
    }
    .await;
    match result {
        Err(e) if e == UNAVAILABLE => Ok(Summary {
            available: false,
            transfers: Vec::new(),
        }),
        other => other,
    }
}

#[tauri::command]
pub(crate) async fn app_agent_transfer_send(
    host: tauri::State<'_, TransferHost>,
    owner: String,
    pubkeys: Vec<String>,
) -> Result<String> {
    let keys = selected(pubkeys)?;
    let session = host.session(owner, true).await?;
    let names = session.names(&keys).await?;
    confirm("Send agents?",format!("Pause these agents and send their encrypted keys, settings and Attention to your account for up to seven days?\n\n{names}")).await?;
    session.send(keys).await
}

#[tauri::command]
pub(crate) async fn app_agent_transfer_receive(
    host: tauri::State<'_, TransferHost>,
    owner: String,
    transfer_id: String,
) -> Result<Vec<Outcome>> {
    client::uuid(&transfer_id)?;
    let session = host.session(owner, true).await?;
    confirm("Receive agents?",format!("Receive transfer {transfer_id} and install its agents on this device? They can run here with your existing local permissions.")).await?;
    session.receive(transfer_id).await
}

#[tauri::command]
pub(crate) async fn app_agent_transfer_cancel(
    host: tauri::State<'_, TransferHost>,
    owner: String,
    transfer_id: String,
) -> Result<()> {
    client::uuid(&transfer_id)?;
    host.session(owner, true)
        .await?
        .restore(transfer_id, None, None)
        .await
}

#[tauri::command]
pub(crate) async fn app_agent_transfer_resume(
    host: tauri::State<'_, TransferHost>,
    owner: String,
    transfer_id: String,
    pubkeys: Vec<String>,
) -> Result<()> {
    client::uuid(&transfer_id)?;
    host.session(owner, true)
        .await?
        .restore(transfer_id, Some(selected(pubkeys)?), None)
        .await
}

#[tauri::command]
pub(crate) async fn app_agent_transfer_cleanup(
    host: tauri::State<'_, TransferHost>,
    envs: tauri::State<'_, AgentEnvs>,
    owner: String,
    transfer_id: String,
    pubkeys: Vec<String>,
) -> Result<()> {
    client::uuid(&transfer_id)?;
    let keys = selected(pubkeys)?;
    let session = host.session(owner, true).await?;
    confirm("Remove from this device?",format!("Remove {} transferred agent(s), their local keys and agent-specific environment variables from this device? Check that they work on the other device first. This cannot be undone.",keys.len())).await?;
    session
        .restore(transfer_id, Some(keys), Some(envs.inner()))
        .await
}
