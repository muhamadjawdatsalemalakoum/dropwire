//! Blob store setup, and what the store keeps.
//!
//! Received content lands in the store first and is then copied out to the
//! folder the receiver chose. The store must not keep that second copy once it
//! is no longer needed, so garbage collection is on, and a receive holds its
//! data with a named tag only while the data can still be used to resume:
//!
//! - while the receive runs, and after it fails or is interrupted (so Resume
//!   and a retry reuse what already arrived);
//! - not after every file is saved, not after the user cancels, and not once
//!   the record is cleared from history.
//!
//! Sends hold their imported content with temp tags for as long as they serve
//! it. Sent files are imported by reference, and the collector only ever
//! deletes files inside the store's own directory (it removes the database
//! rows of a referenced entry and leaves the file alone), so the originals are
//! never touched.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;

use anyhow::Context;
use iroh_blobs::api::Store;
use iroh_blobs::store::fs::options::Options;
use iroh_blobs::store::fs::FsStore;
use iroh_blobs::store::GcConfig;
use iroh_blobs::{Hash, HashAndFormat};
use n0_future::StreamExt;

use crate::catalog::{Status, TransferRecord};
use crate::error::Result;
use crate::progress::{Direction, ErrorCode, TransferId};

/// The ALPN advertised/dialed for the blobs protocol.
///
/// Centralized so a future rename in iroh-blobs is a one-line change. (`sendme`
/// uses `iroh_blobs::protocol::ALPN`; the README uses `iroh_blobs::ALPN` — they
/// are the same re-export.)
pub const BLOBS_ALPN: &[u8] = iroh_blobs::ALPN;

/// How often unreferenced content is collected. Short enough that the copy of
/// a finished receive is gone soon after its files are saved.
const GC_INTERVAL: Duration = Duration::from_secs(60);

#[cfg(feature = "test-utils")]
static GC_INTERVAL_OVERRIDE_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Test-only: collect garbage this often in every engine started afterwards in
/// this process, so tests can watch the store shrink.
#[cfg(feature = "test-utils")]
#[doc(hidden)]
pub fn set_gc_interval_for_tests(interval: Duration) {
    GC_INTERVAL_OVERRIDE_MS.store(
        interval.as_millis() as u64,
        std::sync::atomic::Ordering::Relaxed,
    );
}

fn gc_interval() -> Duration {
    #[cfg(feature = "test-utils")]
    {
        let ms = GC_INTERVAL_OVERRIDE_MS.load(std::sync::atomic::Ordering::Relaxed);
        if ms > 0 {
            return Duration::from_millis(ms);
        }
    }
    GC_INTERVAL
}

/// Open (or create) the persistent on-disk BLAKE3 store.
///
/// Persistence is what makes resume work across app restarts — interrupted
/// transfers keep their partial data here (unlike `MemStore`).
pub async fn open(blobs_dir: &Path) -> Result<FsStore> {
    std::fs::create_dir_all(blobs_dir)?;
    // Same database path `FsStore::load` uses, so existing stores open as before.
    let mut options = Options::new(blobs_dir);
    options.gc = Some(GcConfig {
        interval: gc_interval(),
        add_protected: None,
    });
    let db = blobs_dir.join("blobs.db");
    ensure_db_usable(&db)?;
    let probed = {
        let db = db.clone();
        tokio::task::spawn_blocking(move || open_and_close(&db)).await
    };
    match probed {
        Ok(Ok(())) => {
            // Only tidying, so on its own: nothing that goes wrong in there
            // may count as damage.
            let db = db.clone();
            if let Ok(Err(e)) = tokio::task::spawn_blocking(move || shrink(&db)).await {
                tracing::warn!("could not shrink the blob store: {e}");
            }
        }
        // The disk, not the database: nothing is lost, so touch nothing.
        Ok(Err(e)) if !is_damage(&e) => {
            let reason = match &e {
                redb::Error::Io(io) => crate::fail::io_reason(io).1,
                other => other.to_string(),
            };
            return Err(anyhow::Error::new(e)
                .context(format!(
                    "the storage in {} could not be opened: {reason}",
                    blobs_dir.display()
                ))
                .into());
        }
        // Damaged. (An assertion inside the database counts too: that is how a
        // file cut short by a power loss shows up.)
        damaged => {
            tracing::warn!(
                "the blob store in {} is damaged ({damaged:?}); starting a new one",
                blobs_dir.display()
            );
            start_over(blobs_dir)?;
        }
    }
    // Checked above, so this takes a moment. Should it hang all the same (see
    // `ensure_db_usable`), an error the app can show beats a window that never
    // opens.
    let store = tokio::time::timeout(LOAD_TIMEOUT, FsStore::load_with_opts(db, options))
        .await
        .map_err(|_| anyhow::anyhow!("the storage in {} did not open", blobs_dir.display()))?
        .context("open blob store")?;
    Ok(store)
}

