use super::Result;
use crate::relay::agent::AgentEvent;
use rusqlite::{params, Connection, Transaction};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

pub(super) struct Store {
    connection: Connection,
    last_pruned: i64,
    path: PathBuf,
    seeded: HashMap<String, HashSet<String>>,
}
pub(super) struct CaptureSettings {
    pub observer: bool,
    pub metrics: bool,
    pub days: u32,
    pub revision: i64,
}
type StoredRow = (i64, i64, String);
fn database<T>(result: rusqlite::Result<T>) -> Result<T> {
    result.map_err(|_| "Local archive storage failed; retry without deleting the archive".into())
}
fn valid_kind(kind: u16) -> Result<()> {
    if matches!(kind, 24200 | 44200) {
        Ok(())
    } else {
        Err("Unsupported archive kind".into())
    }
}
fn enforce_quota(
    transaction: &Transaction<'_>,
    viewer: &str,
    community: &str,
    subscription: &str,
    kind: u16,
    agent: Option<&str>,
    cap: i64,
) -> Result<()> {
    let used: i64 = database(transaction.query_row(
        "SELECT bytes FROM archive_usage WHERE viewer=?1 AND community=?2 AND subscription=?3 AND agent=?4",
        params![viewer, community, subscription, agent.unwrap_or("")],
        |row| row.get(0),
    ))?;
    if used <= cap {
        return Ok(());
    }
    let suffix = if agent.is_some() { " AND agent=?4" } else { "" };
    let mut statement = database(transaction.prepare(&format!(
        "SELECT seq,bytes FROM archive_events WHERE viewer=?1 AND community=?2 AND kind=?3{suffix} ORDER BY seq"
    )))?;
    let mut rows = database(if let Some(agent) = agent {
        statement.query(params![viewer, community, kind, agent])
    } else {
        statement.query(params![viewer, community, kind])
    })?;
    let mut overflow = used - cap;
    let mut cutoff = 0;
    while overflow > 0 {
        let row = database(rows.next())?.ok_or("Archive usage mismatch")?;
        cutoff = database(row.get(0))?;
        overflow -= database(row.get::<_, i64>(1))?;
    }
    drop(rows);
    drop(statement);
    let sql = format!(
        "DELETE FROM archive_events WHERE viewer=?1 AND community=?2 AND kind=?3{suffix} AND seq<=?5"
    );
    // ?4 is intentionally unused by the community-wide predicate.
    database(transaction.execute(&sql, params![viewer, community, kind, agent, cutoff]))?;
    Ok(())
}
impl Store {
    pub(super) fn open(path: PathBuf) -> Result<Self> {
        let parent = path.parent().ok_or("Archive location unavailable")?;
        std::fs::create_dir_all(parent).map_err(|_| "Archive directory unavailable")?;
        let connection = database(Connection::open(&path))?;
        database(connection.busy_timeout(std::time::Duration::from_secs(2)))?;
        // On a new database auto-vacuum must be configured before BEGIN creates
        // its header. Switching from NONE only sets a connection flag: existing
        // databases cannot change mode without VACUUM, which we never run here.
        let vacuum: u32 = database(connection.query_row("PRAGMA auto_vacuum", [], |r| r.get(0)))?;
        if vacuum == 0 {
            database(connection.execute_batch("PRAGMA auto_vacuum=INCREMENTAL"))?;
        }
        // Lock before checking the version. An older process may wait behind a
        // migration, but must never downgrade or otherwise mutate a newer file.
        database(connection.execute_batch("BEGIN IMMEDIATE"))?;
        let version: u32 = database(connection.query_row("PRAGMA user_version", [], |r| r.get(0)))?;
        if version > 2 {
            database(connection.execute_batch("ROLLBACK"))?;
            return Err("Archive was created by a newer app".into());
        }
        if version == 0 {
            database(
                connection.execute_batch(include_str!("../../../src/features/archive/schema.sql")),
            )?;
        } else if version == 1 {
            database(
                connection
                    .execute_batch(include_str!("../../../src/features/archive/migrate-v2.sql")),
            )?;
        }
        database(connection.execute_batch(
            "PRAGMA user_version=2; COMMIT; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON;",
        ))?;
        Ok(Self {
            connection,
            last_pruned: 0,
            path,
            seeded: HashMap::new(),
        })
    }

