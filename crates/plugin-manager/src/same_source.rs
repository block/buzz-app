//! Applies updates with no review for the plugins a person lists in
//! `BUZZ_AUTOMATIC_PLUGIN_UPDATES` when they come from the source the person already
//! installed: the same repository, reference and path, at a commit that descends from the
//! commit the person installed through review. The update must keep the installed copy's
//! host access and publisher, the rule signed policies' automatic updates use. Anything else
//! waits for the person's review, and every install check still runs.
use crate::{
    atomic_write,
    automatic::{keeps_access_and_publisher, Action, Change},
    err,
    imports::{self, Candidate, PreparedImport, RequiredCommit},
    publisher_for_hash, Catalog, GitSource, InstallSource, Manager, PluginInfo, Registry, Result,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    ffi::OsStr,
    fs,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// Comma-separated plugin ids, read at launch.
pub const ENV: &str = "BUZZ_AUTOMATIC_PLUGIN_UPDATES";
/// For each listed plugin, the commit its installed copy came from, so a later update can
/// prove it descends from it. Written only for listed plugins, when the person installs one
/// through review and when Buzz updates one. It sits in the profile's storage root, which
/// protected workers can't write.
const RECORD: &str = "automatic-plugin-updates.json";
/// How often each listed plugin's source is read, as often as update checks run.
const INTERVAL: Duration = Duration::from_secs(60 * 60);

/// The plugin ids `value` lists, separated by commas. An unset or empty value, or one with
/// any item that is not a plugin id (spaces and empty items included), lists none.
pub fn listed(value: Option<&OsStr>) -> BTreeSet<String> {
    let Some(text) = value.and_then(OsStr::to_str) else {
        return BTreeSet::new();
    };
    text.split(',')
        .map(|id| crate::valid_id(id).ok().map(|()| id.to_owned()))
        .collect::<Option<_>>()
        .unwrap_or_default()
}

/// Per app run: the listed plugins, one apply at a time, and when each was last read.
#[derive(Clone, Default)]
pub(crate) struct Session {
    pub(crate) listed: Arc<BTreeSet<String>>,
    running: Arc<Mutex<()>>,
    checked: Arc<Mutex<HashMap<String, Instant>>>,
}
impl Session {
    pub(crate) fn new(listed: BTreeSet<String>) -> Self {
        Self {
            listed: Arc::new(listed),
            ..Default::default()
        }
    }
}

enum Eligible<'a> {
    Follow(&'a GitSource),
    /// Installed at a saved commit, which may be a pin the person chose: never moved.
    Pinned,
}

/// What to do when `plugin` is listed, on, checks for updates and was installed from Git.
/// Only a Git reference without a saved commit is followed.
fn eligible<'a>(session: &Session, plugin: &'a PluginInfo) -> Option<Eligible<'a>> {
    let checks = plugin
        .manifest
        .updates
        .as_ref()
        .is_some_and(|updates| plugin.update_checks.unwrap_or(updates.default_enabled));
    if !session.listed.contains(&plugin.manifest.id)
        || plugin.source != "external"
        || !plugin.enabled
        || plugin.error.is_some()
        || !checks
    {
        return None;
    }
    match &plugin.update_source {
        Some(InstallSource::Git(source)) if source.commit.is_none() => {
            Some(Eligible::Follow(source))
        }
        Some(InstallSource::Git(_)) => Some(Eligible::Pinned),
        _ => None,
    }
}

fn stale(checked: &HashMap<String, Instant>, id: &str) -> bool {
    checked.get(id).is_none_or(|at| at.elapsed() >= INTERVAL)
}

/// Whether a listed plugin is due for a read. Cheap enough to ask on every catalog read.
pub(crate) fn due(session: &Session, catalog: &Catalog) -> bool {
    if session.listed.is_empty() {
        return false;
    }
    let Ok(checked) = session.checked.lock() else {
        return false;
    };
    catalog
        .plugins
        .iter()
        .any(|plugin| eligible(session, plugin).is_some() && stale(&checked, &plugin.manifest.id))
}

/// Reads the reference's tip, refusing one that does not descend from `installed`. The
/// caller's network and Git access apply.
pub(crate) fn fetch(
    manager: &Manager,
    source: &GitSource,
    installed: Option<&str>,
) -> Result<PreparedImport> {
    let access = manager.repository_access();
    match installed {
        Some(commit) => imports::prepare_git_descendant(
            &source.repository,
            &source.reference,
            &source.path,
            RequiredCommit::parse(commit)?,
            &access,
        ),
        None => imports::prepare_git_authorized(
            &source.repository,
            &source.reference,
            Some(&source.path),
            None,
            None,
            None,
            None,
            &access,
        ),
    }
}

