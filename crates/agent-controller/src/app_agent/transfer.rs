//! Moving an agent never changes the identity format. A paused agent has no
//! runnable row, including to older builds. Its keys stay in the credential
//! store, addressable for rollback, explicit local removal and device erase.
use super::*;
use std::collections::HashSet;
use std::fs;

const CONFLICT: &str = "This agent has different data on this device";
const INVALID: &str = "Invalid agent transfer";
const JOURNAL: &str = "Could not read the paused agents";

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PausedAgent {
    pub transfer_id: String,
    pub item_id: String,
    pub rows: Vec<AppAgent>,
    /// Owner-encrypted local state. Not included in the uploaded item.
    pub rollback: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TransferPlan {
    Install,
    Repair,
    Existing,
}

/// Every row must belong to one live, attested identity. A joined agent
/// can outlive its home membership, so a home row is not required.
pub fn validate<'a>(owner: &str, rows: &'a [AppAgent]) -> Result<&'a AppAgent> {
    let first = rows.first().ok_or(INVALID)?;
    let home = first.home.as_ref().unwrap_or(&first.relay);
    if !canonical_key(&first.pubkey)
        || !canonical_key(owner)
        || first.owner != owner
        || canonical_relay(home)? != *home
        || valid_name(&first.name)? != first.name
    {
        return Err(INVALID.into());
    }
    valid_type(&first.agent_type)?;
    validate_attestation(&first.auth, &first.pubkey)?;
    let tag: Vec<String> = serde_json::from_str(&first.auth).map_err(|_| INVALID)?;
    if tag.get(1).map(String::as_str) != Some(owner) {
        return Err(INVALID.into());
    }
    let mut seen = HashSet::new();
    for row in rows {
        if row.deleted
            || row.deleting
            || row.joining
            || row.owner != owner
            || row.pubkey != first.pubkey
            || row.auth != first.auth
            || row.agent_type != first.agent_type
            || row.name != first.name
            || row.home.as_ref().unwrap_or(&row.relay) != home
            || row.home.as_ref() == Some(&row.relay)
            || canonical_relay(&row.relay)? != row.relay
            || !seen.insert(&row.relay)
        {
            return Err(INVALID.into());
        }
    }
    validate_protection(rows)?;
    Ok(first)
}