    pub(super) fn seed(&mut self, viewer: &str, community: &str) -> Result<()> {
        if self
            .seeded
            .get(viewer)
            .is_some_and(|communities| communities.contains(community))
        {
            return Ok(());
        }
        let transaction = database(
            self.connection
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate),
        )?;
        database(transaction.execute(
            "INSERT OR IGNORE INTO archive_partitions(viewer,community) VALUES (?1,?2)",
            params![viewer, community],
        ))?;
        for (name, days, budget) in [
            ("observer", 30, 512 * 1024 * 1024),
            ("metrics", 90, 64 * 1024 * 1024),
        ] {
            database(transaction.execute(
                "INSERT OR IGNORE INTO archive_subscriptions(viewer,community,name,days,budget) VALUES (?1,?2,?3,?4,?5)",
                params![viewer, community, name, days, budget],
            ))?;
        }
        database(transaction.commit())?;
        self.seeded
            .entry(viewer.to_string())
            .or_default()
            .insert(community.to_string());
        Ok(())
    }
    fn revision(&self, viewer: &str, community: &str) -> Result<i64> {
        database(self.connection.query_row(
            "SELECT revision FROM archive_partitions WHERE viewer=?1 AND community=?2",
            params![viewer, community],
            |r| r.get(0),
        ))
    }
    pub(super) fn settings(&self, viewer: &str, community: &str) -> Result<Value> {
        // One statement is one SQLite snapshot: values and CAS revision cannot tear.
        database(self.connection.query_row(
            "SELECT o.enabled,o.days,m.enabled,p.revision,(SELECT COALESCE(SUM(bytes),0) FROM archive_usage WHERE viewer=p.viewer AND community=p.community AND agent='') FROM archive_partitions p JOIN archive_subscriptions o USING(viewer,community) JOIN archive_subscriptions m USING(viewer,community) WHERE p.viewer=?1 AND p.community=?2 AND o.name='observer' AND m.name='metrics'",
            params![viewer, community],
            |r| Ok(json!({"observer":r.get::<_,bool>(0)?,"observerDays":r.get::<_,u32>(1)?,"metrics":r.get::<_,bool>(2)?,"revision":r.get::<_,i64>(3)?,"location":"device","path":self.path.to_string_lossy(),"bytes":r.get::<_,i64>(4)?})),
        ))
    }
    fn with_full_sync<T>(&mut self, work: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        database(self.connection.execute_batch("PRAGMA synchronous=FULL"))?;
        let result = work(self);
        let restore = database(self.connection.execute_batch("PRAGMA synchronous=NORMAL"));
        match (result, restore) {
            (Ok(value), Ok(())) => Ok(value),
            (Err(error), _) => Err(error),
            (Ok(_), Err(error)) => Err(error),
        }
    }
    pub(super) fn configure(
        &mut self,
        viewer: &str,
        community: &str,
        settings: CaptureSettings,
        now: i64,
    ) -> Result<Value> {
        let CaptureSettings {
            observer,
            metrics,
            days,
            revision,
        } = settings;
        if !(1..=90).contains(&days) {
            return Err("Observer retention must be 1 to 90 days".into());
        }
        self.with_full_sync(|store| {
            let transaction = database(
                store
                    .connection
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate),
            )?;
            let changed = database(transaction.execute("UPDATE archive_partitions SET revision=revision+1 WHERE viewer=?1 AND community=?2 AND revision=?3",params![viewer,community,revision]))?;
            if changed != 1 {
                return Err("Archive settings changed; reload and retry".into());
            }
            database(transaction.execute("UPDATE archive_subscriptions SET enabled=?3, days=?4 WHERE viewer=?1 AND community=?2 AND name='observer'", params![viewer,community,observer,days]))?;
            database(transaction.execute("UPDATE archive_subscriptions SET enabled=?3 WHERE viewer=?1 AND community=?2 AND name='metrics'",params![viewer,community,metrics]))?;
            database(transaction.commit())?;
            store.last_pruned = 0;
            store.prune(now)?;
            store.settings(viewer, community)
        })
    }
    fn vacuum(&self, pages: u32) -> Result<()> {
        // This pragma yields one row per reclaimed page. execute_batch steps it
        // only once; drain it or a large clear reclaims just a single page.
        let mut statement = database(
            self.connection
                .prepare(&format!("PRAGMA incremental_vacuum({pages})")),
        )?;
        let mut rows = database(statement.query([]))?;
        while database(rows.next())?.is_some() {}
        Ok(())
    }
    pub(super) fn prune(&mut self, now: i64) -> Result<()> {
        if now < self.last_pruned + 60 {
            return Ok(());
        }
        // Across inactive partitions too. Indexed expiry, enforced on every host operation.
        database(self.connection.execute("DELETE FROM archive_events WHERE seq IN (SELECT e.seq FROM archive_events e JOIN archive_subscriptions s ON s.viewer=e.viewer AND s.community=e.community AND s.name=e.subscription WHERE e.created <= ?1-s.days*86400)",[now]))?;
        let _ = self.vacuum(64);
        self.last_pruned = now;
        Ok(())
    }
    pub(super) fn ingest(
        &mut self,
        viewer: &str,
        community: &str,
        event: &AgentEvent,
        revision: i64,
        now: i64,
    ) -> Result<()> {
        let raw = serde_json::to_string(event).map_err(|_| "Invalid archive envelope")?;
        let subscription = if event.kind == 24200 {
            "observer"
        } else {
            "metrics"
        };
        let transaction = database(
            self.connection
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate),
        )?;
        let current: i64 = database(transaction.query_row(
            "SELECT revision FROM archive_partitions WHERE viewer=?1 AND community=?2",
            params![viewer, community],
            |r| r.get(0),
        ))?;
        if current != revision {
            return Err("Archive revision changed".into());
        }
        let (enabled, budget): (bool, i64) = database(transaction.query_row(
            "SELECT enabled,budget FROM archive_subscriptions WHERE viewer=?1 AND community=?2 AND name=?3",
            params![viewer, community, subscription],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ))?;
        if enabled {
            {
                let mut insert = database(transaction.prepare_cached(
                    "INSERT OR IGNORE INTO archive_events(viewer,community,subscription,id,agent,kind,created,received,bytes,envelope) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                ))?;
                database(insert.execute(params![
                    viewer,
                    community,
                    subscription,
                    event.id,
                    event.pubkey,
                    event.kind,
                    event.created_at as i64,
                    now,
                    raw.len() as i64,
                    raw
                ]))?;
            }
            enforce_quota(
                &transaction,
                viewer,
                community,
                subscription,
                event.kind,
                Some(event.pubkey.as_str()),
                budget / 4,
            )?;
            enforce_quota(
                &transaction,
                viewer,
                community,
                subscription,
                event.kind,
                None,
                budget,
            )?;
        }
        database(transaction.commit())
    }
    pub(super) fn clear(&mut self, viewer: &str, community: &str, kind: Option<u16>) -> Result<()> {
        if let Some(kind) = kind {
            valid_kind(kind)?;
        }
        self.with_full_sync(|store| {
            let transaction = database(
                store
                    .connection
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate),
            )?;
            database(transaction.execute(
                "UPDATE archive_partitions SET revision=revision+1 WHERE viewer=?1 AND community=?2",
                params![viewer, community],
            ))?;
            database(transaction.execute("DELETE FROM archive_events WHERE viewer=?1 AND community=?2 AND (?3 IS NULL OR kind=?3)",params![viewer,community,kind]))?;
            database(transaction.commit())?;
            // The delete has committed. Optional space reclamation cannot undo it
            // or truthfully turn this into a failed clear; prune will retry vacuum.
            let _ = store.vacuum(0);
            // Move the shrunken database out of WAL before returning; an active
            // reader may defer this, so reclamation cannot decide delete success.
            let _ = store
                .connection
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)");
            Ok(())
        })
    }
    pub(super) fn agents(&self, viewer: &str, community: &str, kind: u16) -> Result<Vec<String>> {
        let mut statement = database(self.connection.prepare("SELECT DISTINCT agent FROM archive_events WHERE viewer=?1 AND community=?2 AND kind=?3 ORDER BY agent LIMIT 256"))?;
        let rows = database(statement.query_map(params![viewer, community, kind], |r| r.get(0)))?;
        database(rows.collect())
    }
    pub(super) fn read(
        &self,
        viewer: &str,
        community: &str,
        kind: u16,
        agent: Option<&str>,
        before: Option<i64>,
    ) -> Result<(Vec<StoredRow>, i64)> {
        valid_kind(kind)?;
        if agent.is_some_and(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
            || before.is_some_and(|v| v <= 0)
        {
            return Err("Invalid archive page".into());
        }
        let mut statement = database(self.connection.prepare("SELECT seq,received,envelope FROM archive_events WHERE viewer=?1 AND community=?2 AND kind=?3 AND (?4 IS NULL OR agent=?4) AND (?5 IS NULL OR seq<?5) AND created > strftime('%s','now')-(SELECT days*86400 FROM archive_subscriptions WHERE viewer=?1 AND community=?2 AND name=subscription) ORDER BY seq DESC LIMIT 100"))?;
        let rows = database(statement.query_map(
            params![viewer, community, kind, agent, before],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        ))?;
        let mut result = Vec::new();
        for row in rows {
            let (seq, received, raw) = database(row)?;
            result.push((seq, received, raw));
        }
        Ok((result, self.revision(viewer, community)?))
    }
}

