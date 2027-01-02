//! Controller half of an existing-agent move over NIP-AB. No standalone
//! keychain reader. Only the signed host can coordinate user consent, stop
//! runtimes, fence sign-out and settle an unknown delivery on both machines.
use super::*;
use buzz_pairing::{PairingSession, PayloadType, Role, SessionState};
use nostr::event::Event;
use std::fs::{File, OpenOptions};
use zeroize::Zeroizing;

const APP: &str = "xyz.block.buzz.move-local-agent";
const INVALID: &str = "Invalid agent move for this owner and community";
const BUSY: &str = "Stop the agent on this computer before moving it";
const UNKNOWN: &str = "Move unconfirmed. Check the receiving computer before taking further action";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Packet {
    app: String,
    version: u8,
    sealed: String,
}

// Pending contains no private key. Only the original credential store retains
// the source key. An unresolved source has no active registration.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pending {
    source: String,
    row: AppAgent,
}

/// Native callers must fence sign-out, legacy imports, other controllers and
/// in-flight agent work for the duration of the move. Never expose this API
/// directly to a renderer or plugin.
pub struct Handoff<'a> {
    agents: &'a AppAgents,
    credentials: &'a dyn Credentials,
    owner: &'a Secret,
    agent: &'a str,
    relay: String,
    _hosts: [File; 2],
}

impl<'a> Handoff<'a> {
    #[allow(clippy::incompatible_msrv)]
    pub fn new(
        agents: &'a AppAgents,
        credentials: &'a dyn Credentials,
        owner: &'a Secret,
        agent: &'a str,
        relay: &str,
    ) -> Result<Self> {
        if !canonical_key(agent) || agent == owner.pubkey() {
            return Err(INVALID.into());
        }
        // Same two paths as the packaged and development Hosting claims.
        let hosts = agents.path.parent().ok_or(INVALID)?.join("hosts");
        std::fs::create_dir_all(&hosts).map_err(|_| BUSY)?;
        let hold = |extension: &str| -> Result<File> {
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(hosts.join(format!("{agent}.{extension}")))
                .map_err(|_| BUSY)?;
            file.try_lock().map_err(|_| BUSY)?;
            Ok(file)
        };
        Ok(Self {
            agents,
            credentials,
            owner,
            agent,
            relay: canonical_relay(relay)?,
            _hosts: [hold("packaged")?, hold("lock")?],
        })
    }

    fn pending(&self) -> PathBuf {
        self.agents
            .path
            .with_file_name(format!("move-{}.json", self.agent))
    }

    fn validate(&self, row: &AppAgent) -> Result<()> {
        if !row.live(self.agent, &self.relay)
            || row.owner != self.owner.pubkey()
            || row.deleting
            || row.home.is_some()
            || row.protection.is_some()
            || row.name != valid_name(&row.name)?
            || canonical_relay(&row.relay)? != row.relay
        {
            return Err(INVALID.into());
        }
        validate_attestation(&row.auth, self.agent)?;
        let auth: Vec<String> = serde_json::from_str(&row.auth).map_err(|_| INVALID)?;
        if auth[1] != row.owner {
            return Err(INVALID.into());
        }
        valid_type(&row.agent_type)
    }

    fn writable(&self) -> Result<()> {
        if self.agents.protection_upgrade_needed()? {
            return Err(PROTECTION_UPGRADE_REQUIRED.into());
        }
        Ok(())
    }

    /// Check before the user confirms pairing, then again before committing.
    pub fn check_destination(&self) -> Result<()> {
        self.agents.locked(|| self.destination_locked())
    }

    fn destination_locked(&self) -> Result<()> {
        self.writable()?;
        let (rows, mut format) = self.agents.read()?;
        if self
            .agents
            .protection_defaults(self.owner.pubkey())?
            .defaults
            .is_some()
        {
            return Err("Destination protection defaults require review".into());
        }
        if format.version == PROTECTED_IDENTITIES {
            format.next_revision()?;
        }
        if self.pending().try_exists().map_err(|_| UNKNOWN)?
            || rows.iter().any(|a| a.pubkey == self.agent)
            || self
                .credentials
                .read(&agent_id(self.agent, &self.relay), self.agent)?
                .is_some()
        {
            return Err("An agent or pending move already exists here".into());
        }
        Ok(())
    }

