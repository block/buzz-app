//! Which computer runs each agent. An agent's record on its home community's
//! relay (NIP-PMA) holds its key, encrypted to its owner, and names the one
//! computer that runs it. Only this module handles that key: the web layer
//! learns where an agent runs, never what is in its record.
//!
//! A read that fails, or a record that can't be opened, is never taken for "no
//! record": it is an error, and the agent does nothing until a later read.
mod codec;
mod computer;
#[cfg(test)]
mod tests;

use super::{blocking, lock, open_lock, AppAgent, AppAgentHost, AppAgents};
use crate::{
    federated_identity::FederatedIdentity,
    identity::{EventTemplate, IdentityHost},
    relay::agent_record as relay,
};
use buzz_agent_controller::ProtectionBinding;
use codec::{Computer, Live, Record};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::{self, File},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, String>;

const STORAGE: &str = "Could not save or read where this agent runs";
const BUSY: &str =
    "Another copy of Buzz on this computer is using this agent. Quit it, then try again.";
const MOVING: &str = "This agent's move to this computer isn't finished";
const MISSING: &str = "The relay has no record of where this agent runs, though it had one before";
const UNCONFIRMED: &str = "The relay didn't confirm the change to this agent's record. Try again.";
const CHANGED: &str = "This agent was changed on another computer. Check it, then try again.";
const PROTECTION: &str = "Agent protection changed; refresh before running this agent";
/// The relay refuses an event older than this, so it is sent no more.
const SENDABLE: u64 = 15 * 60;
/// How long a relay found not to support records is believed.
const UNSUPPORTED_FOR: u64 = 10 * 60;
const TRIES: u32 = 3;
const RETRY: Duration = if cfg!(test) {
    Duration::from_millis(5)
} else {
    Duration::from_millis(700)
};

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// May this computer run the agent? An `Err` instead means "not sure".
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Answer {
    Here,
    /// It runs on the computer with this name.
    Elsewhere(String),
    Deleted,
}

/// The current version of a record.
struct Head {
    id: String,
    created_at: u64,
    record: Record,
}

enum Written {
    Ours(Head),
    /// Another version is current instead, or none.
    Changed(Option<Head>),
}