#[cfg(test)]
mod contention_tests {
    use super::*;
    use crate::{
        archive::{execute, ArchiveHost, Request},
        identity::{EventTemplate, IdentityHost},
    };
    use std::sync::{Arc, Mutex};

    #[tokio::test]
    async fn sqlite_wait_does_not_hold_identity_signing_lock() {
        // A busy callback is the explicit barrier: signing starts only once the
        // archive operation has entered SQLite and is blocked by another writer.
        static BUSY: Mutex<Option<tokio::sync::oneshot::Sender<()>>> = Mutex::new(None);
        static RELEASE: std::sync::Condvar = std::sync::Condvar::new();
        static WAITING: Mutex<bool> = Mutex::new(false);
        fn blocked(_: i32) -> bool {
            let mut waiting = WAITING.lock().unwrap();
            *waiting = true;
            if let Some(sender) = BUSY.lock().unwrap().take() {
                let _ = sender.send(());
            }
            while *waiting {
                waiting = RELEASE.wait(waiting).unwrap();
            }
            false
        }
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("busy.sqlite3");
        let identity = IdentityHost::fixture();
        let viewer = identity.viewer().await.unwrap();
        let mut store = Store::open(path.clone()).unwrap();
        store.seed(&viewer, "https://a.test").unwrap();
        store.connection.busy_handler(Some(blocked)).unwrap();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
        let (sender, entered) = tokio::sync::oneshot::channel();
        *BUSY.lock().unwrap() = Some(sender);
        let host = ArchiveHost(Arc::new(Mutex::new(Some(store))));
        let other = identity.clone();
        let work = tokio::spawn(async move {
            execute(
                &other,
                host,
                path,
                "https://a.test".into(),
                viewer,
                Request::Settings,
            )
            .await
        });
        entered.await.unwrap();
        let signed = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            identity.sign(EventTemplate {
                kind: 1,
                created_at: 1,
                tags: vec![],
                content: "independent signing".into(),
            }),
        )
        .await;
        // Always release before asserting, including when the old lock scope times out.
        *WAITING.lock().unwrap() = false;
        RELEASE.notify_one();
        blocker.execute_batch("ROLLBACK").unwrap();
        let _ = work.await.unwrap();
        assert!(signed.expect("SQLite blocked identity signing").is_ok());
    }

    fn sample_event(id_byte: &str, created_at: u64) -> AgentEvent {
        AgentEvent {
            id: id_byte.repeat(64),
            pubkey: "a".repeat(64),
            sig: "b".repeat(128),
            created_at,
            kind: 24200,
            tags: vec![],
            content: "event".into(),
        }
    }

    fn synchronous_level(store: &Store) -> i64 {
        store
            .connection
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn open_uses_wal_with_normal_sync_and_caches_partition_seeding() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("archive.sqlite3");
        let mut store = Store::open(path.clone()).unwrap();

        let journal_mode: String = store
            .connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
        assert_eq!(synchronous_level(&store), 1);

        let viewer = "1".repeat(64);
        store.seed(&viewer, "https://a.test").unwrap();

        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
        store
            .connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();

        assert!(store.seed(&viewer, "https://a.test").is_ok());
        assert!(store.seed(&viewer, "https://b.test").is_err());

        blocker.execute_batch("ROLLBACK").unwrap();
        store.seed(&viewer, "https://b.test").unwrap();
    }

    #[test]
    fn configure_and_clear_run_under_full_sync_while_ingest_stays_normal() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("durability.sqlite3");
        let mut store = Store::open(path).unwrap();
        let viewer = "2".repeat(64);
        let community = "https://a.test";
        store.seed(&viewer, community).unwrap();

        store
            .connection
            .execute_batch(
                "CREATE TEMP TABLE sync_audit (op TEXT NOT NULL, level INTEGER NOT NULL);
                 CREATE TEMP TRIGGER audit_partition_update
                   AFTER UPDATE ON archive_partitions
                   BEGIN
                     INSERT INTO sync_audit(op, level)
                     SELECT 'partition', synchronous FROM pragma_synchronous;
                   END;
                 CREATE TEMP TRIGGER audit_event_insert
                   AFTER INSERT ON archive_events
                   BEGIN
                     INSERT INTO sync_audit(op, level)
                     SELECT 'ingest', synchronous FROM pragma_synchronous;
                   END;",
            )
            .unwrap();

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let updated = store
            .configure(
                &viewer,
                community,
                CaptureSettings {
                    observer: true,
                    metrics: false,
                    days: 14,
                    revision: 0,
                },
                now,
            )
            .unwrap();
        assert_eq!(updated["revision"], 1);
        assert_eq!(synchronous_level(&store), 1);

        let stale = store.configure(
            &viewer,
            community,
            CaptureSettings {
                observer: true,
                metrics: true,
                days: 30,
                revision: 0,
            },
            now,
        );
        assert!(stale.is_err());
        assert_eq!(synchronous_level(&store), 1);

        let event = sample_event("c", now as u64);
        store.ingest(&viewer, community, &event, 1, now).unwrap();
        assert_eq!(synchronous_level(&store), 1);
        let (before_clear, before_revision) =
            store.read(&viewer, community, 24200, None, None).unwrap();
        assert_eq!(before_clear.len(), 1);
        assert_eq!(before_revision, 1);

        store.clear(&viewer, community, Some(24200)).unwrap();
        assert_eq!(synchronous_level(&store), 1);

        let (rows, revision) = store.read(&viewer, community, 24200, None, None).unwrap();
        assert!(rows.is_empty());
        assert_eq!(revision, 2);

        let mut statement = store
            .connection
            .prepare("SELECT op, level FROM sync_audit ORDER BY rowid")
            .unwrap();
        let observed: Vec<(String, i64)> = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(|row| row.unwrap())
            .collect();
        assert_eq!(
            observed,
            vec![
                ("partition".to_string(), 2),
                ("ingest".to_string(), 1),
                ("partition".to_string(), 2),
            ]
        );
    }
}