/// How long the store gets to load before that is reported as a failure.
const LOAD_TIMEOUT: Duration = Duration::from_secs(60);

/// Open the store's database the way iroh-blobs will, write to it, and close
/// it again. Any error here would leave `FsStore::load` hanging for good (see
/// [`ensure_db_usable`]). Opening also finishes the repair an unclean exit
/// asks for, so the real load finds a database in order.
fn open_and_close(db: &Path) -> std::result::Result<(), redb::Error> {
    let db = redb::Database::create(db)?;
    db.begin_write()?.commit()?;
    Ok(())
}

/// Below this size, space the database no longer uses is not worth a start's
/// time.
const SHRINK_ABOVE: u64 = 8 * 1024 * 1024;

/// Give back what the database no longer uses. Files of up to 16 KB are kept
/// inside it, and it does not shrink when they go: after a folder of thousands
/// of them, a file of up to their total size stayed behind for good, holding
/// nothing. Done at start because it needs the database to itself.
fn shrink(path: &Path) -> std::result::Result<(), redb::Error> {
    let size = std::fs::metadata(path)?.len();
    if size < SHRINK_ABOVE {
        return Ok(());
    }
    let mut db = redb::Database::create(path)?;
    let txn = db.begin_write()?;
    let stats = txn.stats()?;
    txn.abort()?;
    // Moving data that is in use takes time, so wait until most of it is not.
    if stats.allocated_pages() * stats.page_size() as u64 <= size / 2 {
        db.compact()?;
    }
    Ok(())
}

/// Whether the database itself is unusable, rather than the disk it is on.
fn is_damage(e: &redb::Error) -> bool {
    match e {
        redb::Error::Io(io) => matches!(
            io.kind(),
            std::io::ErrorKind::InvalidData | std::io::ErrorKind::UnexpectedEof
        ),
        redb::Error::Corrupted(_)
        | redb::Error::UpgradeRequired(_)
        | redb::Error::RepairAborted => true,
        _ => false,
    }
}

/// Empty the store's folder. Only reached when its database cannot be read,
/// which leaves everything else in there unusable as well. Nothing of the
/// user's is lost: received files were copied out to where they belong, and
/// sent ones were only ever referenced. An unfinished receive starts over.
fn start_over(blobs_dir: &Path) -> Result<()> {
    for sub in ["data", "temp"] {
        let _ = std::fs::remove_dir_all(blobs_dir.join(sub));
    }
    // Last, so that a crash half way through is found and finished next time.
    std::fs::remove_file(blobs_dir.join("blobs.db")).context("remove the damaged blob store")?;
    Ok(())
}

/// Whether the store has stopped working for good. Its database gives up at the
/// first write that fails, which in practice means the disk was full at that
/// moment. Nothing can be sent or received from then on, whatever is freed,
/// until the store is opened again.
pub(crate) async fn has_stopped(store: &Store) -> bool {
    store.tags().get("any").await.is_err()
}