/// What this computer knows about an agent's record, saved beside the agents.
#[derive(Default, Serialize, Deserialize)]
struct Note {
    /// A record was read here, so the relay having none is not "never had one".
    #[serde(default)]
    seen: bool,
    /// A move to this computer that hasn't finished. The agent doesn't run
    /// here meanwhile. Its event is encrypted, and `rows` hold no key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    moving: Option<Moving>,
    /// The policy the record and this computer last agreed on. An older Buzz
    /// changes only this computer's, which this tells from a change in the record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    policy: Option<Agreed>,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Agreed {
    binding: Option<ProtectionBinding>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Moving {
    home: String,
    event: Value,
    /// The version the move replaces.
    replaces: String,
    rows: Vec<AppAgent>,
}

#[derive(Default)]
struct Memory {
    /// Whether each community's relay supports records, and when it said so.
    support: HashMap<String, (bool, u64)>,
    answers: HashMap<String, (Answer, u64)>,
    /// Failed reads in a row, and when to read next, so agents with waiting
    /// work don't all retry a struggling relay every few seconds.
    failures: HashMap<String, (u32, u64, String)>,
    turns: HashMap<String, Arc<tokio::sync::Mutex<()>>>,
}

#[derive(Clone)]
pub(crate) struct RecordHost {
    host: AppAgentHost,
    identity: IdentityHost,
    fi: FederatedIdentity,
    memory: Arc<Mutex<Memory>>,
}

/// An agent's record as the web layer may see it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    pubkey: String,
    /// The version this describes, which a move must name.
    revision: String,
    state: State,
    /// The name of the computer that runs it.
    #[serde(skip_serializing_if = "Option::is_none")]
    computer: Option<String>,
    ready: bool,
    /// This computer still has the key of an agent that moved away.
    kept: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    protection: Option<ProtectionBinding>,
}
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Here,
    Elsewhere,
    Deleted,
    Unreadable,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Listing {
    supported: bool,
    records: Vec<Summary>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Move {
    pubkey: String,
    home: String,
    revision: String,
    name: String,
    agent_type: String,
    /// The communities the owner's lists show it in, `home` included unless it left.
    memberships: Vec<Membership>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Membership {
    relay: String,
    picture: Option<String>,
    /// Its published description, which its next profile keeps.
    #[serde(default)]
    about: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum Moved {
    /// It runs here now, from messages after `since`. `signed_in` is false if
    /// a community still has to admit it.
    #[serde(rename_all = "camelCase")]
    Here {
        pubkey: String,
        since: u64,
        signed_in: bool,
    },
    /// Something else changed first; nothing was done here.
    Changed { pubkey: String },
}

fn https(relay: &str) -> String {
    relay.replacen("wss://", "https://", 1)
}

fn home_of(row: &AppAgent) -> &str {
    row.home.as_ref().unwrap_or(&row.relay)
}

impl RecordHost {
    pub(crate) fn new(host: AppAgentHost, identity: IdentityHost, fi: FederatedIdentity) -> Self {
        Self {
            host,
            identity,
            fi,
            memory: Arc::default(),
        }
    }

    fn memory(&self) -> std::sync::MutexGuard<'_, Memory> {
        self.memory
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// One decision or change of an agent's record at a time in this copy.
    fn turn(&self, pubkey: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.memory()
            .turns
            .entry(pubkey.into())
            .or_default()
            .clone()
    }

    fn dir(&self) -> Result<PathBuf> {
        let hosts = self.host.hosting.dir.as_ref().map_err(Clone::clone)?;
        let dir = hosts.with_file_name("records");
        fs::create_dir_all(&dir).map_err(|_| STORAGE)?;
        Ok(dir)
    }

    /// Runs `work` while no other copy of Buzz here changes these files.
    #[allow(clippy::incompatible_msrv)] // `File` locking; see `sign_out::Instance`.
    async fn files<T: Send + 'static>(
        &self,
        work: impl FnOnce(PathBuf) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let host = self.clone();
        blocking(move || {
            let dir = host.dir()?;
            let guard = open_lock(&dir.join("lock"))?;
            guard.lock().map_err(|_| STORAGE)?;
            work(dir)
        })
        .await
    }

    async fn computer(&self) -> Result<Computer> {
        self.files(|dir| computer::this_computer(&dir.join("computer.json")))
            .await
    }

    async fn note(&self, pubkey: &str) -> Result<Note> {
        let name = format!("{pubkey}.json");
        self.files(move |dir| read_note(&dir.join(name))).await
    }

    async fn edit_note(
        &self,
        pubkey: &str,
        edit: impl FnOnce(&mut Note) + Send + 'static,
    ) -> Result<()> {
        let name = format!("{pubkey}.json");
        self.files(move |dir| {
            let path = dir.join(name);
            let mut note = read_note(&path)?;
            edit(&mut note);
            let bytes = serde_json::to_vec(&note).map_err(|_| STORAGE)?;
            buzz_fs::atomic_write(&path, &bytes).map_err(|_| STORAGE.into())
        })
        .await
    }

    async fn rows(&self, pubkey: &str) -> Result<Vec<AppAgent>> {
        if pubkey.len() != 64 || !pubkey.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid agent".into());
        }
        let (agents, pubkey) = (self.host.agents()?, pubkey.to_owned());
        blocking(move || {
            let mut rows = agents.list()?;
            rows.retain(|row| row.pubkey == pubkey && !row.deleted);
            Ok(rows)
        })
        .await
    }

    /// Only the agent's owner can read or write its record.
    async fn owned_by_viewer(&self, owner: &str) -> Result<()> {
        if self.identity.viewer().await? == owner {
            return Ok(());
        }
        Err("This agent's owner isn't signed in".into())
    }

    /// Whether the relay supports records. A "no" is asked again after a
    /// while, as a relay gains support when it is updated; a "yes" stays.
    async fn supported(&self, home: &str) -> Result<bool> {
        if let Some((yes, at)) = self.memory().support.get(home) {
            if *yes || now().abs_diff(*at) < UNSUPPORTED_FOR {
                return Ok(*yes);
            }
        }
        let found = relay::supported(&https(home)).await;
        let mut memory = self.memory();
        // A relay that didn't have records still runs agents as it did while
        // it can't be asked.
        if found.is_err() && memory.support.contains_key(home) {
            return Ok(false);
        }
        let yes = found?;
        memory.support.insert(home.into(), (yes, now()));
        Ok(yes)
    }

    async fn conversation(&self, owner: &str) -> Result<Arc<zeroize::Zeroizing<[u8; 32]>>> {
        let owner = owner.to_owned();
        self.identity
            .with_conversations(move |resolver, viewer| {
                if owner != viewer {
                    return Err("This agent's owner isn't signed in".into());
                }
                resolver.conversation_key(viewer)
            })
            .await
    }

    async fn open(&self, owner: &str, event: &Value) -> Result<Head> {
        let field = |name: &str| event[name].as_str().ok_or(codec::UNREADABLE);
        let agent = relay::d_tag(event).ok_or(codec::UNREADABLE)?;
        let key = self.conversation(owner).await?;
        Ok(Head {
            id: field("id")?.into(),
            created_at: event["created_at"].as_u64().ok_or(codec::UNREADABLE)?,
            record: codec::open(agent, field("content")?, &key)?,
        })
    }

    async fn fetch(&self, home: &str, owner: &str, agent: &str) -> Result<Option<Head>> {
        crate::relay_policy::allowed(home)?;
        let found = relay::read(&self.identity, &self.fi, &https(home), owner, Some(agent)).await?;
        match found.as_slice() {
            [] => Ok(None),
            [event] => self.open(owner, event).await.map(Some),
            _ => Err("The relay returned more than one record for this agent".into()),
        }
    }

    async fn sign(
        &self,
        owner: &str,
        agent: &str,
        replaces: Option<&Head>,
        record: &Record,
    ) -> Result<Value> {
        let key = self.conversation(owner).await?;
        self.identity
            .sign_bounded(
                EventTemplate {
                    // The relay orders versions by time.
                    created_at: now().max(replaces.map_or(0, |head| head.created_at + 1)),
                    kind: relay::KIND,
                    tags: vec![
                        vec!["d".into(), agent.into()],
                        vec![
                            "expected-revision".into(),
                            replaces.map_or("none", |head| &head.id).into(),
                        ],
                    ],
                    content: codec::seal(agent, record, &key)?,
                },
                128 * 1024,
            )
            .await
    }

    /// Sends a signed version until the record shows whether it won. Sending
    /// it again is safe: the relay takes it only on top of the one it names.
    async fn commit(
        &self,
        home: &str,
        owner: &str,
        agent: &str,
        event: &Value,
        replaces: Option<&str>,
    ) -> Result<Written> {
        let id = event["id"].as_str().ok_or(UNCONFIRMED)?;
        let signed_at = event["created_at"].as_u64().unwrap_or(0);
        let mut failed = UNCONFIRMED.to_owned();
        for attempt in 0..TRIES {
            if attempt > 0 {
                tokio::time::sleep(RETRY * attempt).await;
            }
            let sendable = now().saturating_sub(signed_at) < SENDABLE;
            let refused = if sendable {
                relay::publish(&self.identity, &self.fi, &https(home), event)
                    .await
                    .err()
            } else {
                None
            };
            match self.fetch(home, owner, agent).await {
                Ok(Some(head)) if head.id == id => return Ok(Written::Ours(head)),
                Ok(head) if head.as_ref().map(|head| head.id.as_str()) == replaces => {
                    if let Some(reason) = refused {
                        return Err(reason);
                    }
                    if !sendable {
                        return Ok(Written::Changed(head));
                    }
                }
                Ok(head) => return Ok(Written::Changed(head)),
                Err(error) => failed = error,
            }
        }
        Err(failed)
    }

    async fn write(
        &self,
        home: &str,
        owner: &str,
        agent: &str,
        replaces: Option<&Head>,
        record: &Record,
    ) -> Result<Written> {
        let event = self.sign(owner, agent, replaces, record).await?;
        let before = replaces.map(|head| head.id.as_str());
        self.commit(home, owner, agent, &event, before).await
    }

    /// Whether this computer may run the agent, from a read at most `max_age`
    /// seconds old, or from any earlier one without it.
    pub(crate) async fn decide(&self, pubkey: &str, max_age: Option<u64>) -> Result<Answer> {
        let turn = self.turn(pubkey);
        let _turn = turn.lock().await;
        self.decide_held(pubkey, max_age).await
    }

    async fn decide_held(&self, pubkey: &str, max_age: Option<u64>) -> Result<Answer> {
        if let Some((answer, at)) = self.memory().answers.get(pubkey) {
            if max_age.is_none_or(|age| age > 0 && now().abs_diff(*at) <= age) {
                return Ok(answer.clone());
            }
        }
        if let Some((_, until, error)) = self.memory().failures.get(pubkey) {
            if (1..=60).contains(&until.saturating_sub(now())) {
                return Err(error.clone());
            }
        }
        let decided = self.decide_fresh(pubkey).await;
        let mut memory = self.memory();
        match &decided {
            Ok(answer) => {
                memory.failures.remove(pubkey);
                memory
                    .answers
                    .insert(pubkey.into(), (answer.clone(), now()));
            }
            // A policy just applied here is not a failed read.
            Err(error) if error == PROTECTION => {
                memory.answers.remove(pubkey);
            }
            Err(error) => {
                let tries = memory.failures.get(pubkey).map_or(0, |(tries, ..)| *tries);
                let wait = 1u64 << tries.min(5);
                memory
                    .failures
                    .insert(pubkey.into(), (tries + 1, now() + wait, error.clone()));
                memory.answers.remove(pubkey);
            }
        }
        decided
    }

    async fn decide_fresh(&self, pubkey: &str) -> Result<Answer> {
        let rows = self.rows(pubkey).await?;
        let row = rows.first().ok_or("No such agent on this device")?;
        if rows.iter().all(|row| row.deleting) {
            return Err("This agent is being deleted".into());
        }
        let (home, owner) = (home_of(row).to_owned(), row.owner.clone());
        self.owned_by_viewer(&owner).await?;
        let note = self.note(pubkey).await?;
        if note.moving.is_some() {
            return Err(MOVING.into());
        }
        crate::relay_policy::allowed(&home)?;
        if !self.supported(&home).await? {
            // Agents run as they did before records, unless this one has one.
            return if note.seen {
                Err(MISSING.into())
            } else {
                Ok(Answer::Here)
            };
        }
        let head = match self.fetch(&home, &owner, pubkey).await? {
            Some(head) => head,
            None if note.seen => return Err(MISSING.into()),
            None => self.first_record(&home, row).await?,
        };
        if !note.seen {
            self.edit_note(pubkey, |note| note.seen = true).await?;
        }
        self.answer(row, note.policy, head).await
    }

    /// Publishes the agent's first record, naming this computer. If another
    /// computer does so at the same time, the relay keeps one and both read it.
    async fn first_record(&self, home: &str, row: &AppAgent) -> Result<Head> {
        let (row, key) = self.host.key(row.clone()).await?;
        let record = Record::Live(Live {
            key: buzz_agent_controller::Secret::parse(&key.hex(), &row.pubkey)?,
            runs_on: self.computer().await?,
            ready: false,
            protection: row.protection.clone(),
        });
        match self
            .write(home, &row.owner, &row.pubkey, None, &record)
            .await?
        {
            Written::Ours(head) | Written::Changed(Some(head)) => Ok(head),
            Written::Changed(None) => Err(UNCONFIRMED.into()),
        }
    }

    async fn answer(&self, row: &AppAgent, agreed: Option<Agreed>, head: Head) -> Result<Answer> {
        let Record::Live(live) = &head.record else {
            return Ok(Answer::Deleted);
        };
        if live.runs_on.id != self.computer().await?.id {
            return Ok(Answer::Elsewhere(live.runs_on.name.clone()));
        }
        // It never runs here under a policy other than its record's.
        let same = live.protection == row.protection;
        if !same && changed_here(agreed.as_ref(), &row.protection, &live.protection) {
            let next = Record::Live(Live {
                key: buzz_agent_controller::Secret::parse(&live.key.hex(), &row.pubkey)?,
                runs_on: live.runs_on.clone(),
                ready: live.ready,
                protection: row.protection.clone(),
            });
            let written = self
                .write(home_of(row), &row.owner, &row.pubkey, Some(&head), &next)
                .await?;
            if !matches!(written, Written::Ours(_)) {
                return Err(CHANGED.into());
            }
            self.agree(&row.pubkey, &row.protection).await?;
            return Ok(Answer::Here);
        }
        if !same {
            let (agents, agent) = (self.host.agents()?, row.pubkey.clone());
            let binding = live.protection.clone();
            blocking(move || agents.adopt_protection(&agent, binding.as_ref())).await?;
        }
        if agreed.is_none_or(|agreed| agreed.binding != live.protection) {
            self.agree(&row.pubkey, &live.protection).await?;
        }
        if same {
            Ok(Answer::Here)
        } else {
            Err(PROTECTION.into())
        }
    }

    async fn agree(&self, pubkey: &str, binding: &Option<ProtectionBinding>) -> Result<()> {
        let binding = binding.clone();
        self.edit_note(pubkey, |note| note.policy = Some(Agreed { binding }))
            .await
    }

    /// The owner's records in one community, after giving each agent set up
    /// here whose home it is its first record.
    pub(crate) async fn list(&self, community: &str) -> Result<Listing> {
        let home = community.replacen("https://", "wss://", 1);
        crate::relay_policy::allowed(&home)?;
        if !self.supported(&home).await? {
            return Ok(Listing {
                supported: false,
                records: vec![],
            });
        }
        let owner = self.identity.viewer().await?;
        let (agents, at, viewer) = (self.host.agents()?, home.clone(), owner.clone());
        let mut local: Vec<String> = blocking(move || {
            let rows = agents.list()?.into_iter();
            Ok(rows
                .filter(|row| {
                    !row.deleted && !row.deleting && row.owner == viewer && home_of(row) == at
                })
                .map(|row| row.pubkey)
                .collect())
        })
        .await?;
        local.sort();
        local.dedup();
        let read = || relay::read(&self.identity, &self.fi, community, &owner, None);
        let mut events = read().await?;
        let mut published = false;
        for pubkey in &local {
            let known = events
                .iter()
                .any(|event| relay::d_tag(event) == Some(pubkey));
            if known {
                continue;
            }
            // Its own failure leaves that agent stopped, not the others unlisted.
            match self.decide(pubkey, Some(0)).await {
                Ok(_) => published = true,
                Err(error) => eprintln!("An agent's record was not saved: {error}"),
            }
        }
        if published {
            events = read().await?;
        }
        let here = self.computer().await?.id;
        let agents = self.host.agents()?;
        let moved = blocking(move || agents.moved_away()).await?;
        let mut records = Vec::new();
        for event in &events {
            let pubkey = relay::d_tag(event).unwrap_or_default().to_owned();
            let head = self.open(&owner, event).await;
            records.push(Summary {
                kept: moved.iter().any(|row| row.pubkey == pubkey),
                ..summary(pubkey, event, head.ok(), &here)
            });
        }
        Ok(Listing {
            supported: true,
            records,
        })
    }

    /// Takes an agent that runs elsewhere, or was deleted, off this computer's
    /// active list. Only a record just read says so, never a failed read.
    pub(crate) async fn move_away(&self, pubkey: &str) -> Result<bool> {
        let turn = self.turn(pubkey);
        let _turn = turn.lock().await;
        if self.decide_held(pubkey, Some(0)).await? == Answer::Here {
            return Ok(false);
        }
        let (host, agent) = (self.host.clone(), pubkey.to_owned());
        blocking(move || {
            exclusively(&host, &agent, |agents| agents.move_away(&agent))?;
            host.keys().remove(&agent);
            host.hosting.held().remove(&agent);
            Ok(())
        })
        .await?;
        self.memory().answers.remove(pubkey);
        Ok(true)
    }

    /// Deletes what this computer kept of an agent that moved away: its key,
    /// sign-in grant and own environment variables. Its record is read first,
    /// as without one this key may be the only copy.
    pub(crate) async fn forget(
        &self,
        pubkey: &str,
        envs: &crate::agent_env::AgentEnvs,
    ) -> Result<()> {
        let turn = self.turn(pubkey);
        let _turn = turn.lock().await;
        let agents = self.host.agents()?;
        if !self.rows(pubkey).await?.is_empty() {
            return Err("This agent is set up on this computer".into());
        }
        let kept = blocking(move || agents.moved_away()).await?;
        let Some(row) = kept.iter().find(|row| row.pubkey == pubkey) else {
            return Ok(());
        };
        self.owned_by_viewer(&row.owner).await?;
        if self
            .fetch(home_of(row), &row.owner, pubkey)
            .await?
            .is_none()
        {
            return Err(MISSING.into());
        }
        self.host.tokens.forget(&row.owner, pubkey).await?;
        envs.forget(pubkey).await?;
        let (host, agent) = (self.host.clone(), pubkey.to_owned());
        blocking(move || {
            exclusively(&host, &agent, |agents| {
                agents.forget_moved(&agent, host.credentials.as_ref())
            })
        })
        .await
    }

    pub(crate) async fn move_here(&self, request: Move) -> Result<Moved> {
        let Move {
            pubkey,
            home,
            revision,
            name,
            agent_type,
            memberships,
        } = request;
        let turn = self.turn(&pubkey);
        let _turn = turn.lock().await;
        crate::relay_policy::allowed(&home)?;
        let owner = self.identity.viewer().await?;
        if self.note(&pubkey).await?.moving.is_some() {
            return Err(MOVING.into());
        }
        let Some(head) = self.fetch(&home, &owner, &pubkey).await? else {
            return Err(MISSING.into());
        };
        let Record::Live(live) = &head.record else {
            return Ok(Moved::Changed { pubkey });
        };
        if head.id != revision {
            return Ok(Moved::Changed { pubkey });
        }
        let auth = self
            .identity
            .authorize_agent(owner.clone(), pubkey.clone())
            .await?;
        let auth = serde_json::to_string(&auth).map_err(|_| STORAGE)?;
        let mut rows = Vec::new();
        for Membership {
            relay,
            picture,
            about,
        } in memberships
        {
            crate::relay_policy::allowed(&relay)?;
            rows.push(AppAgent {
                pubkey: pubkey.clone(),
                home: (relay != home).then(|| home.clone()),
                relay,
                owner: owner.clone(),
                auth: auth.clone(),
                agent_type: agent_type.clone(),
                name: name.clone(),
                picture,
                about,
                profile: None,
                deleted: false,
                deleting: false,
                joining: false,
                protection: live.protection.clone(),
                protection_revision: 0,
            });
        }
        let copy = |key: &buzz_agent_controller::Secret| {
            buzz_agent_controller::Secret::parse(&key.hex(), &pubkey)
        };
        // Everything that can refuse does so before the relay changes.
        let (host, key, planned) = (self.host.clone(), copy(&live.key)?, rows.clone());
        let by = owner.clone();
        blocking(move || {
            let agents = host.agents()?;
            if planned.iter().any(|row| row.protection.is_some()) {
                super::confirm_protection_storage(
                    &agents,
                    &host.protection_upgrade,
                    super::protection_upgrade_dialog,
                )?;
            }
            host.credentials.retry();
            agents.check_move_here(&by, &planned, &key, host.credentials.as_ref())
        })
        .await?;
        let next = Record::Live(Live {
            key: copy(&live.key)?,
            runs_on: self.computer().await?,
            ready: live.ready,
            protection: live.protection.clone(),
        });
        let moving = Moving {
            event: self.sign(&owner, &pubkey, Some(&head), &next).await?,
            replaces: head.id.clone(),
            home,
            rows,
        };
        let saved = moving.clone();
        self.edit_note(&pubkey, move |note| {
            note.seen = true;
            note.moving = Some(saved);
        })
        .await?;
        self.memory().answers.remove(&pubkey);
        self.finish_move(&owner, &pubkey, moving).await
    }

    /// Settles a saved move: it either becomes this computer's agent or is
    /// dropped. An error keeps the note, and the agent stays stopped here.
    async fn finish_move(&self, owner: &str, pubkey: &str, moving: Moving) -> Result<Moved> {
        let written = self
            .commit(
                &moving.home,
                owner,
                pubkey,
                &moving.event,
                Some(&moving.replaces),
            )
            .await;
        let drop_note = || self.edit_note(pubkey, |note| note.moving = None);
        let head = match written {
            Ok(Written::Ours(head)) => head,
            Ok(Written::Changed(_)) => {
                drop_note().await?;
                return Ok(Moved::Changed {
                    pubkey: pubkey.into(),
                });
            }
            Err(error) => return Err(error),
        };
        let here = self.computer().await?.id;
        let Record::Live(live) = head.record else {
            return Err(codec::UNREADABLE.into());
        };
        // These files came from another computer, whose move it was.
        if live.runs_on.id != here {
            drop_note().await?;
            return Ok(Moved::Changed {
                pubkey: pubkey.into(),
            });
        }
        let binding = live.protection.clone();
        let (host, by, rows) = (self.host.clone(), owner.to_owned(), moving.rows.clone());
        blocking(move || {
            host.credentials.retry();
            let mut keys = host.keys();
            host.agents()?
                .move_here(&by, &rows, &live.key, host.credentials.as_ref())?;
            keys.remove(live.key.pubkey());
            for row in &rows {
                host.tokens.reopen_row(&row.pubkey, &row.relay)?;
            }
            Ok(())
        })
        .await?;
        // Asking for its key now gets its sign-in grant where one is needed.
        let mut signed_in = true;
        for row in &moving.rows {
            let signer = self.host.signer(pubkey.into(), row.relay.clone()).await;
            signed_in &= signer.is_ok();
        }
        self.edit_note(pubkey, |note| {
            note.moving = None;
            note.policy = Some(Agreed { binding });
        })
        .await?;
        self.memory()
            .answers
            .insert(pubkey.into(), (Answer::Here, now()));
        Ok(Moved::Here {
            pubkey: pubkey.into(),
            since: head.created_at,
            signed_in,
        })
    }

    /// Settles the moves an earlier run left unfinished in `community`.
    pub(crate) async fn resume_moves(&self, community: &str) -> Result<Vec<Moved>> {
        let home = community.replacen("https://", "wss://", 1);
        let owner = self.identity.viewer().await?;
        let (at, by) = (home.clone(), owner.clone());
        let waiting: Vec<String> = self
            .files(move |dir| {
                let mut waiting = Vec::new();
                for entry in fs::read_dir(dir).map_err(|_| STORAGE)? {
                    let path = entry.map_err(|_| STORAGE)?.path();
                    let Some(name) = path.file_stem().and_then(|name| name.to_str()) else {
                        continue;
                    };
                    if name.len() != 64 {
                        continue;
                    }
                    if read_note(&path)?
                        .moving
                        .is_some_and(|m| m.home == at && m.rows.iter().all(|row| row.owner == by))
                    {
                        waiting.push(name.to_owned());
                    }
                }
                Ok(waiting)
            })
            .await?;
        let mut settled = Vec::new();
        for pubkey in waiting {
            let turn = self.turn(&pubkey);
            let _turn = turn.lock().await;
            let Some(moving) = self.note(&pubkey).await?.moving else {
                continue;
            };
            match self.finish_move(&owner, &pubkey, moving).await {
                Ok(moved) => settled.push(moved),
                Err(error) => eprintln!("An agent's move is still unfinished: {error}"),
            }
        }
        Ok(settled)
    }

    /// Replaces the record with one that says the agent is gone, wherever it
    /// runs now: a change that got there first doesn't stop its owner's Delete.
    pub(crate) async fn delete(&self, pubkey: &str) -> Result<()> {
        let turn = self.turn(pubkey);
        let _turn = turn.lock().await;
        let rows = self.rows(pubkey).await?;
        let row = rows.first().ok_or("No such agent on this device")?;
        let home = home_of(row).to_owned();
        self.owned_by_viewer(&row.owner).await?;
        if !self.supported(&home).await? {
            return if self.note(pubkey).await?.seen {
                Err(MISSING.into())
            } else {
                Ok(())
            };
        }
        for _ in 0..TRIES {
            let head = self.fetch(&home, &row.owner, pubkey).await?;
            if matches!(&head, Some(head) if matches!(head.record, Record::Deleted)) {
                return Ok(());
            }
            let written = self
                .write(&home, &row.owner, pubkey, head.as_ref(), &Record::Deleted)
                .await?;
            if matches!(written, Written::Ours(_)) {
                self.edit_note(pubkey, |note| {
                    note.seen = true;
                    note.moving = None;
                })
                .await?;
                self.memory().answers.remove(pubkey);
                return Ok(());
            }
        }
        Err(CHANGED.into())
    }

    /// Changes only whether the rest of the agent is on the relay, while this
    /// computer runs it.
    pub(crate) async fn set_ready(&self, pubkey: &str, ready: bool) -> Result<()> {
        let turn = self.turn(pubkey);
        let _turn = turn.lock().await;
        let rows = self.rows(pubkey).await?;
        let row = rows.first().ok_or("No such agent on this device")?;
        let home = home_of(row).to_owned();
        self.owned_by_viewer(&row.owner).await?;
        if !self.supported(&home).await? || self.note(pubkey).await?.moving.is_some() {
            return Ok(());
        }
        let here = self.computer().await?.id;
        for _ in 0..TRIES {
            let Some(head) = self.fetch(&home, &row.owner, pubkey).await? else {
                return Ok(());
            };
            let next = match &head.record {
                Record::Live(live) if live.runs_on.id == here && live.ready != ready => {
                    Record::Live(Live {
                        key: buzz_agent_controller::Secret::parse(&live.key.hex(), pubkey)?,
                        runs_on: live.runs_on.clone(),
                        ready,
                        protection: live.protection.clone(),
                    })
                }
                _ => return Ok(()),
            };
            let written = self
                .write(&home, &row.owner, pubkey, Some(&head), &next)
                .await?;
            if matches!(written, Written::Ours(_)) {
                return Ok(());
            }
        }
        Err(CHANGED.into())
    }

    /// Saves a new protection policy in the record, then applies it here. A
    /// refused change is never sent again by itself: the owner may have set a
    /// newer policy on another computer.
    pub(crate) async fn set_protection(
        &self,
        pubkey: &str,
        revision: u64,
        provider: String,
        policy: Option<Value>,
    ) -> Result<()> {
        let turn = self.turn(pubkey);
        let _turn = turn.lock().await;
        let agents = self.host.agents()?;
        let hosting = self.host.hosting.clone();
        let (agent, by, wanted) = (pubkey.to_owned(), provider.clone(), policy.clone());
        let (planner, locks) = (agents.clone(), hosting.clone());
        let binding = blocking(move || {
            locks.protecting(&agent, || {
                planner.plan_protection(&agent, revision, &by, wanted)
            })
        })
        .await?;
        let agreed = binding.clone();
        let rows = self.rows(pubkey).await?;
        let row = rows.first().ok_or("No such agent on this device")?;
        let home = home_of(row).to_owned();
        self.owned_by_viewer(&row.owner).await?;
        if self.supported(&home).await? || self.note(pubkey).await?.seen {
            self.memory().answers.remove(pubkey);
            if self.decide_held(pubkey, Some(0)).await? != Answer::Here {
                return Err(CHANGED.into());
            }
            let Some(head) = self.fetch(&home, &row.owner, pubkey).await? else {
                return Err(MISSING.into());
            };
            let Record::Live(live) = &head.record else {
                return Err(CHANGED.into());
            };
            // Between the two reads the policy or the computer may have changed.
            if live.runs_on.id != self.computer().await?.id || live.protection != row.protection {
                return Err(CHANGED.into());
            }
            let next = Record::Live(Live {
                key: buzz_agent_controller::Secret::parse(&live.key.hex(), pubkey)?,
                runs_on: live.runs_on.clone(),
                ready: live.ready,
                protection: binding,
            });
            let written = self
                .write(&home, &row.owner, pubkey, Some(&head), &next)
                .await?;
            if !matches!(written, Written::Ours(_)) {
                return Err(CHANGED.into());
            }
        }
        let agent = pubkey.to_owned();
        blocking(move || {
            hosting.protecting(&agent, || {
                agents.set_protection(&agent, revision, &provider, policy)
            })
        })
        .await?;
        self.agree(pubkey, &agreed).await
    }
}

/// Whether the policy differs from the record's because it was changed on this
/// computer. When it can't be told, or both changed, a policy beats none.
fn changed_here(
    agreed: Option<&Agreed>,
    here: &Option<ProtectionBinding>,
    record: &Option<ProtectionBinding>,
) -> bool {
    match agreed {
        Some(agreed) if agreed.binding == *here => false,
        Some(agreed) if agreed.binding == *record => true,
        _ => record.is_none(),
    }
}

fn read_note(path: &std::path::Path) -> Result<Note> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| STORAGE.into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Note::default()),
        Err(_) => Err(STORAGE.into()),
    }
}

