//! An agent that moved to another computer leaves the active list, so no Buzz
//! here runs it, older builds included. Its key stays in the credential store,
//! as it may be the only copy left, and its rows stay in a file beside the list
//! so that erasing this device's agents still finds the key.
use super::*;
use std::collections::HashSet;
use std::fs;

const INVALID: &str = "This agent can't be set up on this computer";
const UNREADABLE: &str = "Could not read the agents that moved away";

#[derive(Serialize, Deserialize)]
struct MovedAway {
    rows: Vec<AppAgent>,
}

/// Every row must be the same live agent, attested by `owner`, in a different
/// community with one shared home. An agent can have left its home, so no row
/// need be the home's.
fn validate<'a>(owner: &str, rows: &'a [AppAgent]) -> Result<&'a AppAgent> {
    let first = rows.first().ok_or(INVALID)?;
    let home = first.home.as_ref().unwrap_or(&first.relay);
    if !canonical_key(&first.pubkey) || !canonical_key(owner) || canonical_relay(home)? != *home {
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
            || valid_name(&row.name)? != row.name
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
    fn moved_dir(&self) -> PathBuf {
        self.path.with_file_name("moved")
    }

    fn moved_path(&self, pubkey: &str) -> Result<PathBuf> {
        if !canonical_key(pubkey) {
            return Err(INVALID.into());
        }
        Ok(self.moved_dir().join(format!("{pubkey}.json")))
    }

    /// The rows of each agent that moved away and still has its key here.
    pub fn moved_away(&self) -> Result<Vec<AppAgent>> {
        let entries = match fs::read_dir(self.moved_dir()) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            other => other.map_err(|_| UNREADABLE)?,
        };
        let mut rows = Vec::new();
        for entry in entries {
            let path = entry.map_err(|_| UNREADABLE)?.path();
            if path.extension().is_some_and(|ext| ext == "json") {
                let bytes = fs::read(path).map_err(|_| UNREADABLE)?;
                let saved: MovedAway = serde_json::from_slice(&bytes).map_err(|_| UNREADABLE)?;
                rows.extend(saved.rows);
            }
        }
        Ok(rows)
    }

    /// Every row with a key here, whether or not the agent runs here.
    pub fn with_moved_away(&self) -> Result<Vec<AppAgent>> {
        let mut rows = self.list()?;
        rows.extend(self.moved_away()?);
        Ok(rows)
    }

    /// Takes the agent off the active list and keeps its key. The caller has
    /// just read a record that says it runs elsewhere or was deleted. Saved
    /// apart first, so a crash between the two writes never loses the key.
    pub fn move_away(&self, pubkey: &str) -> Result<()> {
        let _keys = self.keys_lock()?;
        self.update(|rows| {
            let (moved, kept): (Vec<_>, Vec<_>) = std::mem::take(rows)
                .into_iter()
                .partition(|row| row.pubkey == pubkey && !row.deleted);
            *rows = kept;
            if moved.is_empty() {
                return Ok(());
            }
            if moved.iter().any(|row| row.deleting) {
                return Err("Finish deleting this agent first".into());
            }
            self.keep_moved(pubkey, moved)
        })
    }

    /// Saves rows apart beside any already there for other communities, as
    /// each names a key in the credential store.
    fn keep_moved(&self, pubkey: &str, mut rows: Vec<AppAgent>) -> Result<()> {
        let mut saved = self.moved_away()?;
        saved.retain(|old| old.pubkey == pubkey && !rows.iter().any(|row| row.relay == old.relay));
        rows.extend(saved);
        save_rows(&self.moved_path(pubkey)?, &MovedAway { rows })
    }

    /// Whether [`Self::move_here`] would accept `rows` and `key`, changing nothing.
    pub fn check_move_here(
        &self,
        owner: &str,
        rows: &[AppAgent],
        key: &Secret,
        credentials: &dyn Credentials,
    ) -> Result<()> {
        let _keys = self.keys_lock()?;
        let (saved, format) = self.read()?;
        self.plan(owner, rows, key, credentials, (&saved, format))
    }

    fn plan(
        &self,
        owner: &str,
        rows: &[AppAgent],
        key: &Secret,
        credentials: &dyn Credentials,
        (saved, format): (&[AppAgent], IdentityFormat),
    ) -> Result<()> {
        let first = validate(owner, rows)?;
        if key.pubkey() != first.pubkey {
            return Err(INVALID.into());
        }
        if saved
            .iter()
            .any(|row| row.pubkey == first.pubkey && row.deleting)
        {
            return Err("Finish deleting this agent first".into());
        }
        if first.protection.is_some() && format.version != PROTECTED_IDENTITIES {
            return Err(PROTECTION_UPGRADE_REQUIRED.into());
        }
        for row in rows {
            if let Some(existing) = credentials.read(&row.credential_id(), &row.pubkey)? {
                if existing.hex().as_str() != key.hex().as_str() {
                    return Err("A different key for this agent is saved here".into());
                }
            }
        }
        Ok(())
    }

    /// Makes `rows` all this computer has of the agent, with its key. Rows
    /// already here keep what only this computer knows, such as the last
    /// profile it published; one in a community `rows` leaves out goes with its
    /// key, as the agent is no longer there. Repeating it finishes an
    /// interrupted one.
    pub fn move_here(
        &self,
        owner: &str,
        rows: &[AppAgent],
        key: &Secret,
        credentials: &dyn Credentials,
    ) -> Result<()> {
        let _keys = self.keys_lock()?;
        {
            let _guard = self.lock("lock")?;
            let (mut saved, mut format) = self.read()?;
            self.plan(owner, rows, key, credentials, (&saved, format))?;
            let here: Vec<_> = saved
                .iter()
                .filter(|row| row.pubkey == key.pubkey() && !row.deleted && !row.joining)
                .cloned()
                .collect();
            let same = here
                .first()
                .filter(|row| row.protection == rows[0].protection)
                .map(|row| row.protection_revision);
            // A revision names one policy, so a different one is a new revision.
            let revision = match same {
                Some(revision) => revision,
                None if format.version == PROTECTED_IDENTITIES => format.next_revision()?,
                None => 0,
            };
            let (old, others): (Vec<_>, Vec<_>) = saved
                .into_iter()
                .partition(|row| row.pubkey == key.pubkey());
            saved = others;
            // Until their keys are deleted below, something must name them.
            let left: Vec<_> = old
                .into_iter()
                .filter(|old| !rows.iter().any(|row| row.relay == old.relay))
                .collect();
            if !left.is_empty() {
                self.keep_moved(key.pubkey(), left)?;
            }
            saved.extend(rows.iter().cloned().map(|mut row| {
                if let Some(old) = here.iter().find(|old| old.relay == row.relay) {
                    row.profile.clone_from(&old.profile);
                }
                row.protection_revision = revision;
                row
            }));
            // As in commit(): identities before credentials, so erasing always
            // finds every key.
            self.write(&saved, format)?;
        }
        for row in rows {
            let id = row.credential_id();
            if credentials.read(&id, key.pubkey())?.is_none() {
                credentials.add(&id, key)?;
            }
            row.read_key(credentials)?;
        }
        for old in self.moved_away()? {
            if old.pubkey == key.pubkey() && !rows.iter().any(|row| row.relay == old.relay) {
                credentials.delete(&old.credential_id(), &old.pubkey)?;
            }
        }
        self.drop_moved(key.pubkey())
    }

    fn drop_moved(&self, pubkey: &str) -> Result<()> {
        match fs::remove_file(self.moved_path(pubkey)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(UNREADABLE.into()),
            _ => Ok(()),
        }
    }

    /// Deletes the key an agent that moved away left here.
    pub fn forget_moved(&self, pubkey: &str, credentials: &dyn Credentials) -> Result<()> {
        let _keys = self.keys_lock()?;
        if self.list()?.iter().any(|row| row.pubkey == pubkey) {
            return Err("This agent is set up on this computer".into());
        }
        for row in self.moved_away()? {
            if row.pubkey == pubkey {
                credentials.delete(&row.credential_id(), pubkey)?;
            }
        }
        self.drop_moved(pubkey)
    }

    /// Applies the policy the agent's record holds, if this computer has
    /// another. Returns whether it changed anything.
    pub fn adopt_protection(
        &self,
        pubkey: &str,
        protection: Option<&ProtectionBinding>,
    ) -> Result<bool> {
        if let Some(binding) = protection {
            binding.validate()?;
        }
        let differs = |row: &AppAgent| {
            row.pubkey == pubkey && !row.deleted && row.protection.as_ref() != protection
        };
        if !self.list()?.iter().any(differs) {
            return Ok(false);
        }
        self.update_state(|rows, format| {
            if format.version != PROTECTED_IDENTITIES {
                return Err(PROTECTION_UPGRADE_REQUIRED.into());
            }
            let next = format.next_revision()?;
            for row in rows
                .iter_mut()
                .filter(|row| row.pubkey == pubkey && !row.deleted)
            {
                row.protection = protection.cloned();
                row.protection_revision = next;
            }
            Ok(true)
        })
    }
}
