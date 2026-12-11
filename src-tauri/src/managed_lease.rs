//! Keeps a managed version installed while a process runs from it. A running
//! program can start programs beside it long after it started, as Codex starts
//! its tool host for a tool call, so removing its folder breaks it. Each use
//! holds a shared lock on a file beside the versions, which every Buzz build
//! checks before it removes a version. The OS drops the lock with the process
//! that holds it.

use std::collections::HashMap;
use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

/// Versions a switch left because they were in use, by folder, with the lock
/// their switch held. The last use to end removes the version.
static DEFERRED: LazyLock<Mutex<HashMap<PathBuf, PathBuf>>> = LazyLock::new(Default::default);

fn use_lock(root: &Path, version: &str) -> PathBuf {
    root.join(format!(".in-use-{version}"))
}

fn open(path: &Path) -> std::io::Result<File> {
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
}

/// One process's use of a managed version, released when it drops.
pub(crate) struct VersionLease {
    file: Option<File>,
    root: PathBuf,
    version: String,
}

impl VersionLease {
    /// Marks `version` under `root` in use. Taken before the program is looked
    /// up, so a version removed meanwhile reads as not installed.
    pub(crate) fn take(root: &Path, version: &str) -> Result<Self, String> {
        let file =
            open(&use_lock(root, version)).map_err(|_| "Could not mark the version in use")?;
        file.lock_shared()
            .map_err(|_| "Could not mark the version in use")?;
        Ok(Self {
            file: Some(file),
            root: root.to_path_buf(),
            version: version.to_owned(),
        })
    }
}

impl Drop for VersionLease {
    fn drop(&mut self) {
        drop(self.file.take());
        let folder = self.root.join(&self.version);
        let lock = DEFERRED
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&folder)
            .cloned();
        let Some(lock) = lock else { return };
        let (root, version) = (self.root.clone(), self.version.clone());
        // Removal waits for the switch lock, which a process exit must not.
        std::thread::spawn(move || {
            if remove_deferred(&root, &version, &lock).unwrap_or(false) {
                DEFERRED
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&folder);
            }
        });
    }
}

/// Leaves `versions` under `root` for their last use to remove, under `lock`.
pub(crate) fn defer(root: &Path, versions: &[String], lock: &Path) {
    let mut deferred = DEFERRED.lock().unwrap_or_else(PoisonError::into_inner);
    for version in versions {
        deferred.insert(root.join(version), lock.to_path_buf());
    }
}

/// Removes a deferred version that is still unused and not the one in use
/// now; true once it is gone.
fn remove_deferred(root: &Path, version: &str, lock: &Path) -> Result<bool, String> {
    let _held = crate::managed::hold(lock)?;
    if crate::managed::read_current(root).as_deref() == Some(version) {
        return Ok(true);
    }
    remove_unused(root, version).map_err(|_| "Could not remove the version".into())
}

/// Removes `version`'s folder under `root` unless a process uses it: false
/// when one does. The caller holds the switch lock.
pub(crate) fn remove_unused(root: &Path, version: &str) -> std::io::Result<bool> {
    let path = use_lock(root, version);
    let file = open(&path)?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Ok(false),
        Err(TryLockError::Error(error)) => return Err(error),
    }
    match std::fs::remove_dir_all(root.join(version)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    // A use that opened the file meanwhile locks it once this ends, then finds
    // no program; Windows keeps an open file, which the next switch removes.
    let _ = std::fs::remove_file(&path);
    Ok(true)
}

#[cfg(test)]
#[path = "managed_lease_tests.rs"]
mod tests;