/// Whether the disk that `dir` is on has no room left. Asked after the store
/// failed to keep something, because it does not say why it could not.
pub(crate) fn disk_is_full(dir: &Path) -> bool {
    let probe = dir.join("space-check");
    let written = std::fs::write(&probe, vec![1u8; 1024 * 1024]);
    let _ = std::fs::remove_file(&probe);
    written.is_err_and(|e| crate::fail::io_reason(&e).0 == ErrorCode::DiskFull)
}

/// Tags that hold a receive's data are named after the transfer.
const RECEIVE_TAG_PREFIX: &str = "recv/";

fn receive_tag(id: TransferId) -> String {
    format!("{RECEIVE_TAG_PREFIX}{id}")
}

/// Keep a receive's content (the collection and every file in it, whole or
/// partial) out of garbage collection until [`release_receive`].
pub(crate) async fn hold_receive(store: &Store, id: TransferId, hash: Hash) -> anyhow::Result<()> {
    store
        .tags()
        .set(receive_tag(id), HashAndFormat::hash_seq(hash))
        .await
        .context("hold received data")?;
    Ok(())
}

/// Let the next collection reclaim a receive's content (unless another tag
/// still holds it). Best effort: a failure only means the data stays a while.
pub(crate) async fn release_receive(store: &Store, id: TransferId) {
    if let Err(e) = store.tags().delete(receive_tag(id)).await {
        tracing::warn!("could not release data of receive {id}: {e}");
    }
}

/// Only a full delivery supersedes unrelated selections of the same hash.
/// The catalog already retires attempts covered by a new selection in the
/// same folder. Never drop a different selection's only resume tag here.
pub(crate) fn releasable<'a>(
    records: impl Iterator<Item = &'a TransferRecord>,
    id: TransferId,
    hash: &str,
    full: bool,
) -> Vec<TransferId> {
    records
        .filter(|r| {
            r.direction == Direction::Receive
                && r.hash == hash
                && r.status != Status::Active
                && (full || r.id == id)
        })
        .map(|r| r.id)
        .collect()
}

/// Reconcile tags once at startup. Index completions once instead of scanning
/// the entire catalog for every interrupted receive.
pub(crate) async fn reconcile_receive_tags<'a>(
    store: &Store,
    records: impl Iterator<Item = &'a TransferRecord> + Clone,
) {
    let mut completed = HashMap::new();
    for rec in records.clone().filter(|r| {
        r.direction == Direction::Receive && r.status == Status::Done && r.selected.is_none()
    }) {
        let latest = completed.entry(rec.hash.as_str()).or_insert(0);
        *latest = (*latest).max(rec.updated_at);
    }
    let keep: Vec<_> = records
        .filter(|r| {
            r.direction == Direction::Receive
                && matches!(
                    r.status,
                    Status::Active | Status::Interrupted | Status::Error
                )
                && completed
                    .get(r.hash.as_str())
                    .is_none_or(|&when| when < r.created_at)
        })
        .collect();
    let keep_names: HashSet<String> = keep.iter().map(|r| receive_tag(r.id)).collect();

    let mut stale = Vec::new();
    match store.tags().list_prefix(RECEIVE_TAG_PREFIX).await {
        Ok(mut tags) => {
            while let Some(tag) = tags.next().await {
                let Ok(tag) = tag else { continue };
                let name = String::from_utf8_lossy(tag.name.as_ref()).to_string();
                if !keep_names.contains(&name) {
                    stale.push(name);
                }
            }
        }
        Err(e) => tracing::warn!("could not list receive tags: {e}"),
    }
    for name in stale {
        if let Err(e) = store.tags().delete(&name).await {
            tracing::warn!("could not drop stale tag {name}: {e}");
        }
    }

    for rec in keep {
        let Some(hash) = recorded_hash(&rec.hash) else {
            continue;
        };
        if let Err(e) = hold_receive(store, rec.id, hash).await {
            tracing::warn!("could not keep data of receive {}: {e:#}", rec.id);
        }
    }
}

