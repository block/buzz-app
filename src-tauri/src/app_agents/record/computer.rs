//! This computer's ID in agent records. Every copy of Buzz here shares it.
use super::{codec::Computer, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

const STORAGE: &str = "Could not save this computer's ID";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    id: String,
    /// A hash of the machine's hardware ID, never sent anywhere. A computer set
    /// up from another's files has that one's ID but not its hardware.
    machine: Option<String>,
}

/// The saved ID, or a new one the first time and on different hardware. The
/// caller holds the records' lock, so two copies never make two.
pub(super) fn this_computer(path: &Path) -> Result<Computer> {
    // Asking for the name starts a process, so it is asked once.
    static NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    identify(
        path,
        hardware_id().as_deref(),
        NAME.get_or_init(name).clone(),
    )
}

fn identify(path: &Path, hardware: Option<&str>, name: String) -> Result<Computer> {
    let machine = hardware.map(|id| hex::encode(Sha256::digest(format!("buzz-computer-v1:{id}"))));
    let saved = match fs::read(path) {
        Ok(bytes) => Some(serde_json::from_slice::<Saved>(&bytes).map_err(|_| STORAGE)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(STORAGE.into()),
    };
    // Hardware that couldn't be read, now or then, says nothing about a copy.
    let same =
        |saved: &Saved| machine.is_none() || saved.machine.is_none() || saved.machine == machine;
    let id = match saved {
        Some(saved) if same(&saved) => saved.id,
        _ => {
            // Made from the hardware, so it is the same again after this file
            // is erased, as an older Buzz's sign-out does.
            let id = hardware.map_or_else(uuid::Uuid::new_v4, |id| {
                let hash = Sha256::digest(format!("buzz-computer-id-v1:{id}"));
                let mut bytes = [0; 16];
                bytes.copy_from_slice(&hash[..16]);
                uuid::Builder::from_custom_bytes(bytes).into_uuid()
            });
            let saved = Saved {
                id: id.to_string(),
                machine,
            };
            let bytes = serde_json::to_vec(&saved).map_err(|_| STORAGE)?;
            buzz_fs::atomic_write(path, &bytes).map_err(|_| STORAGE)?;
            saved.id
        }
    };
    Ok(Computer { id, name })
}

#[cfg(target_os = "macos")]
fn hardware_id() -> Option<String> {
    let mut id = [0u8; 16];
    let wait = libc::timespec {
        tv_sec: 1,
        tv_nsec: 0,
    };
    // SAFETY: both pointers are to live locals of the sizes the call expects.
    (unsafe { libc::gethostuuid(id.as_mut_ptr(), &wait) } == 0).then(|| hex::encode(id))
}

#[cfg(target_os = "linux")]
fn hardware_id() -> Option<String> {
    let id = fs::read_to_string("/etc/machine-id").ok()?;
    Some(id.trim().to_owned()).filter(|id| !id.is_empty())
}

#[cfg(target_os = "windows")]
fn hardware_id() -> Option<String> {
    let text = run(
        "reg",
        &[
            "query",
            r"HKLM\SOFTWARE\Microsoft\Cryptography",
            "/v",
            "MachineGuid",
        ],
    )?;
    text.split_whitespace().last().map(str::to_owned)
}

#[cfg(target_os = "macos")]
fn name() -> String {
    label(run("/usr/sbin/scutil", &["--get", "ComputerName"]))
}

#[cfg(target_os = "linux")]
fn name() -> String {
    label(fs::read_to_string("/proc/sys/kernel/hostname").ok())
}

#[cfg(target_os = "windows")]
fn name() -> String {
    label(std::env::var("COMPUTERNAME").ok())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn run(program: &str, args: &[&str]) -> Option<String> {
    let mut command = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW
        command.creation_flags(0x0800_0000);
    }
    let output = command.args(args).output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

/// A short, one-line name for people; only the ID is ever compared.
fn label(found: Option<String>) -> String {
    let name: String = found
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(60)
        .collect();
    match name.trim() {
        "" => "another computer".into(),
        name => name.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_survives_a_rename_but_not_different_hardware() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("computer.json");
        let id = |hardware, name: &str| identify(&path, hardware, name.into()).unwrap().id;
        let first = id(Some("mac-1"), "Studio");
        assert_eq!(id(Some("mac-1"), "Renamed"), first);
        assert_eq!(id(None, "Renamed"), first);
        let second = id(Some("mac-2"), "Studio");
        assert_ne!(second, first);
        assert_eq!(id(Some("mac-2"), "Studio"), second);
        assert!(!fs::read_to_string(&path).unwrap().contains("mac-2"));
        fs::remove_file(&path).unwrap();
        assert_eq!(id(Some("mac-2"), "Studio"), second);
    }

    #[test]
    fn this_machine_has_a_hardware_id() {
        assert!(hardware_id().is_some_and(|id| id.len() >= 32));
    }
}
