use super::*;

fn install(root: &Path, version: &str) {
    let folder = root.join(version);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("program"), "").unwrap();
}

#[test]
fn removes_only_a_version_nobody_uses() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "1.0.0");
    install(root.path(), "1.1.0");
    let lease = VersionLease::take(root.path(), "1.0.0").unwrap();
    assert!(!remove_unused(root.path(), "1.0.0").unwrap());
    assert!(root.path().join("1.0.0").join("program").exists());
    assert!(remove_unused(root.path(), "1.1.0").unwrap());
    assert!(!root.path().join("1.1.0").exists());
    drop(lease);
    assert!(remove_unused(root.path(), "1.0.0").unwrap());
    assert!(!root.path().join("1.0.0").exists());
}

#[test]
fn a_deferred_version_that_is_current_again_stays() {
    let root = tempfile::tempdir().unwrap();
    install(root.path(), "1.0.0");
    std::fs::write(root.path().join("current"), "1.0.0").unwrap();
    let lock = root.path().join(".lock");
    assert!(remove_deferred(root.path(), "1.0.0", &lock).unwrap());
    assert!(root.path().join("1.0.0").join("program").exists());
}

#[test]
fn a_version_gone_already_counts_as_removed() {
    let root = tempfile::tempdir().unwrap();
    assert!(remove_unused(root.path(), "1.0.0").unwrap());
}