    /// Called after the owner verifies the pairing code. No event escapes
    /// until the original host has durably stopped listing the agent.
    pub fn send(&self, session: &mut PairingSession) -> Result<Event> {
        let _keys = self.agents.keys_lock()?;
        let _lock = self.agents.lock("lock")?;
        self.writable()?;
        let (mut rows, format) = self.agents.read()?;
        let mut found = rows.iter().filter(|a| a.pubkey == self.agent);
        let row = found.next().ok_or("No active agent here")?;
        if found.next().is_some() {
            return Err("Only single-community agents can move".into());
        }
        self.validate(row)?;
        let key = row.read_key(self.credentials)?;
        let metadata = serde_json::to_string(row).map_err(|_| INVALID)?;
        if metadata.len() > 2048 {
            return Err("Agent profile too large to move".into());
        }
        // Bind the inner ciphertext to this pairing source and owner. A
        // device with a different account cannot use even a confirmed pair.
        let source = session.pubkey().to_hex();
        let mut body = Zeroizing::new(String::with_capacity(metadata.len() + 160));
        body.push_str(&source);
        body.push('\n');
        body.push_str(&key.hex());
        body.push('\n');
        body.push_str(&metadata);
        let packet = Packet {
            app: APP.into(),
            version: 1,
            sealed: self.owner.nip44_encrypt(self.owner.pubkey(), &body)?,
        };
        let payload = serde_json::to_string(&packet).map_err(|_| INVALID)?;
        if payload.len() > 4096 {
            return Err("Agent profile too large to move".into());
        }
        let event = session
            .send_payload(PayloadType::Custom, Zeroizing::new(payload))
            .map_err(|_| "Confirm a fresh pairing code first")?;
        let pending = Pending {
            source,
            row: row.clone(),
        };
        // If a write failed before detaching, the registration is still
        // present and no packet was returned. A new pairing replaces that intent.
        save_rows(&self.pending(), &pending)?;
        rows.retain(|a| a.pubkey != self.agent);
        self.agents.write(&rows, format)?;
        if self.agents.list()?.iter().any(|a| a.pubkey == self.agent) {
            return Err("The original registration is still present".into());
        }
        Ok(event)
    }

    /// Only an approved target session can unwrap this event. An uncertain
    /// write must not send a negative acknowledgment or reactivate the source.
    pub fn accept(&self, session: &mut PairingSession, event: &Event) -> Result<Event> {
        let (kind, payload) = session.handle_payload(event).map_err(|_| INVALID)?;
        if kind != PayloadType::Custom || payload.len() > 4096 {
            return Err(INVALID.into());
        }
        let packet: Packet = serde_json::from_str(&payload).map_err(|_| INVALID)?;
        if packet.app != APP || packet.version != 1 {
            return Err(INVALID.into());
        }
        let body = self
            .owner
            .nip44_decrypt(self.owner.pubkey(), &packet.sealed)?;
        let (source, rest) = body.split_once('\n').ok_or(INVALID)?;
        if source != event.pubkey.to_hex() {
            return Err(INVALID.into());
        }
        let (private, metadata) = rest.split_once('\n').ok_or(INVALID)?;
        let key = Secret::parse(private, self.agent)?;
        let mut row: AppAgent = serde_json::from_str(metadata).map_err(|_| INVALID)?;
        self.validate(&row)?;
        let _keys = self.agents.keys_lock()?;
        let _lock = self.agents.lock("lock")?;
        self.destination_locked()?;
        let (mut rows, mut format) = self.agents.read()?;
        // The profile timestamp belongs to the relay. The protection clock
        // belongs to the receiving device.
        row.protection_revision = if format.version == PROTECTED_IDENTITIES {
            format.next_revision()?
        } else {
            0
        };
        let id = row.credential_id();
        self.credentials.add(&id, &key)?;
        let install = (|| -> Result<()> {
            row.read_key(self.credentials)?;
            rows.push(row);
            self.agents.write(&rows, format)
        })();
        if let Err(error) = install {
            // A split-store write can fail *after* publishing its primary row.
            if !self.agents.list()?.iter().any(|a| a.pubkey == self.agent) {
                self.credentials.delete(&id, self.agent)?;
            }
            return Err(error);
        }
        session.send_complete().map_err(|_| UNKNOWN.into())
    }

    /// The caller first processes the receiver's signed success with
    /// PairingSession::handle_complete. The signed host must also retire
    /// cached signers, local grants and agent environment before key removal.
    /// A failed cleanup can be retried with this same completed session.
    pub fn finish(
        &self,
        session: &PairingSession,
        cleanup: impl FnOnce(&AppAgent) -> Result<()>,
    ) -> Result<()> {
        if session.role() != Role::Source || session.state() != SessionState::Completed {
            return Err(UNKNOWN.into());
        }
        let _keys = self.agents.keys_lock()?;
        let (rows, _lock) = self.agents.lock_list()?;
        let path = self.pending();
        let pending: Pending = serde_json::from_slice(&std::fs::read(&path).map_err(|_| UNKNOWN)?)
            .map_err(|_| UNKNOWN)?;
        self.validate(&pending.row)?;
        if pending.source != session.pubkey().to_hex()
            || rows.iter().any(|a| a.pubkey == self.agent)
        {
            return Err(UNKNOWN.into());
        }
        cleanup(&pending.row)?;
        self.credentials
            .delete(&pending.row.credential_id(), self.agent)?;
        std::fs::remove_file(path).map_err(|_| "Could not clear move state".into())
    }
}