/// The hash in a history record, if it is one. Parsing panics on text of the
/// wrong length, and one bad record must not stop the engine from starting.
fn recorded_hash(text: &str) -> Option<Hash> {
    const HEX_LEN: usize = 64;
    (text.len() == HEX_LEN).then(|| text.parse().ok()).flatten()
}

/// Fail fast when the store's database cannot be opened, above all when another
/// process (another copy of Dropwire) already holds it.
///
/// `FsStore::load` does not report that as an error: when opening the database
/// fails, iroh-blobs drops its private runtime from inside one of that
/// runtime's own worker threads, which never completes, so the load hangs for
/// good. Checking the file and its lock first turns the common causes into an
/// ordinary error the caller can show.
// File locking is std since Rust 1.89; iroh 1.0 already requires 1.91.
#[allow(clippy::incompatible_msrv)]
fn ensure_db_usable(db: &Path) -> Result<()> {
    let file = match std::fs::OpenOptions::new().read(true).write(true).open(db) {
        Ok(file) => file,
        // First run: the store creates it.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => {
            return Err(anyhow::Error::new(e)
                .context("open blob store database")
                .into())
        }
    };
    match file.try_lock() {
        // Dropping the file releases the lock again straight away.
        Ok(()) => Ok(()),
        Err(std::fs::TryLockError::WouldBlock) => Err(anyhow::anyhow!(
            "blob store is already open in another process (is Dropwire already running?)"
        )
        .into()),
        // Locking unsupported here: leave the decision to the store itself.
        Err(std::fs::TryLockError::Error(_)) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::Catalog;

    fn record(status: Status, hash: Hash, created: u64, updated: u64) -> TransferRecord {
        let mut rec = Catalog::new_record(
            TransferId::new(),
            Direction::Receive,
            "x".into(),
            "ticket".into(),
            hash.to_string(),
            Some("/tmp".into()),
            None,
            1,
            10,
        );
        rec.status = status;
        rec.created_at = created;
        rec.updated_at = updated;
        rec
    }

    async fn tag_names(store: &Store) -> Vec<String> {
        let mut out = Vec::new();
        let mut tags = store.tags().list().await.unwrap();
        while let Some(tag) = tags.next().await {
            out.push(String::from_utf8_lossy(tag.unwrap().name.as_ref()).to_string());
        }
        out.sort();
        out
    }

    #[tokio::test]
    async fn startup_keeps_only_resumable_receives() {
        let store = iroh_blobs::store::mem::MemStore::new();
        let (h1, h2, h3, h4) = (
            Hash::new(b"one"),
            Hash::new(b"two"),
            Hash::new(b"three"),
            Hash::new(b"four"),
        );
        let interrupted = record(Status::Interrupted, h1, 10, 20);
        let done = record(Status::Done, h2, 10, 20);
        let failed = record(Status::Error, h3, 10, 20);
        let cancelled = record(Status::Cancelled, h4, 10, 20);
        // A failed receive of content that a later receive then finished.
        let superseded = record(Status::Error, h2, 5, 6);
        let mut send = record(Status::Interrupted, h4, 10, 20);
        send.direction = Direction::Send;
        let records = [
            interrupted.clone(),
            done.clone(),
            failed.clone(),
            cancelled.clone(),
            superseded.clone(),
            send.clone(),
        ];

        // Leftovers: tags for records that should not keep data, one for a
        // record that no longer exists, and an unrelated tag.
        for rec in [&done, &cancelled, &superseded] {
            hold_receive(&store, rec.id, h2).await.unwrap();
        }
        hold_receive(&store, TransferId::new(), h1).await.unwrap();
        store
            .tags()
            .set("other", HashAndFormat::raw(h1))
            .await
            .unwrap();

        reconcile_receive_tags(&store, records.iter()).await;

        let mut want = vec![
            receive_tag(interrupted.id),
            receive_tag(failed.id),
            "other".to_string(),
        ];
        want.sort();
        assert_eq!(tag_names(&store).await, want);
    }

    #[test]
    fn space_the_database_no_longer_uses_is_given_back() {
        use redb::ReadableTable;
        type Files<'a> = redb::Table<'a, u64, &'static [u8]>;
        const TABLE: redb::TableDefinition<u64, &[u8]> = redb::TableDefinition::new("test");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("blobs.db");
        let size = || std::fs::metadata(&path).unwrap().len();
        let change = |edit: &dyn Fn(&mut Files)| {
            let db = redb::Database::create(&path).unwrap();
            let txn = db.begin_write().unwrap();
            edit(&mut txn.open_table(TABLE).unwrap());
            txn.commit().unwrap();
        };
        let small_file = [7u8; 16 * 1024];
        change(&|table| {
            for n in 0..1000 {
                table.insert(n, small_file.as_slice()).unwrap();
            }
        });
        let full = size();
        assert!(full > SHRINK_ABOVE);
        shrink(&path).unwrap();
        assert_eq!(size(), full, "it is all in use");

        change(&|table| table.retain(|n, _| n < 5).unwrap());
        shrink(&path).unwrap();
        assert!(size() < SHRINK_ABOVE / 4, "{} bytes are left", size());
        change(&|table| {
            assert_eq!(table.get(4).unwrap().unwrap().value(), small_file);
        });
    }

    #[tokio::test]
    async fn a_store_that_stopped_is_noticed() {
        let dir = tempfile::tempdir().unwrap();
        let store = open(&dir.path().join("blobs")).await.unwrap();
        assert!(!has_stopped(&store).await);
        assert!(!disk_is_full(dir.path()));
        // What a failed write to its database does to it.
        store.shutdown().await.unwrap();
        assert!(has_stopped(&store).await);
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(left.len(), 1, "the check for space leaves nothing behind");
    }

    #[tokio::test]
    async fn a_record_with_a_bad_hash_is_skipped() {
        let store = iroh_blobs::store::mem::MemStore::new();
        let good = record(Status::Interrupted, Hash::new(b"one"), 10, 20);
        let mut bad = Vec::new();
        for hash in ["", "h", "zz", &"z".repeat(64), &"é".repeat(32)] {
            let mut rec = record(Status::Interrupted, Hash::new(b"two"), 10, 20);
            rec.hash = hash.to_string();
            bad.push(rec);
        }
        bad.push(good.clone());

        reconcile_receive_tags(&store, bad.iter()).await;
        assert_eq!(tag_names(&store).await, vec![receive_tag(good.id)]);
    }

    #[tokio::test]
    async fn a_different_selection_survives_completion_and_restart() {
        let store = iroh_blobs::store::mem::MemStore::new();
        let hash = Hash::new(b"folder");
        let mut old = record(Status::Interrupted, hash, 1, 2);
        old.selected = Some(vec![0, 1]);
        let mut done = record(Status::Done, hash, 3, 4);
        done.selected = Some(vec![2]);
        let records = [old, done];
        let completed = records[1].id;
        assert_eq!(
            releasable(records.iter(), completed, &hash.to_string(), false),
            vec![completed]
        );
        reconcile_receive_tags(&store, records.iter()).await;
        assert_eq!(tag_names(&store).await, vec![receive_tag(records[0].id)]);
    }

    #[tokio::test]
    async fn a_finished_receive_releases_older_attempts_but_not_running_ones() {
        let store = iroh_blobs::store::mem::MemStore::new();
        let h = Hash::new(b"content");
        let old = record(Status::Interrupted, h, 1, 2);
        let running = record(Status::Active, h, 3, 3);
        let other = record(Status::Error, Hash::new(b"else"), 1, 2);
        for rec in [&old, &running, &other] {
            hold_receive(&store, rec.id, h).await.unwrap();
        }
        let records = [old.clone(), running.clone(), other.clone()];

        for id in releasable(records.iter(), TransferId::new(), &h.to_string(), true) {
            release_receive(&store, id).await;
        }

        let mut want = vec![receive_tag(running.id), receive_tag(other.id)];
        want.sort();
        assert_eq!(tag_names(&store).await, want);
    }
}
