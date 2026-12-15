//! Applies updates with no review for the plugins a person lists in
//! `BUZZ_AUTOMATIC_PLUGIN_UPDATES` when they come from the source the person already
//! installed: the same repository, reference and path, at a commit that descends from the
//! installed one. The update must keep the installed copy's host access and publisher, the
//! rule signed policies' automatic updates use. Anything else waits for the person's review,
//! and every install check still runs.
use crate::{
    atomic_write,
    automatic::{keeps_access_and_publisher, Action, Change},
    err,
    imports::{self, PreparedImport, RequiredCommit},
    Catalog, GitSource, InstallSource, Manager, PluginInfo, Registry, Result,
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
/// For each listed plugin, the commit its installed copy matches, so a later update can
/// prove it descends from it. Written only for listed plugins. It sits in the profile's
/// storage root, which protected workers can't write.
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
        // A managed policy's entry decides this plugin's updates instead.
        if manager.managed_entry(id).is_some() {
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
}

fn read_record(manager: &Manager) -> BTreeMap<String, Known> {
    fs::read(manager.root.join(RECORD))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Saves `known` for `id`. The caller holds the registry lock.
fn remember(manager: &Manager, id: &str, known: Known) -> Result<()> {
    let mut record = read_record(manager);
    if record.get(id) == Some(&known) {
        return Ok(());
    }
    record.insert(id.to_owned(), known);
    atomic_write(
        &manager.root.join(RECORD),
        &serde_json::to_vec(&record).map_err(err)?,
    )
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
    let base = read_record(manager)
        .remove(id)
        .filter(|known| known.revision == installed.revision && known.source == *source)
        .map(|known| known.commit);
    let prepared = fetch(manager, source, base.as_deref())?;
    let tip = prepared
        .preview
        .commit
        .clone()
        .ok_or("The repository read has no commit")?;
    let candidate = prepared
        .preview
        .candidates
        .iter()
        .find(|c| c.path == source.path && c.manifest.id == *id)
        .ok_or("The repository no longer has this plugin at its installed path")?;
    let known = Known {
        revision: candidate.revision.clone(),
        source: source.clone(),
        commit: tip.clone(),
    };
    if candidate.revision == installed.revision {
        // The installed copy is this commit's: a later update must descend from it.
        let _lock = manager.lock()?;
        remember(manager, id, known)?;
        return Ok(None);
    }
    let Some(base) = base else {
        eprintln!(
            "Plugin {id} has an update at commit {tip}, but Buzz does not know which commit is installed; the update waits for review"
        );
        return Ok(None);
    };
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
    // was and that nothing else now decides its updates.
    let check = |registry: &Registry| -> Result<Option<bool>> {
        if manager.managed_entry(id).is_some() {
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
        Ok((current.current == installed.revision
            && current.current_source == installed.update_source
            && current.enabled
            && checks)
            .then_some(false))
    };
    let record = || {
        // The update is saved; without the record, the next one waits for review.
        if let Err(reason) = remember(manager, id, known.clone()) {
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
    use std::cell::RefCell;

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
        fetched: RefCell<Vec<Option<String>>>,
    }
    impl Fixture {
        /// A repository at version 1, installed and on from `main`.
        fn new() -> Self {
            let mut fixture = Self {
                home: tempfile::tempdir().unwrap(),
                hosted: Hosted::new("sha1"),
                listed: BTreeSet::from([ID.to_owned()]),
                fetched: Default::default(),
            };
            fixture.hosted.commit("main", &files("1", UPDATES));
            fixture.install("main");
            fixture
        }
        fn manager(&self) -> Manager {
            let mut manager =
                Manager::open(Some(self.home.path().to_path_buf()), "default", false).unwrap();
            manager.same_source = Session::new(self.listed.clone());
            manager
        }
        fn install(&self, reference: &str) {
            self.install_from(
                imports::prepare_local_git(&self.hosted.url(), reference, "plugins/one", None)
                    .unwrap(),
            );
        }
        /// Installs `reference`'s tip with its commit saved, as a pinned import or an agent
        /// request does.
        fn install_pinned(&self, reference: &str) {
            let tip = &self.hosted.heads[reference];
            self.install_from(
                imports::prepare_local_git_at(&self.hosted.url(), reference, "plugins/one", tip)
                    .unwrap(),
            );
        }
        fn install_from(&self, prepared: PreparedImport) {
            let manager = self.manager();
            prepared
                .install(&manager, &prepared.preview.token, "plugins/one")
                .unwrap();
            if !info(&manager).enabled {
                manager.change("enable", ID).unwrap();
            }
        }
        /// Runs one apply in a new app run, so each listed plugin is due.
        fn apply(&self) -> Vec<Change> {
            let fetch = |_: &Manager, source: &GitSource, installed: Option<&str>| {
                self.fetched.borrow_mut().push(installed.map(str::to_owned));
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
    fn follows_the_installed_reference_once_it_knows_the_installed_commit() {
        let mut fixture = Fixture::new();
        // The first read finds nothing new and records the commit the copy matches.
        assert!(fixture.apply().is_empty());
        fixture.hosted.commit("main", &files("2", UPDATES));
        let changes = fixture.apply();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].action, Action::Updated);
        assert!(fixture.code().contains("// 2"));
        let updated = info(&fixture.manager());
        assert!(updated.enabled);
        assert!(
            updated.previous.is_some(),
            "the old version stays for rollback"
        );
        assert!(matches!(
            updated.update_source,
            Some(InstallSource::Git(GitSource { commit: None, .. }))
        ));
        // The update recorded its own commit, so the next one follows on.
        fixture.hosted.commit("main", &files("3", UPDATES));
        assert_eq!(fixture.apply().len(), 1);
        assert!(fixture.code().contains("// 3"));
        let fetched = fixture.fetched.borrow();
        assert_eq!(fetched[0], None);
        assert!(fetched[1..].iter().all(Option::is_some));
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
        assert!(fixture.apply().is_empty());
        fixture.hosted.commit("main", &files("2", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
        assert!(
            fixture.fetched.borrow().is_empty(),
            "a saved commit is never read"
        );
    }

    #[test]
    fn an_update_waits_for_review_while_the_installed_commit_is_unknown() {
        let mut fixture = Fixture::new();
        fixture.hosted.commit("main", &files("2", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
    }

    #[test]
    fn a_rewritten_reference_waits_for_review() {
        let mut fixture = Fixture::new();
        fixture.apply();
        // Someone replaces main with new history that lacks the installed commit.
        plain(
            &fixture.hosted.path(),
            &["update-ref", "-d", "refs/heads/main"],
            b"",
        );
        fixture.hosted.heads.remove("main");
        fixture.hosted.commit("main", &files("0", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
    }

    #[test]
    fn added_access_waits_for_review() {
        let mut fixture = Fixture::new();
        fixture.apply();
        let wider = format!(r#"{UPDATES},"host":{{"files":true}}"#);
        fixture.hosted.commit("main", &files("2", &wider));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
    }

    #[test]
    fn a_commit_known_on_one_reference_does_not_carry_to_another() {
        let mut fixture = Fixture::new();
        fixture.apply();
        // The person reinstalls the same version from `side`, which starts at main's tip.
        let main = fixture.hosted.heads["main"].clone();
        plain(
            &fixture.hosted.path(),
            &["update-ref", "refs/heads/side", &main],
            b"",
        );
        fixture.hosted.heads.insert("side".into(), main);
        fixture.install("side");
        fixture.hosted.commit("side", &files("side 2", UPDATES));
        assert!(fixture.apply().is_empty());
        assert!(fixture.code().contains("// 1"));
    }

    #[test]
    fn only_listed_plugins_that_are_on_and_check_for_updates_follow() {
        let mut fixture = Fixture::new();
        fixture.apply();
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
        assert_eq!(fixture.fetched.borrow().len(), 1, "only the first read");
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