impl AppAgents {
    pub fn validate_transfer<'a>(owner: &str, rows: &'a [AppAgent]) -> Result<&'a AppAgent> {
        validate(owner, rows)
    }

    fn paused_dir(&self) -> PathBuf {
        self.path.with_file_name("transfers").join("paused")
    }

    fn paused_path(&self, pubkey: &str) -> Result<PathBuf> {
        if !canonical_key(pubkey) {
            return Err(INVALID.into());
        }
        Ok(self.paused_dir().join(format!("{pubkey}.json")))
    }

    pub(super) fn require_not_paused(&self, pubkey: &str) -> Result<()> {
        if self
            .paused_path(pubkey)?
            .try_exists()
            .map_err(|_| JOURNAL)?
        {
            return Err("Finish moving this agent first".into());
        }
        Ok(())
    }

    fn paused_agent(&self, pubkey: &str) -> Result<PausedAgent> {
        let bytes = fs::read(self.paused_path(pubkey)?).map_err(|_| JOURNAL)?;
        let saved: PausedAgent = serde_json::from_slice(&bytes).map_err(|_| JOURNAL)?;
        let row = saved.rows.first().ok_or(JOURNAL)?;
        if validate(&row.owner, &saved.rows)?.pubkey != pubkey {
            return Err(JOURNAL.into());
        }
        Ok(saved)
    }

    pub fn paused(&self) -> Result<Vec<PausedAgent>> {
        let mut agents = Vec::new();
        let entries = match fs::read_dir(self.paused_dir()) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(agents),
            other => other.map_err(|_| JOURNAL)?,
        };
        for entry in entries {
            let entry = entry.map_err(|_| JOURNAL)?;
            let name = entry.file_name();
            if let Some(key) = name.to_str().and_then(|s| s.strip_suffix(".json")) {
                agents.push(self.paused_agent(key)?);
            }
        }
        Ok(agents)
    }

    pub fn for_erase(&self) -> Result<Vec<AppAgent>> {
        let mut rows = self.list()?;
        rows.extend(self.paused()?.into_iter().flat_map(|saved| saved.rows));
        Ok(rows)
    }

    /// Write all recovery records before removing any rows. A crash between
    /// the two identity file renames can leave a subset. Resume accepts just
    /// that exact subset. The caller never marks a failed pause ready.
    pub fn pause_transfer(
        &self,
        owner: &str,
        items: &[PausedAgent],
        mut verify: impl FnMut(&PausedAgent) -> Result<()>,
    ) -> Result<()> {
        let _keys = self.keys_lock()?;
        self.update(|rows| {
            let mut selected = HashSet::new();
            for item in items {
                let key = &validate(owner, &item.rows)?.pubkey;
                self.require_not_paused(key)?;
                if !selected.insert(key) || !rows.iter().filter(|r| &r.pubkey == key).eq(&item.rows)
                {
                    return Err(CONFLICT.into());
                }
                verify(item)?;
            }
            for item in items {
                save_rows(&self.paused_path(&item.rows[0].pubkey)?, item)?;
            }
            rows.retain(|r| !selected.contains(&r.pubkey));
            Ok(())
        })
    }

    pub fn resume_transfer(
        &self,
        item: &PausedAgent,
        credentials: &dyn Credentials,
        restore_state: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        let _keys = self.keys_lock()?;
        let key = &item.rows.first().ok_or(INVALID)?.pubkey;
        self.update(|rows| {
            if self.paused_agent(key)? != *item
                || rows
                    .iter()
                    .filter(|r| r.pubkey == *key)
                    .any(|r| !item.rows.contains(r))
            {
                return Err(CONFLICT.into());
            }
            for row in &item.rows {
                row.read_key(credentials)?;
            }
            restore_state()?;
            rows.retain(|r| r.pubkey != *key);
            rows.extend(item.rows.iter().cloned());
            Ok(())
        })?;
        fs::remove_file(self.paused_path(key)?).map_err(|_| JOURNAL.into())
    }

    /// The same local credential removal as Remove from device, with no
    /// temporary reinstallation and no relay operation.
    pub fn remove_paused(&self, item: &PausedAgent, credentials: &dyn Credentials) -> Result<()> {
        let _keys = self.keys_lock()?;
        let (active, _guard) = self.lock_list()?;
        let key = &item.rows.first().ok_or(INVALID)?.pubkey;
        if self.paused_agent(key)? != *item || active.iter().any(|r| r.pubkey == *key) {
            return Err(CONFLICT.into());
        }
        for row in &item.rows {
            credentials.delete(&row.credential_id(), key)?;
        }
        fs::remove_file(self.paused_path(key)?).map_err(|_| JOURNAL.into())
    }

    fn plan(
        &self,
        owner: &str,
        rows: &[AppAgent],
        key: &Secret,
        credentials: &dyn Credentials,
        (saved, format): (&[AppAgent], &IdentityFormat),
        retry: bool,
    ) -> Result<TransferPlan> {
        let first = validate(owner, rows)?;
        if key.pubkey() != first.pubkey {
            return Err(INVALID.into());
        }
        self.require_not_paused(key.pubkey())?;
        let local = saved
            .iter()
            .filter(|r| r.pubkey == first.pubkey)
            .collect::<Vec<_>>();
        // Only a replay of an installation that already committed on the
        // server may finish a partially written split membership list.
        if (!retry && !local.is_empty() && local.len() != rows.len())
            || local.iter().any(|here| {
                !rows.iter().any(|row| {
                    let mut expected = row.clone();
                    expected.protection_revision = here.protection_revision;
                    // Publishing again can advance only the local receipt.
                    expected.profile.clone_from(&here.profile);
                    expected == **here
                })
            })
        {
            return Err(CONFLICT.into());
        }
        if first.protection.is_some() && format.version != PROTECTED_IDENTITIES {
            return Err(PROTECTION_UPGRADE_REQUIRED.into());
        }
        if local.is_empty()
            && self
                .protection_defaults(owner)?
                .defaults
                .as_ref()
                .is_some_and(|policy| Some(policy) != first.protection.as_ref())
        {
            return Err("Review the protection defaults on this device first".into());
        }
        let mut missing = false;
        for row in rows {
            match credentials.read(&row.credential_id(), key.pubkey())? {
                None => missing = true,
                Some(existing) if existing.hex().as_str() == key.hex().as_str() => (),
                Some(_) => return Err(CONFLICT.into()),
            }
        }
        Ok(if local.len() < rows.len() {
            TransferPlan::Install
        } else if missing {
            TransferPlan::Repair
        } else {
            TransferPlan::Existing
        })
    }

    pub fn check_transfer(
        &self,
        owner: &str,
        rows: &[AppAgent],
        key: &Secret,
        credentials: &dyn Credentials,
    ) -> Result<TransferPlan> {
        let _keys = self.keys_lock()?;
        let _guard = self.lock("lock")?;
        let (saved, format) = self.read()?;
        self.plan(owner, rows, key, credentials, (&saved, &format), false)
    }

    /// Called after the server committed this exact item. The encrypted
    /// staging record stays available until every write has been verified.
    pub fn install_transfer(
        &self,
        owner: &str,
        rows: &[AppAgent],
        key: &Secret,
        credentials: &dyn Credentials,
        install_state: impl FnOnce(TransferPlan) -> Result<()>,
    ) -> Result<TransferPlan> {
        let _keys = self.keys_lock()?;
        let _guard = self.lock("lock")?;
        let (mut saved, mut format) = self.read()?;
        let plan = self.plan(owner, rows, key, credentials, (&saved, &format), true)?;
        if plan == TransferPlan::Existing {
            return Ok(plan);
        }
        install_state(plan)?;
        // As in commit(), write identities before credentials. If interrupted
        // erase can still find every key, and Receive repairs missing ones.
        if plan == TransferPlan::Install {
            let revision = if format.version == PROTECTED_IDENTITIES {
                format.next_revision()?
            } else {
                0
            };
            saved.retain(|r| r.pubkey != key.pubkey());
            saved.extend(rows.iter().cloned().map(|mut row| {
                row.protection_revision = revision;
                row
            }));
            self.write(&saved, format)?;
        }
        for row in rows {
            let id = row.credential_id();
            if credentials.read(&id, key.pubkey())?.is_none() {
                credentials.add(&id, key)?;
            }
            if row.read_key(credentials)?.hex().as_str() != key.hex().as_str() {
                return Err(CONFLICT.into());
            }
        }
        Ok(plan)
    }
}