type Fetch<'a> = dyn Fn(&Manager, &GitSource, Option<&str>) -> Result<PreparedImport> + 'a;

pub(crate) fn apply(manager: &Manager, fetch: &Fetch) -> Result<Vec<Change>> {
    let session = &manager.same_source;
    let Ok(_running) = session.running.try_lock() else {
        return Ok(vec![]);
    };
    if session.listed.is_empty() || manager.external_plugins_paused() {
        return Ok(vec![]);
    }
    let catalog = manager.catalog()?;
    let due = {
        let mut checked = session.checked.lock().map_err(err)?;
        let due = catalog
            .plugins
            .iter()
            .filter_map(|plugin| Some((plugin, eligible(session, plugin)?)))
            .filter(|(plugin, _)| stale(&checked, &plugin.manifest.id))
            .collect::<Vec<_>>();
        for (plugin, _) in &due {
            checked.insert(plugin.manifest.id.clone(), Instant::now());
        }
        due
    };
    let mut changes = vec![];
    for (plugin, eligible) in due {
        let id = &plugin.manifest.id;
        // A managed policy's entry decides this plugin's updates instead. While Buzz
        // can't tell whether it has one, nothing applies.
        if manager.managed_names(id) != Some(false) {
            continue;
        }
        let Eligible::Follow(source) = eligible else {
            eprintln!(
                "Plugin {id} was installed at a saved commit, so it doesn't update automatically; reinstall it from its branch without a commit to turn this on"
            );
            continue;
        };
        match apply_one(manager, plugin, source, fetch) {
            Ok(Some(change)) => changes.push(change),
            Ok(None) => {}
            Err(reason) => eprintln!("Could not update plugin {id} automatically: {reason}"),
        }
    }
    Ok(changes)
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Known {
    revision: String,
    source: GitSource,
    commit: String,
    /// The revisions stored for the plugin when this was written. Every install by any
    /// Buzz version stores its revision, so a different set means the plugin changed
    /// without this record, for example in a build that doesn't keep it.
    stored: BTreeSet<String>,
}

/// Where a source reads from, without a saved commit.
fn place(source: &GitSource) -> GitSource {
    GitSource {
        commit: None,
        ..source.clone()
    }
}

fn stored(manager: &Manager, id: &str) -> BTreeSet<String> {
    fs::read_dir(manager.root.join("artifacts").join(id))
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().into_string().ok()?;
            Some(name.strip_suffix(".json")?.to_owned())
        })
        .collect()
}

fn read_record(manager: &Manager) -> BTreeMap<String, Known> {
    fs::read(manager.root.join(RECORD))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_record(manager: &Manager, record: &BTreeMap<String, Known>) -> Result<()> {
    atomic_write(
        &manager.root.join(RECORD),
        &serde_json::to_vec(record).map_err(err)?,
    )
}

/// The commit the installed copy of `id` came from, when this record saw it installed and
/// the plugin hasn't changed since.
fn known_base(manager: &Manager, id: &str, revision: &str, source: &GitSource) -> Option<String> {
    read_record(manager)
        .remove(id)
        .filter(|known| {
            known.revision == revision
                && known.source == place(source)
                && known.stored == stored(manager, id)
        })
        .map(|known| known.commit)
}

/// Saves the commit `id`'s installed copy came from, or forgets it when `commit` is `None`.
/// The caller holds the registry lock, after the install is saved.
fn remember(manager: &Manager, id: &str, known: Option<(&GitSource, &str)>) -> Result<()> {
    let mut record = read_record(manager);
    let revision = manager
        .read()?
        .installed
        .get(id)
        .map(|plugin| plugin.current.clone());
    match (known, revision) {
        (Some((source, commit)), Some(revision)) => {
            record.insert(
                id.to_owned(),
                Known {
                    revision,
                    source: place(source),
                    commit: commit.to_owned(),
                    stored: stored(manager, id),
                },
            );
        }
        _ if record.remove(id).is_none() => return Ok(()),
        _ => {}
    }
    write_record(manager, &record)
}

/// After a person's reviewed install of `id` saves, under the registry lock. A listed
/// plugin installed from a Git reference without a saved commit follows on from the commit
/// the person reviewed; any other install forgets what Buzz knew.
pub(crate) fn reviewed(
    manager: &Manager,
    id: &str,
    source: Option<&InstallSource>,
    commit: Option<&str>,
) {
    if !manager.same_source.listed.contains(id) {
        return;
    }
    let known = match (source, commit) {
        (Some(InstallSource::Git(source)), Some(commit)) if source.commit.is_none() => {
            Some((source, commit))
        }
        _ => None,
    };
    if let Err(reason) = remember(manager, id, known) {
        eprintln!("Could not record the commit of plugin {id}: {reason}");
    }
}

fn candidate<'a>(
    prepared: &'a PreparedImport,
    source: &GitSource,
    id: &str,
) -> Result<&'a Candidate> {
    prepared
        .preview
        .candidates
        .iter()
        .find(|c| c.path == source.path && c.manifest.id == id)
        .ok_or_else(|| "The repository no longer has this plugin at its installed path".into())
}