fn summary(pubkey: String, event: &Value, head: Option<Head>, here: &str) -> Summary {
    let revision = event["id"].as_str().unwrap_or_default().to_owned();
    let blank = |state| Summary {
        pubkey: pubkey.clone(),
        revision: revision.clone(),
        state,
        computer: None,
        ready: false,
        kept: false,
        protection: None,
    };
    match head.map(|head| head.record) {
        None => blank(State::Unreadable),
        Some(Record::Deleted) => blank(State::Deleted),
        Some(Record::Live(live)) => Summary {
            computer: Some(live.runs_on.name.clone()),
            ready: live.ready,
            protection: live.protection.clone(),
            ..blank(if live.runs_on.id == here {
                State::Here
            } else {
                State::Elsewhere
            })
        },
    }
}

/// Runs `change` while no copy of Buzz on this computer, packaged or not, runs
/// the agent or takes it out of a community.
#[allow(clippy::incompatible_msrv)]
fn exclusively<T>(
    host: &AppAgentHost,
    pubkey: &str,
    change: impl FnOnce(&AppAgents) -> Result<T>,
) -> Result<T> {
    if host.removals().held.contains_key(pubkey) {
        return Err(BUSY.into());
    }
    let held = host.hosting.held();
    let dir = host.hosting.dir.as_ref().map_err(Clone::clone)?;
    fs::create_dir_all(dir).map_err(|_| STORAGE)?;
    let mut guards: Vec<File> = Vec::new();
    for (packaged, extension) in [(true, "packaged"), (false, "lock")] {
        if host.hosting.packaged == packaged && held.contains_key(pubkey) {
            continue;
        }
        let file = open_lock(&dir.join(format!("{pubkey}.{extension}")))?;
        if !lock(file.try_lock())? {
            return Err(BUSY.into());
        }
        guards.push(file);
    }
    change(&host.agents()?)
}