/// `None` when the plugin is current, its installed commit is unknown, or the update must
/// go to the person's review; also when the plugin changed while its source was read.
fn apply_one(
    manager: &Manager,
    installed: &PluginInfo,
    source: &GitSource,
    fetch: &Fetch,
) -> Result<Option<Change>> {
    let id = &installed.manifest.id;
    let Some(base) = known_base(manager, id, &installed.revision, source) else {
        eprintln!(
            "Buzz doesn't know which commit plugin {id} was installed from; its updates wait for review until you install or update it through review"
        );
        return Ok(None);
    };
    // A shallow read first: the history is fetched only for a changed plugin.
    let shallow = fetch(manager, source, None)?;
    if candidate(&shallow, source, id)?.revision == installed.revision {
        return Ok(None);
    }
    let prepared = fetch(manager, source, Some(&base))?;
    let tip = prepared
        .preview
        .commit
        .clone()
        .ok_or("The repository read has no commit")?;
    let candidate = candidate(&prepared, source, id)?;
    if candidate.revision == installed.revision {
        return Ok(None);
    }
    candidate
        .manifest
        .check_buzz_version(manager.buzz_version)?;
    if !keeps_access_and_publisher(candidate, installed) {
        eprintln!(
            "Plugin {id} at commit {tip} changes its host access or publisher; the update waits for review"
        );
        return Ok(None);
    }
    // A read can take a minute. Under the registry lock, recheck that the plugin is as it
    // was, with the same publisher and recorded commit, and that nothing else now decides
    // its updates.
    let check = |registry: &Registry| -> Result<Option<bool>> {
        if manager.managed_names(id) != Some(false) {
            return Ok(None);
        }
        let Some(current) = registry.installed.get(id) else {
            return Ok(None);
        };
        let checks = current
            .manifest
            .updates
            .as_ref()
            .is_some_and(|updates| current.update_checks.unwrap_or(updates.default_enabled));
        let publisher = current
            .current_signature
            .as_ref()
            .map(|signature| publisher_for_hash(&current.current, signature))
            .transpose()?;
        Ok((current.current == installed.revision
            && current.current_source == installed.update_source
            && publisher == installed.publisher
            && current.enabled
            && checks
            && known_base(manager, id, &installed.revision, source).as_ref() == Some(&base))
        .then_some(false))
    };
    let record = || {
        // The update is saved; without the record, the next one waits for review.
        if let Err(reason) = remember(manager, id, Some((source, &tip))) {
            eprintln!("Could not record the commit of plugin {id}: {reason}");
        }
        Ok(())
    };
    if !prepared.install_if(manager, &source.path, check, record)? {
        return Ok(None);
    }
    eprintln!(
        "Updated plugin {id} automatically from {} {} {}: commit {base} (revision {}) to commit {tip} (revision {})",
        source.repository, source.reference, source.path, installed.revision, candidate.revision
    );
    Ok(Some(Change {
        id: id.clone(),
        name: candidate.manifest.name.clone(),
        revision: candidate.revision.clone(),
        action: Action::Updated,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imports::partial::{plain, Hosted};
    use std::cell::Cell;

    const ID: &str = "example.one";
    const UPDATES: &str = r#","updates":{"defaultEnabled":true}"#;

    fn files(version: &str, extra: &str) -> Vec<(String, String)> {
        vec![
            (
                "plugins/one/manifest.json".into(),
                format!(r#"{{"id":"{ID}","name":"Example one","apiVersion":1{extra}}}"#),
            ),
            (
                "plugins/one/plugin.js".into(),
                format!("export function apply() {{}} // {version}"),
            ),
        ]
    }

    struct Fixture {
        home: tempfile::TempDir,
        hosted: Hosted,
        listed: BTreeSet<String>,
        reads: Cell<usize>,
    }
    impl Fixture {
        /// A repository at version 1, installed through review from `main` while listed.
        fn new() -> Self {
            let mut fixture = Self::unlisted();
            fixture.listed = BTreeSet::from([ID.to_owned()]);
            fixture.install("main");
            fixture
        }
        /// The same, installed before the person listed it.
        fn unlisted() -> Self {
            let mut fixture = Self {
                home: tempfile::tempdir().unwrap(),
                hosted: Hosted::new("sha1"),
                listed: BTreeSet::new(),
                reads: Cell::new(0),
            };
            fixture.hosted.commit("main", &files("1", UPDATES));
            fixture.install("main");
            fixture.listed = BTreeSet::from([ID.to_owned()]);
            fixture
        }
        fn open(&self, listed: BTreeSet<String>) -> Manager {
            let mut manager =
                Manager::open(Some(self.home.path().to_path_buf()), "default", false).unwrap();
            manager.same_source = Session::new(listed);
            manager
        }
        fn manager(&self) -> Manager {
            self.open(self.listed.clone())
        }
        /// A reviewed install of `reference`'s tip.
        fn install(&self, reference: &str) {
            self.install_with(&self.manager(), reference);
        }
        /// The same in a Buzz that doesn't keep the record, such as an older one.
        fn install_elsewhere(&self, reference: &str) {
            self.install_with(&self.open(BTreeSet::new()), reference);
        }
        fn install_with(&self, manager: &Manager, reference: &str) {
            let prepared =
                imports::prepare_local_git(&self.hosted.url(), reference, "plugins/one", None)
                    .unwrap();
            self.install_prepared(manager, prepared);
        }
        /// Installs `reference`'s tip with its commit saved, as a pinned import or an agent
        /// request does.
        fn install_pinned(&self, reference: &str) {
            let tip = &self.hosted.heads[reference];
            let prepared =
                imports::prepare_local_git_at(&self.hosted.url(), reference, "plugins/one", tip)
                    .unwrap();
            self.install_prepared(&self.manager(), prepared);
        }
        fn install_prepared(&self, manager: &Manager, prepared: PreparedImport) {
            prepared
                .install(manager, &prepared.preview.token, "plugins/one")
                .unwrap();
            if !info(manager).enabled {
                manager.change("enable", ID).unwrap();
            }
        }
        /// Runs one apply in a new app run, so each listed plugin is due.
        fn apply(&self) -> Vec<Change> {
            let fetch = |_: &Manager, source: &GitSource, installed: Option<&str>| {
                self.reads.set(self.reads.get() + 1);
                imports::prepare_local_git(
                    &source.repository,
                    &source.reference,
                    &source.path,
                    installed,
                )
            };
            apply(&self.manager(), &fetch).unwrap()
        }
        fn code(&self) -> String {
            let manager = self.manager();
            manager.module(ID, &info(&manager).revision).unwrap()
        }
        fn rewrite_main(&mut self, version: &str) {
            plain(
                &self.hosted.path(),
                &["update-ref", "-d", "refs/heads/main"],
                b"",
            );
            self.hosted.heads.remove("main");
            self.hosted.commit("main", &files(version, UPDATES));
        }
    }
    fn info(manager: &Manager) -> PluginInfo {
        manager
            .catalog()
            .unwrap()
            .plugins
            .into_iter()
            .find(|p| p.manifest.id == ID)
            .unwrap()
    }

    #[test]
    fn the_value_lists_valid_ids_or_nothing() {
        let parse = |value: &str| listed(Some(OsStr::new(value)));
        assert_eq!(
            parse("example.one,example-two"),
            BTreeSet::from(["example.one".into(), "example-two".into()])
        );
        assert!(listed(None).is_empty());
        for value in [
            "",
            ",",
            "example.one,",
            "example.one, example.two",
            " example.one",
            "Example.One",
            "*",
            "example.one;example.two",
        ] {
            assert!(parse(value).is_empty(), "{value:?}");
        }
    }

    #[test]
    fn follows_the_reference_from_the_commit_the_person_installed() {
        let mut fixture = Fixture::new();
        fixture.hosted.commit("main", &files("2", UPDATES));
        let changes = fixture.apply();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].action, Action::Updated);
        assert!(fixture.code().contains("// 2"));
        let updated = info(&fixture.manager());
        assert!(updated.enabled);
        assert!(matches!(
            updated.update_source,
            Some(InstallSource::Git(GitSource { commit: None, .. }))
        ));
        // The update recorded its own commit, so the next one follows on.
        fixture.hosted.commit("main", &files("3", UPDATES));
        assert_eq!(fixture.apply().len(), 1);
        assert!(fixture.code().contains("// 3"));
    }

    #[test]
    fn a_plugin_installed_before_it_was_listed_waits_for_one_review() {
        let mut fixture = Fixture::unlisted();
        fixture.hosted.commit("main", &files("2", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
        assert_eq!(
            fixture.reads.get(),
            0,
            "nothing to follow from, so nothing is read"
        );
        // The person reviews the update; Buzz follows on from it.
        fixture.install("main");
        fixture.hosted.commit("main", &files("3", UPDATES));
        assert_eq!(fixture.apply().len(), 1);
        assert!(fixture.code().contains("// 3"));
    }

    #[test]
    fn a_rewritten_reference_waits_for_review_even_with_the_same_plugin() {
        let mut fixture = Fixture::new();
        // New history whose first commit has the installed plugin unchanged.
        fixture.rewrite_main("1");
        assert!(fixture.apply().is_empty());
        fixture.hosted.commit("main", &files("2", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
    }

    #[test]
    fn added_access_waits_for_review() {
        let mut fixture = Fixture::new();
        let wider = format!(r#"{UPDATES},"host":{{"files":true}}"#);
        fixture.hosted.commit("main", &files("2", &wider));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
    }

    #[test]
    fn a_roll_back_holds() {
        let mut fixture = Fixture::new();
        // Rolled back from an update the person reviewed.
        fixture.hosted.commit("main", &files("2", UPDATES));
        fixture.install("main");
        fixture.manager().change("rollback", ID).unwrap();
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
        // Rolled back from an automatic update.
        fixture.install("main");
        fixture.hosted.commit("main", &files("3", UPDATES));
        assert_eq!(fixture.apply().len(), 1);
        fixture.manager().change("rollback", ID).unwrap();
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 2"));
    }

    #[test]
    fn a_change_made_where_the_record_isnt_kept_waits_for_review() {
        let mut fixture = Fixture::new();
        // An older Buzz updates and rolls back, back to the recorded copy.
        fixture.hosted.commit("main", &files("2", UPDATES));
        fixture.install_elsewhere("main");
        fixture
            .open(BTreeSet::new())
            .change("rollback", ID)
            .unwrap();
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
        // Or reinstalls the same copy from another reference.
        let mut fixture = Fixture::new();
        let main = fixture.hosted.heads["main"].clone();
        plain(
            &fixture.hosted.path(),
            &["update-ref", "refs/heads/side", &main],
            b"",
        );
        fixture.hosted.heads.insert("side".into(), main);
        fixture.install_elsewhere("side");
        fixture.hosted.commit("side", &files("side 2", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
    }

    #[test]
    fn an_install_at_a_saved_commit_never_moves() {
        let mut fixture = Fixture::new();
        fixture.install_pinned("main");
        assert!(matches!(
            info(&fixture.manager()).update_source,
            Some(InstallSource::Git(GitSource {
                commit: Some(_),
                ..
            }))
        ));
        fixture.hosted.commit("main", &files("2", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
        assert_eq!(fixture.reads.get(), 0, "a saved commit is never read");
    }

    #[test]
    fn only_listed_plugins_that_are_on_and_check_for_updates_follow() {
        let mut fixture = Fixture::new();
        fixture.hosted.commit("main", &files("2", UPDATES));
        let manager = fixture.manager();
        manager.change("disable", ID).unwrap();
        assert!(fixture.apply().is_empty());
        manager.change("enable", ID).unwrap();
        manager.change("disable-update-checks", ID).unwrap();
        assert!(fixture.apply().is_empty());
        manager.change("enable-update-checks", ID).unwrap();
        fixture.listed = BTreeSet::new();
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
        assert_eq!(fixture.reads.get(), 0);
    }

    #[test]
    fn a_read_is_due_once_per_interval_and_never_while_paused() {
        let fixture = Fixture::new();
        let manager = fixture.manager();
        let catalog = manager.catalog().unwrap();
        assert!(manager.same_source_updates_due(&catalog));
        let fetch = |_: &Manager, source: &GitSource, installed: Option<&str>| {
            imports::prepare_local_git(
                &source.repository,
                &source.reference,
                &source.path,
                installed,
            )
        };
        apply(&manager, &fetch).unwrap();
        assert!(!manager.same_source_updates_due(&catalog));

        let mut paused =
            Manager::open(Some(fixture.home.path().to_path_buf()), "default", true).unwrap();
        paused.same_source = Session::new(fixture.listed.clone());
        assert!(!paused.same_source_updates_due(&catalog));
        let refuse = |_: &Manager, _: &GitSource, _: Option<&str>| -> Result<PreparedImport> {
            panic!("a paused run reads nothing")
        };
        assert!(apply(&paused, &refuse).unwrap().is_empty());
    }
}