/// As the web layer reads a claim: `true` runs it, `false` leaves it to another
/// copy on this computer, and anything else says why it may not run here.
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Claim {
    Held(bool),
    Elsewhere { elsewhere: String },
    Deleted { deleted: bool },
}
impl From<Answer> for Claim {
    fn from(answer: Answer) -> Self {
        match answer {
            Answer::Here => Self::Held(true),
            Answer::Elsewhere(elsewhere) => Self::Elsewhere { elsewhere },
            Answer::Deleted => Self::Deleted { deleted: true },
        }
    }
}

#[tauri::command]
pub(crate) async fn app_agent_records(
    records: tauri::State<'_, RecordHost>,
    community: String,
) -> Result<Listing> {
    records.list(&community).await
}

#[tauri::command]
pub(crate) async fn app_agent_move_here(
    records: tauri::State<'_, RecordHost>,
    request: Move,
) -> Result<Moved> {
    records.move_here(request).await
}

#[tauri::command]
pub(crate) async fn app_agent_resume_moves(
    records: tauri::State<'_, RecordHost>,
    community: String,
) -> Result<Vec<Moved>> {
    records.resume_moves(&community).await
}

#[tauri::command]
pub(crate) async fn app_agent_move_away(
    records: tauri::State<'_, RecordHost>,
    pubkey: String,
) -> Result<bool> {
    records.move_away(&pubkey).await
}

#[tauri::command]
pub(crate) async fn app_agent_forget_moved(
    records: tauri::State<'_, RecordHost>,
    envs: tauri::State<'_, crate::agent_env::AgentEnvs>,
    pubkey: String,
) -> Result<()> {
    records.forget(&pubkey, &envs).await
}

#[tauri::command]
pub(crate) async fn app_agent_record_ready(
    records: tauri::State<'_, RecordHost>,
    pubkey: String,
    ready: bool,
) -> Result<()> {
    records.set_ready(&pubkey, ready).await
}

#[tauri::command]
pub(crate) async fn app_agent_record_deleted(
    records: tauri::State<'_, RecordHost>,
    pubkey: String,
) -> Result<()> {
    records.delete(&pubkey).await
}
