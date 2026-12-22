//! Receiving: parse a ticket, resume/download, export to disk.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context};
use iroh_blobs::api::blobs::BlobStatus;
use iroh_blobs::api::remote::GetProgressItem;
use iroh_blobs::format::collection::Collection;
use iroh_blobs::get::request::get_hash_seq_and_sizes;
use iroh_blobs::protocol::{ChunkRanges, GetRequest};
use iroh_blobs::ticket::BlobTicket;
use iroh_blobs::HashAndFormat;
use n0_future::StreamExt;
use tokio::sync::{mpsc, Notify};
use tokio_stream::wrappers::ReceiverStream;
use tokio_util::sync::CancellationToken;

use crate::catalog::{Catalog, Status};
use crate::error::{CoreError, Result};
use crate::export;
use crate::fail;
use crate::progress::{
    Direction, ErrorCode, FilePreview, Progress, ProgressStream, Route, TransferId,
    TransferPreview, TransferStats,
};
use crate::store::{self, BLOBS_ALPN};
use crate::Core;

/// How long to wait to connect to the sender before declaring it unreachable
/// (offline or expired link), instead of hanging indefinitely. Local-only mode
/// has no relay/DHT, so a reachable peer connects near-instantly — fail fast there.
fn connect_timeout(infra: &crate::Infra) -> Duration {
    match infra {
        crate::Infra::LocalOnly => Duration::from_secs(3),
        _ => Duration::from_secs(15),
    }
}

/// How long to wait before each try at getting a lost connection back. The last
/// one repeats. The first is short because most drops are a blip; the rest back
/// off so a sender that is gone for a while is not dialed all the time.
const RECONNECT_WAITS: [u64; 6] = [1, 2, 4, 8, 15, 30];

fn reconnect_wait(attempt: u32) -> Duration {
    let last = RECONNECT_WAITS.len() - 1;
    let i = usize::try_from(attempt.saturating_sub(1)).unwrap_or(last);
    Duration::from_secs(RECONNECT_WAITS[i.min(last)])
}

/// What the app can ask of a running receive besides cancelling it.
#[derive(Debug, Default)]
pub(crate) struct Control {
    /// The stop that is on its way is a pause: keep what arrived.
    paused: AtomicBool,
    /// Try to reconnect now rather than when the wait is over.
    hurry: Notify,
    /// Bytes arrived since this was last cleared, so the connection worked.
    moved: AtomicBool,
    /// How much of the transfer is here, for history to show if it stops.
    reached: AtomicU64,
    /// The live connection, so a test can cut it.
    #[cfg(feature = "test-utils")]
    conn: std::sync::Mutex<Option<iroh::endpoint::Connection>>,
}

/// Most files one transfer may list. Far above any real folder send, and low
/// enough that a crafted code cannot make preview or receive walk (and probe)
/// millions of entries.
pub(crate) const MAX_FILES: usize = 100_000;

/// Largest names blob we agree to fetch and parse. Real ones hold a short path
/// per file, so even a full 100 000-file transfer stays well under this.
pub(crate) const MAX_META_BYTES: u64 = 16 * 1024 * 1024;

/// How long the sender may send nothing at all while the file list (hash list,
/// sizes, names) is being fetched. A sender that accepts the connection and then
/// never answers would otherwise hold a preview or a receive open forever:
/// keep-alives stop the connection timing out.
///
/// Not a limit on the whole fetch. Reading the sizes moves about a kilobyte per
/// file, so a folder of tens of thousands of files takes minutes on a slow line,
/// and always failed there while this was one.
const METADATA_STALL: Duration = Duration::from_secs(45);

/// Said when the sender connected but stopped answering.
const STALLED: &str =
    "The sender stopped answering. Ask them to check Dropwire is open, then try again.";

/// Byte cap for the collection's hash list: one 32-byte hash per file plus the
/// names blob. Anything larger is refused before a single size is probed.
const MAX_HASH_SEQ_BYTES: u64 = (MAX_FILES as u64 + 1) * 32;

/// What the receiver is told when a transfer is over the limits above.
const TOO_LARGE: &str = "This transfer is too large to open: it lists more than 100000 files, \
     or its list of names is bigger than 16 MB.";

/// Said when a code is opened on the device that made it.
const OWN_CODE: &str =
    "This code was made on this device. Open it on the device that should get the files.";

/// Refuse a code this very device made. It cannot connect to itself, and the
/// failure that causes reads as if the sender were offline.
fn check_not_ours(core: &Core, ticket: &BlobTicket) -> Result<()> {
    if ticket.addr().id == core.inner.router.endpoint().id() {
        return Err(CoreError::Other(anyhow!(OWN_CODE)));
    }
    Ok(())
}

/// Run `fetch`, giving up once `received` (anything that grows as data comes in)
/// has not changed for `limit`.
async fn unless_stalled<T>(
    limit: Duration,
    received: impl Fn() -> u64,
    fetch: impl std::future::Future<Output = T>,
) -> Result<T> {
    tokio::pin!(fetch);
    let mut seen = received();
    let mut changed = tokio::time::Instant::now();
    loop {
        tokio::select! {
            done = &mut fetch => return Ok(done),
            _ = tokio::time::sleep(limit / 8) => {}
        }
        let now = received();
        if now != seen {
            (seen, changed) = (now, tokio::time::Instant::now());
        } else if changed.elapsed() >= limit {
            return Err(CoreError::Unreachable(STALLED.into()));
        }
    }
}

/// How much the other side has sent on `conn`, not counting what only keeps the
/// connection open.
fn received_on(conn: &iroh::endpoint::Connection) -> impl Fn() -> u64 {
    let conn = conn.clone();
    move || conn.stats().frame_rx.stream
}

/// Fetch the collection's hash list and every child's verified size, refusing
/// transfers over the file-count limit before any size is probed.
async fn fetch_sizes(
    conn: &iroh::endpoint::Connection,
    hash: &iroh_blobs::Hash,
) -> Result<(iroh_blobs::hashseq::HashSeq, Vec<u64>)> {
    let fetched = unless_stalled(
        METADATA_STALL,
        received_on(conn),
        get_hash_seq_and_sizes(conn, hash, MAX_HASH_SEQ_BYTES, None),
    )
    .await?;
    match fetched {
        Ok((hash_seq, sizes)) => {
            check_manifest(&sizes, MAX_FILES, MAX_META_BYTES)?;
            Ok((hash_seq, sizes.to_vec()))
        }
        // Raised for a hash list over `MAX_HASH_SEQ_BYTES` (or one that is not a
        // whole number of hashes): either way, not something we will open.
        Err(iroh_blobs::get::GetError::BadRequest { .. }) => {
            Err(CoreError::Other(anyhow!(TOO_LARGE)))
        }
        Err(e) if refused(&e) => Err(CoreError::AlreadyClaimed),
        // The sender went away, or no longer shares this code.
        Err(e) => Err(CoreError::Unreachable(format!("fetch sizes: {e:#}"))),
    }
}

/// Make sure a receive can save into `dest` before anything is downloaded: it
/// must be a full path to a folder that exists (or can be created) and can be
/// written to.
fn check_destination(dest: &Path, id: TransferId) -> Result<PathBuf> {
    let refuse = |reason: String| CoreError::Destination {
        path: dest.display().to_string(),
        reason,
    };
    let why = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::NotFound => refuse("the drive or folder is not available".into()),
        _ => refuse(fail::io_reason(&e).1),
    };
    if !dest.is_absolute() {
        return Err(refuse("it is not a full folder path".into()));
    }
    if dest.exists() && !dest.is_dir() {
        return Err(refuse("it is a file, not a folder".into()));
    }
    std::fs::create_dir_all(dest).map_err(why)?;
    let probe = dest.join(format!(".dropwire-write-test-{id}"));
    std::fs::File::create_new(&probe).map_err(why)?;
    let _ = std::fs::remove_file(&probe);
    Ok(dest.to_path_buf())
}

/// Whether the sender turned this device away: a code is served to the first
/// device that uses it, and to nobody once the sender stops sharing it.
fn refused(e: &iroh_blobs::get::GetError) -> bool {
    e.iroh_error_code() == Some(iroh_blobs::protocol::ERR_PERMISSION)
}

/// Bounds on the sender-controlled manifest: `sizes[0]` is the names blob and
/// `sizes[1..]` are the files. Runs before the names blob is fetched.
fn check_manifest(sizes: &[u64], max_files: usize, max_meta: u64) -> Result<()> {
    let Some(&meta) = sizes.first() else {
        return Err(CoreError::Other(anyhow!(
            "This transfer's file list is empty or damaged."
        )));
    };
    if meta > max_meta || sizes.len() - 1 > max_files {
        return Err(CoreError::Other(anyhow!(TOO_LARGE)));
    }
    // Sizes are proven only by each file's last chunk, so a sender can claim
    // any u64 with nothing behind it. Totals of claims that overflow would wrap
    // (two 2^63-byte files read as 0 B); refuse them instead. Every later total
    // is a sum over a subset of these, so it cannot overflow either.
    if sizes[1..]
        .iter()
        .try_fold(0u64, |acc, &s| acc.checked_add(s))
        .is_none()
    {
        return Err(CoreError::Other(anyhow!(
            "This transfer's file list is empty or damaged."
        )));
    }
    Ok(())
}

impl Core {
    /// Download the content referenced by `ticket` into `dest`, resuming from any
    /// partial data already in the local store.
    pub async fn receive(
        &self,
        ticket: String,
        dest: PathBuf,
    ) -> Result<(TransferId, ProgressStream)> {
        self.spawn_receive(None, ticket, dest, None).await
    }

    /// Resume a receive from history that was interrupted or failed: the same
    /// code, folder and chosen files, under the same id, so history keeps one
    /// entry for it. Only what is not stored yet is downloaded.
    pub async fn resume(&self, id: TransferId) -> Result<(TransferId, ProgressStream)> {
        let rec = self.inner.catalog.lock().await.get(id).ok_or_else(|| {
            CoreError::Other(anyhow!("This transfer is no longer in the history."))
        })?;
        let resumable = rec.direction == Direction::Receive
            && matches!(rec.status, Status::Interrupted | Status::Error);
        let Some(dest) = rec.dest.filter(|_| resumable) else {
            return Err(CoreError::Other(anyhow!(
                "Only a receive that was interrupted or failed can be resumed."
            )));
        };
        self.spawn_receive(Some(id), rec.ticket, PathBuf::from(dest), rec.selected)
            .await
    }

    /// Like [`Core::receive`], but downloads only the files at the given indices
    /// (0-based into the transfer's file list, as reported by [`Core::inspect`]).
    /// Unselected files are neither fetched over the network nor written to disk.
    pub async fn receive_selected(
        &self,
        ticket: String,
        dest: PathBuf,
        selected: Vec<usize>,
    ) -> Result<(TransferId, ProgressStream)> {
        self.spawn_receive(None, ticket, dest, Some(selected)).await
    }

    /// Pause a running receive: it stops, what arrived is kept, and
    /// [`Core::resume`] carries on from there. No-op if it is not running.
    pub async fn pause(&self, id: TransferId) {
        let Some(control) = self.inner.receives.lock().await.get(&id).cloned() else {
            return;
        };
        control.paused.store(true, Ordering::SeqCst);
        self.cancel(id).await;
    }

    /// Try again at once on every receive waiting to reconnect (the network came
    /// back, or the user asked), instead of when its wait is over.
    pub async fn reconnect_now(&self) {
        for control in self.inner.receives.lock().await.values() {
            control.hurry.notify_waiters();
        }
    }

    /// Cut the connection of every running receive, as a network drop would.
    #[cfg(feature = "test-utils")]
    pub async fn drop_connections_for_tests(&self) {
        for control in self.inner.receives.lock().await.values() {
            if let Some(conn) = control.conn.lock().unwrap().take() {
                conn.close(0u32.into(), b"cut by a test");
            }
        }
    }

    /// Start a receive: a new one, or (`resume`) one from history under its id.
    async fn spawn_receive(
        &self,
        resume: Option<TransferId>,
        ticket: String,
        dest: PathBuf,
        selected: Option<Vec<usize>>,
    ) -> Result<(TransferId, ProgressStream)> {
        // Parse up front so the caller gets a clean error synchronously.
        let parsed: BlobTicket = ticket
            .parse()
            .map_err(|_| CoreError::InvalidTicket(ticket.clone()))?;

        let id = resume.unwrap_or_default(); // a fresh id for a new receive
                                             // A folder that cannot be saved to is refused now, not after the
                                             // whole transfer has downloaded.
        let dest = tokio::task::spawn_blocking(move || check_destination(&dest, id))
            .await
            .map_err(|e| CoreError::Other(anyhow!("check the folder: {e}")))??;
        let (tx, rx) = mpsc::channel(64);
        // Fires on Cancel, and when the engine shuts down.
        let token = self.inner.closing.child_token();
        let control = Arc::new(Control::default());
        {
            let mut active = self.inner.active.lock().await;
            if active.contains_key(&id) {
                return Err(CoreError::Other(anyhow!(
                    "This transfer is already running."
                )));
            }
            active.insert(id, token.clone());
            self.inner.receives.lock().await.insert(id, control.clone());
        }

        let core = self.clone();
        tokio::spawn(async move {
            let run = Run {
                core: core.clone(),
                id,
                ticket: parsed,
                ticket_str: ticket,
                dest,
                selected,
                tx: tx.clone(),
                token,
                control,
                started: Instant::now(),
                already: OnceLock::new(),
            };
            let ended = match receive_until_settled(&run).await {
                Ok(ended) => ended,
                Err(e) => {
                    tracing::warn!("receive {id} failed: {e:#}");
                    let (code, message) = core.describe(e).await;
                    // A dropped connection has already marked the record
                    // Interrupted (resumable); anything else still running failed.
                    core.inner.catalog.lock().await.fail_if_active(id);
                    Progress::Error { id, code, message }
                }
            };
            // Before the news is out: whoever hears it may resume right away,
            // and must not be told that this is still running.
            core.inner.receives.lock().await.remove(&id);
            core.inner.active.lock().await.remove(&id);
            let _ = tx.send(ended).await;
        });

        Ok((id, ReceiverStream::new(rx)))
    }

    /// Connect to the sender and fetch ONLY the transfer's metadata — the file
    /// names, per-file sizes, count, total, and connection route — *without*
    /// downloading any file content. This is the "preview before you accept"
    /// step: the receiver sees exactly what's being sent and decides before a
    /// single payload byte lands.
    ///
    /// Cheap and content-free: it fetches the collection's HashSeq (with each
    /// child's verified size) and the small metadata blob holding the names. The
    /// names and sizes are committed by the ticket's BLAKE3 hash, so they cannot
    /// be faked. Requires the sender to be online (it is a live connection).
    pub async fn inspect(&self, ticket: String) -> Result<TransferPreview> {
        let e = match self.preview(ticket).await {
            Ok(preview) => return Ok(preview),
            Err(e) => e,
        };
        Err(match self.store_failure().await {
            Some(stopped) => anyhow::Error::new(e).context(stopped).into(),
            None => e,
        })
    }

    async fn preview(&self, ticket: String) -> Result<TransferPreview> {
        let parsed: BlobTicket = ticket
            .parse()
            .map_err(|_| CoreError::InvalidTicket(ticket.clone()))?;
        check_not_ours(self, &parsed)?;
        let endpoint = self.inner.router.endpoint();
        let hash = parsed.hash();

        let conn = match tokio::time::timeout(
            connect_timeout(&self.inner.config.infra),
            endpoint.connect(parsed.addr().clone(), BLOBS_ALPN),
        )
        .await
        {
            Ok(Ok(c)) => c,
            Ok(Err(e)) => return Err(CoreError::Unreachable(format!("{e:#}"))),
            Err(_) => return Err(CoreError::Unreachable("connect timed out".into())),
        };

        let store = &self.inner.store;

        // Per-file verified sizes (last chunk only) — no bodies. The collection's
        // HashSeq is [metadata, file0, file1, …], so sizes[0] is the metadata blob
        // and sizes[1..] are the file sizes. Oversized manifests stop here, before
        // the names blob is fetched.
        let (_, sizes) = fetch_sizes(&conn, &hash).await?;
        let route = detect_route(&conn);

        // Keep what this fetches until the names are read. Nothing holds it after
        // that, so an abandoned preview leaves nothing behind once the store's
        // collector runs.
        let _hold = store
            .tags()
            .temp_tag(HashAndFormat::hash_seq(hash))
            .await
            .context("hold preview data")?;

        // Fetch ONLY the collection structure into the store — the HashSeq root and
        // the names/metadata blob (offset 0 + child 0), never any file content — then
        // read the names locally. (A standalone get of the metadata blob by hash is
        // not served, since it is reachable only through the HashSeq.)
        let request = GetRequest::builder()
            .root(ChunkRanges::all())
            .child(0, ChunkRanges::all())
            .build(hash);
        let received = received_on(&conn);
        let mut stream = store.remote().execute_get(conn, request).stream();
        let fetch_names = async {
            while let Some(item) = stream.next().await {
                match item {
                    GetProgressItem::Done(_) => break,
                    GetProgressItem::Error(e) if refused(&e) => {
                        return Err(CoreError::AlreadyClaimed)
                    }
                    GetProgressItem::Error(e) => {
                        return Err(CoreError::Unreachable(format!("fetch metadata: {e:#}")))
                    }
                    GetProgressItem::Progress(_) => {}
                }
            }
            Ok(())
        };
        unless_stalled(METADATA_STALL, received, fetch_names).await??;

        let collection = Collection::load(hash, store.as_ref())
            .await
            .context("The list of files in this transfer could not be read.")?;
        let files: Vec<FilePreview> = collection
            .iter()
            .enumerate()
            .map(|(i, (name, _hash))| FilePreview {
                // The name it will be saved under, not the raw one: the same
                // cleaning the export applies (no control, invisible or
                // direction-override characters, no names Windows refuses),
                // so what is approved here is what lands on disk.
                name: export::sanitize_segments(name).join("/"),
                size: sizes.get(i + 1).copied().unwrap_or(0),
            })
            .collect();
        let total_bytes = files.iter().map(|f| f.size).sum();

        Ok(TransferPreview {
            file_count: files.len(),
            total_bytes,
            files,
            route,
        })
    }
}

/// Everything one receive needs, across however many connections it takes.
struct Run {
    core: Core,
    id: TransferId,
    ticket: BlobTicket,
    ticket_str: String,
    dest: PathBuf,
    selected: Option<Vec<usize>>,
    tx: mpsc::Sender<Progress>,
    token: CancellationToken,
    control: Arc<Control>,
    /// The summary's duration covers the whole receive: connecting,
    /// downloading, any reconnecting, and saving.
    started: Instant,
    /// The bytes that were here before the first connection of this run.
    already: OnceLock<u64>,
}

/// Run a receive to its end, getting a lost connection back as often as needed.
///
/// Only a connection that worked and then dropped is retried. A code that never
/// connected is reported at once: the sender is offline or the code has expired,
/// and trying for half an hour would only hide that. While it retries, the
/// record stays Active, so clearing history leaves it alone and a crash turns it
/// into an Interrupted one, as for any running receive.
///
/// Returns the event the receive ends with, for the caller to report.
async fn receive_until_settled(run: &Run) -> anyhow::Result<Progress> {
    let window = run.core.inner.config.reconnect_for;
    let mut attempt: u32 = 0;
    let mut last_moved = Instant::now();
    loop {
        run.control.moved.store(false, Ordering::Relaxed);
        let e = match run_receive(run).await {
            Ok(ended) => return Ok(ended),
            Err(e) => e,
        };
        if run.control.moved.load(Ordering::Relaxed) {
            attempt = 0;
            last_moved = Instant::now();
        }
        let code = fail::describe(&e).0;
        if attempt > 0 && code == ErrorCode::AlreadyClaimed {
            // It served this device a moment ago, so nobody else took the code:
            // the sender stopped sharing it, or restarted.
            interrupted(run).await;
            return Err(e.context(fail::Stopped::new(ErrorCode::Interrupted, SHARING_STOPPED)));
        }
        let dropped = match code {
            ErrorCode::Interrupted => true,
            // Not reachable again yet.
            ErrorCode::Unreachable => attempt > 0,
            _ => false,
        };
        if !dropped {
            return Err(e);
        }
        if last_moved.elapsed() >= window {
            // Out of time. However the last try failed, this one is a receive
            // that can be resumed, not a code that never worked.
            run.core.inner.catalog.lock().await.set_status(
                run.id,
                Status::Interrupted,
                Some(run.control.reached.load(Ordering::Relaxed)),
            );
            return Err(e.context(fail::Stopped::new(ErrorCode::Interrupted, CONNECTION_LOST)));
        }
        attempt += 1;
        tracing::info!(
            "receive {} lost its connection, try {attempt}: {e:#}",
            run.id
        );
        run.core
            .inner
            .catalog
            .lock()
            .await
            .set_status(run.id, Status::Active, None);
        let wait = reconnect_wait(attempt);
        let say = |wait: Duration| {
            run.tx.send(Progress::Reconnecting {
                id: run.id,
                attempt,
                wait_ms: u64::try_from(wait.as_millis()).unwrap_or(u64::MAX),
            })
        };
        // Listening before the app is told, so a "now" sent in answer counts.
        let hurry = run.control.hurry.notified();
        tokio::pin!(hurry);
        hurry.as_mut().enable();
        let _ = say(wait).await;
        tokio::select! {
            _ = run.token.cancelled() => return Ok(finish_stopped(run).await),
            _ = hurry => {}
            _ = tokio::time::sleep(wait) => {}
        }
        let _ = say(Duration::ZERO).await;
    }
}

/// Leave the receive in history as one that can be resumed.
async fn interrupted(run: &Run) {
    let reached = run.control.reached.load(Ordering::Relaxed);
    run.core
        .inner
        .catalog
        .lock()
        .await
        .set_status(run.id, Status::Interrupted, Some(reached));
}

/// One connection's worth of a receive: connect, fetch what is missing, save.
async fn run_receive(run: &Run) -> anyhow::Result<Progress> {
    let Run {
        core,
        id,
        ticket,
        dest,
        tx,
        token,
        ..
    } = run;
    let id = *id;
    let store = &core.inner.store;
    let endpoint = core.inner.router.endpoint();
    let hf = ticket.hash_and_format();
    let hash = ticket.hash();
    check_not_ours(core, ticket)?;

    // Connect to the provider (bounded, so an offline sender fails cleanly).
    let connecting = tokio::time::timeout(
        connect_timeout(&core.inner.config.infra),
        endpoint.connect(ticket.addr().clone(), BLOBS_ALPN),
    );
    let conn = tokio::select! {
        biased;
        _ = token.cancelled() => return Ok(finish_stopped(run).await),
        r = connecting => match r {
            Ok(Ok(c)) => c,
            Ok(Err(e)) => return Err(CoreError::Unreachable(format!("{e:#}")).into()),
            Err(_) => return Err(CoreError::Unreachable("connect timed out".into()).into()),
        },
    };
    #[cfg(feature = "test-utils")]
    {
        *run.control.conn.lock().unwrap() = Some(conn.clone());
    }
    // Track the connection path; relay→direct can upgrade after hole-punch, so we
    // watch it live and the badge reflects the *current* path during the transfer.
    let route_state = Arc::new(std::sync::atomic::AtomicU8::new(route_u8(detect_route(
        &conn,
    ))));
    let _route_watch = {
        let rc = conn.clone();
        let rs = route_state.clone();
        n0_future::task::AbortOnDropHandle::new(tokio::spawn(async move {
            let mut paths = rc.paths_stream();
            while let Some(snapshot) = paths.next().await {
                rs.store(
                    route_u8(route_from_paths(&snapshot)),
                    std::sync::atomic::Ordering::Relaxed,
                );
            }
        }))
    };

    // Total size for the progress bar (provider advertises sizes up front).
    // Oversized manifests are refused here, before anything is fetched.
    let (hash_seq, sizes) = tokio::select! {
        biased;
        _ = token.cancelled() => return Ok(finish_stopped(run).await),
        r = fetch_sizes(&conn, &hash) => r?,
    };
    // The chosen files as a lookup table (one flag per file), so the export
    // loop checks membership in O(1). Out-of-range and repeated indices drop out.
    let wanted: Option<Vec<bool>> = run.selected.as_ref().map(|idx| {
        let mut flags = vec![false; sizes.len() - 1];
        for &i in idx {
            if let Some(f) = flags.get_mut(i) {
                *f = true;
            }
        }
        flags
    });
    let is_wanted = |i: usize| {
        wanted
            .as_ref()
            .is_none_or(|w| w.get(i).copied().unwrap_or(false))
    };
    // Files this device already holds complete before anything is fetched (it
    // shared this content itself). Their bytes come from the local copy, which
    // may have been edited since, so each is re-hashed before it is saved.
    let held = held_already(store, &hash_seq, wanted.as_deref()).await;
    // Total bytes to fetch: the whole transfer, or just the selected files.
    // `sizes[0]` is the list of names, not a file, so it is left out, the same
    // as in the preview.
    let total: u64 = match &wanted {
        None => sizes.iter().skip(1).sum(),
        Some(_) => (0..sizes.len() - 1)
            .filter(|&i| is_wanted(i))
            .map(|i| sizes[i + 1])
            .sum(),
    };

    let file_count = match &wanted {
        None => sizes.len() - 1,
        Some(flags) => flags.iter().filter(|&&f| f).count(),
    };
    // History names the receive after what it holds. The names are usually
    // stored already (the preview fetched them); if not, "N files" stands in
    // until they arrive.
    let name_from = |collection: &Collection| {
        // Cleaned the same way as the files on disk, so history never shows
        // a name with hidden direction overrides in it.
        let cleaned: Vec<String> = collection
            .iter()
            .enumerate()
            .filter(|(i, _)| is_wanted(*i))
            .map(|(_, (name, _))| export::sanitize_segments(name).join("/"))
            .collect();
        let names: Vec<&str> = cleaned.iter().map(String::as_str).collect();
        display_name(&names)
    };
    let name = match Collection::load(hash, store.as_ref()).await {
        Ok(collection) => Some(name_from(&collection)),
        Err(_) => None,
    };

    // Record (active). The choice of files is kept so a resume from history
    // asks for exactly these again.
    {
        let mut rec = Catalog::new_record(
            id,
            Direction::Receive,
            name.clone().unwrap_or_else(|| files_label(file_count)),
            run.ticket_str.clone(),
            hash.to_string(),
            Some(dest.to_string_lossy().to_string()),
            None,
            file_count,
            total,
        );
        rec.selected = wanted.as_ref().map(|flags| {
            flags
                .iter()
                .enumerate()
                .filter(|(_, &on)| on)
                .map(|(i, _)| i)
                .collect()
        });
        core.inner.catalog.lock().await.begin(rec);
    }

    // Hold everything this receive fetches, and whatever an earlier attempt left,
    // until it is saved (or the receive is cancelled or cleared from history).
    store::hold_receive(store, id, hash).await?;
    // An earlier unfinished receive of the same files into the same folder
    // (the code entered again, or Try again) is carried on by this one: drop
    // its history entry, so there is no second Resume, and its hold, now that
    // this receive holds the same data.
    let retired = core.inner.catalog.lock().await.retire_superseded(id);
    for old in retired {
        store::release_receive(store, old).await;
    }

    // What this receive needs: everything, or the collection's structure (its
    // hash list and names) plus the chosen files.
    let needed = match &wanted {
        None => GetRequest::from(hf),
        Some(_) => {
            let mut b = GetRequest::builder()
                .root(ChunkRanges::all())
                .child(0, ChunkRanges::all());
            for i in (0..sizes.len() - 1).filter(|&i| is_wanted(i)) {
                b = b.child((i as u64) + 1, ChunkRanges::all());
            }
            b.build(hash)
        }
    };
    // Resume: ask only for the parts not stored yet, for a selection as much as
    // for a whole transfer. When everything needed is here, nothing is fetched.
    let local = store
        .remote()
        .local_for_request(needed)
        .await
        .context("inspect local store")?;
    // Progress counts the chosen files' bytes, out of `total`. The download
    // reports how many bytes this request has read so far, starting with the
    // parts of the hash list and names it still needs, so: what is already
    // stored counts as done, and those structure bytes do not count at all.
    let structure = 32 * sizes.len() as u64 + sizes[0];
    let already = local.local_bytes();
    let shown = |read: u64| {
        already
            .saturating_add(read)
            .saturating_sub(structure)
            .min(total)
    };
    let route_now = || u8_route(route_state.load(std::sync::atomic::Ordering::Relaxed));
    let _ = run
        .already
        .set(if local.is_complete() { total } else { shown(0) });
    if !local.is_complete() {
        let get = store.remote().execute_get(conn, local.missing());
        let mut stream = get.stream();
        // Throttle UI progress to ~12/s: blob progress can fire per-chunk.
        let mut last_emit = Instant::now() - Duration::from_millis(200);
        let mut reached = shown(0);
        run.control.reached.store(reached, Ordering::Relaxed);
        // Connected, and this much is already here (all of it from an earlier
        // try, if there was one).
        let _ = tx
            .send(Progress::Transferring {
                id,
                offset: reached,
                total,
                route: route_now(),
            })
            .await;
        loop {
            tokio::select! {
                _ = token.cancelled() => return Ok(finish_stopped(run).await),
                item = stream.next() => match item {
                    Some(GetProgressItem::Progress(read)) => {
                        reached = shown(read);
                        run.control.reached.store(reached, Ordering::Relaxed);
                        run.control.moved.store(true, Ordering::Relaxed);
                        if last_emit.elapsed() >= Duration::from_millis(80) {
                            last_emit = Instant::now();
                            let _ = tx.send(Progress::Transferring { id, offset: reached, total, route: route_now() }).await;
                        }
                    }
                    Some(GetProgressItem::Done(_stats)) => break,
                    Some(GetProgressItem::Error(e)) => {
                        return Err(download_failed(core, id, Some(e), reached).await)
                    }
                    // The download ended without finishing.
                    None => return Err(download_failed(core, id, None, reached).await),
                }
            }
        }
    }
    // Everything is here. Say so before saving, which the throttle above
    // could otherwise hide.
    let _ = tx
        .send(Progress::Transferring {
            id,
            offset: total,
            total,
            route: route_now(),
        })
        .await;

    // Export the collection tree to `dest`.
    let collection = Collection::load(hash, store.as_ref())
        .await
        .context("the list of files in this transfer could not be read")?;
    if name.is_none() {
        let name = name_from(&collection);
        core.inner.catalog.lock().await.set_name(id, name);
    }
    // Where each file goes. Nothing already on disk is replaced: taken names
    // get a " (n)" suffix, decided once per top-level name so a folder lands
    // together, and content already saved by an earlier receive of this same
    // transfer is left as it is. This touches the disk (and may hash existing
    // files), so it runs off the async threads.
    let dest = std::path::absolute(dest).unwrap_or_else(|_| dest.clone());
    std::fs::create_dir_all(&dest)
        .with_context(|| format!("could not create the folder {}", dest.display()))?;
    let wanted_files: Vec<export::Wanted> = collection
        .iter()
        .enumerate()
        .filter(|(i, _)| is_wanted(*i))
        .map(|(i, (name, child_hash))| export::Wanted {
            index: i,
            name: name.clone(),
            hash: *child_hash,
            size: sizes.get(i + 1).copied().unwrap_or(0),
        })
        .collect();
    let attempted = wanted_files.len();
    // What a save cut short left behind (see `Core::start`) is cleared first,
    // or its empty file would count as a name that is taken.
    tokio::select! {
        biased;
        _ = token.cancelled() => return Ok(finish_stopped(run).await),
        _ = core.inner.leftovers.lock() => {}
    }
    let transfer = id.to_string();
    let (mut note, plan) = {
        let dest = dest.clone();
        let transfer = transfer.clone();
        let notes = core.inner.config.data_dir.join(export::NOTES_DIR);
        tokio::task::spawn_blocking(move || {
            let note = export::SaveNote::start(&notes, &transfer);
            (note, export::plan(&dest, wanted_files))
        })
        .await
        .context("plan file names")?
    };

    // One file that cannot be written (a permission problem, a full disk, a path
    // too long for this system) must not cost the receiver every file after it:
    // save what can be saved, then report exactly what could not.
    let mut failed = plan.failed;
    let mut renamed = plan.renamed;
    // The names at the top of the folder that everything was saved under.
    let mut roots: HashSet<String> = plan.files.iter().map(|f| f.segs[0].clone()).collect();
    let mut stopped = false;
    for file in plan.files.iter().filter(|f| !f.present) {
        if token.is_cancelled() {
            stopped = true;
            break;
        }
        let verify = held.contains(&file.hash);
        match export::save(store, &dest, file, &transfer, &mut note, token, verify).await {
            Ok(export::Saved::Written { renamed: late }) => {
                if let Some(late) = late {
                    if file.segs.len() == 1 {
                        roots.remove(&file.segs[0]);
                        roots.insert(late.saved_as.clone());
                    }
                    if renamed.len() < export::MAX_RENAMED_REPORTED {
                        renamed.push(late);
                    }
                }
            }
            Ok(export::Saved::Cancelled) => {
                stopped = true;
                break;
            }
            Err(why) => failed.push((file.name.clone(), why)),
        }
    }
    note.finish();
    if stopped {
        return Ok(finish_stopped(run).await);
    }
    if !failed.is_empty() {
        let message = export::describe_failures(&failed, attempted);
        return Err(fail::Stopped::new(export::failure_code(&failed), message).into());
    }

    let mut roots = roots.into_iter();
    let saved_as = roots.next().filter(|_| roots.next().is_none());
    let stats = TransferStats {
        bytes: total,
        already: run.already.get().copied().unwrap_or(0),
        saved_as: saved_as.clone(),
        seconds: run.started.elapsed().as_secs_f64(),
        renamed,
    };
    let released = {
        let mut cat = core.inner.catalog.lock().await;
        cat.set_received(id, total, saved_as);
        store::releasable(cat.records(), id, &hash.to_string(), wanted.is_none())
    };
    for finished in released {
        store::release_receive(store, finished).await;
    }
    Ok(Progress::Done { id, stats })
}

/// What history calls a receive: the file's name when there is one file, the
/// folder's name when every file sits in one top-level folder, and "N files"
/// otherwise. Names are cleaned the same way they are when saved.
fn display_name(names: &[&str]) -> String {
    let segs: Vec<Vec<String>> = names
        .iter()
        .map(|name| export::sanitize_segments(name))
        .collect();
    match segs.as_slice() {
        [one] => one.last().cloned().unwrap_or_else(|| files_label(1)),
        [first, rest @ ..] if first.len() > 1 => {
            let top = &first[0];
            if rest.iter().all(|s| s.len() > 1 && &s[0] == top) {
                top.clone()
            } else {
                files_label(segs.len())
            }
        }
        _ => files_label(segs.len()),
    }
}

/// "1 file", "3 files".
fn files_label(count: usize) -> String {
    if count == 1 {
        "1 file".to_string()
    } else {
        format!("{count} files")
    }
}

/// What the receiver is told when the connection drops part way.
const CONNECTION_LOST: &str =
    "The connection to the sender was lost. Try again to pick up where it left off.";

const SHARING_STOPPED: &str = "The sender stopped sharing before this finished. What arrived is \
     kept: once they send the same files again, try again to pick up where it left off.";

/// The error a receive ends with when its download fails (`None`: the
/// download ended without finishing). A lost connection keeps the receive
/// resumable: its record becomes Interrupted, with what had arrived, and the
/// data stays held. Problems a retry cannot fix end it as failed.
async fn download_failed(
    core: &Core,
    id: TransferId,
    e: Option<iroh_blobs::get::GetError>,
    reached: u64,
) -> anyhow::Error {
    use iroh_blobs::get::GetError;

    let interrupted = |cause: Option<GetError>| async move {
        core.inner
            .catalog
            .lock()
            .await
            .set_status(id, Status::Interrupted, Some(reached));
        let stopped = fail::Stopped::new(ErrorCode::Interrupted, CONNECTION_LOST);
        match cause {
            Some(cause) => anyhow::Error::new(cause).context(stopped),
            None => anyhow::Error::new(stopped),
        }
    };
    let Some(e) = e else {
        return interrupted(None).await;
    };
    if refused(&e) {
        return CoreError::AlreadyClaimed.into();
    }
    // Writing what arrived into the app's store failed (a full disk, say).
    if let Some(io) = e.local_write() {
        let (code, reason) = fail::io_reason(io);
        let stopped = fail::Stopped::new(code, format!("could not store what arrived: {reason}"));
        return anyhow::Error::new(e).context(stopped);
    }
    // The connection dropped, timed out, or the sender went away.
    if e.remote_read().is_some() || e.remote_write().is_some() || e.open().is_some() {
        return interrupted(Some(e)).await;
    }
    match e {
        // The sender's data stopped short or did not verify: its copy changed
        // or went away since the code was made.
        GetError::AtBlobHeaderNext { .. } | GetError::Decode { .. } => anyhow::Error::new(e)
            .context(fail::Stopped::new(
                ErrorCode::Other,
                "The sender could not provide all of the data. Ask them to send it again.",
            )),
        // The store could not keep what arrived, and does not say why.
        _ if !store::has_stopped(&core.inner.store).await
            && store::disk_is_full(&core.inner.config.data_dir) =>
        {
            anyhow::Error::new(e).context(fail::Stopped::new(
                ErrorCode::DiskFull,
                "could not store what arrived: the disk is full",
            ))
        }
        _ => anyhow::Error::new(e).context("the download stopped"),
    }
}

/// Said when the app closes with a receive running.
const CLOSED: &str = "Dropwire was closed before this finished.";

/// End a receive that was stopped. A pause keeps what it downloaded, for
/// [`Core::resume`], and so does closing the app. A cancel lets it go: that
/// should free the space, and a new receive of the same code starts over.
async fn finish_stopped(run: &Run) -> Progress {
    let (core, id) = (&run.core, run.id);
    let was = core
        .inner
        .catalog
        .lock()
        .await
        .get(id)
        .map(|rec| rec.status);
    // One that is not in the history could not be resumed from a pause.
    let paused = run.control.paused.load(Ordering::SeqCst) && was.is_some();
    let closing = core.inner.closing.is_cancelled();
    // Not active: this run never reached the sender. One resumed from history
    // stays there as it was, with what it already has. A sender that is offline
    // right now is no reason to lose that.
    if was == Some(Status::Active) {
        if paused || closing {
            interrupted(run).await;
        } else {
            core.inner
                .catalog
                .lock()
                .await
                .set_status(id, Status::Cancelled, None);
            store::release_receive(&core.inner.store, id).await;
        }
    }
    if paused {
        Progress::Paused { id }
    } else if closing {
        Progress::Error {
            id,
            code: ErrorCode::Interrupted,
            message: CLOSED.into(),
        }
    } else {
        Progress::Cancelled { id }
    }
}

/// The files of this transfer (the chosen ones, for a selective download) that
/// the store already holds in full, so the download will not fetch them.
///
/// A file this device once sent is held by reference: the store reads it from
/// where it sits on disk and does not check it again on export. If it was
/// edited since, exporting it would save the edited bytes as if they were the
/// received ones, so [`export::save`] re-hashes these before they are saved.
async fn held_already(
    store: &iroh_blobs::store::fs::FsStore,
    hash_seq: &iroh_blobs::hashseq::HashSeq,
    wanted: Option<&[bool]>,
) -> std::collections::HashSet<iroh_blobs::Hash> {
    let mut held = std::collections::HashSet::new();
    // Child 0 is the names blob; files start at child 1.
    for (i, child) in hash_seq.iter().skip(1).enumerate() {
        if wanted.is_some_and(|w| !w.get(i).copied().unwrap_or(false)) {
            continue;
        }
        if let Ok(BlobStatus::Complete { .. }) = store.blobs().status(child).await {
            held.insert(child);
        }
    }
    held
}

/// Map a connection's selected path to a route for the UI badge.
fn route_from_paths(paths: &iroh::endpoint::PathList<'_>) -> Route {
    if let Some(p) = paths.iter().find(|p| p.is_selected()) {
        return if p.is_relay() {
            Route::Relayed
        } else if p.is_ip() {
            Route::Direct
        } else {
            Route::Unknown
        };
    }
    if paths.iter().any(|p| p.is_ip()) {
        Route::Direct
    } else if paths.iter().any(|p| p.is_relay()) {
        Route::Relayed
    } else {
        Route::Unknown
    }
}

fn detect_route(conn: &iroh::endpoint::Connection) -> Route {
    route_from_paths(&conn.paths())
}

fn route_u8(r: Route) -> u8 {
    match r {
        Route::Direct => 1,
        Route::Relayed => 2,
        Route::Unknown => 0,
    }
}

fn u8_route(v: u8) -> Route {
    match v {
        1 => Route::Direct,
        2 => Route::Relayed,
        _ => Route::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_slow_file_list_is_waited_for_and_a_silent_one_is_not() {
        let limit = Duration::from_secs(45);
        let received = std::cell::Cell::new(0);
        // Twenty minutes, with something new every half minute.
        let slow = async {
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_secs(30)).await;
                received.set(received.get() + 1);
            }
            "sizes"
        };
        let done = unless_stalled(limit, || received.get(), slow).await;
        assert_eq!(done.unwrap(), "sizes");

        // Something at first, then silence.
        let started = tokio::time::Instant::now();
        let silent = async {
            tokio::time::sleep(Duration::from_secs(10)).await;
            received.set(received.get() + 1);
            std::future::pending::<()>().await
        };
        let ended = unless_stalled(limit, || received.get(), silent).await;
        assert!(matches!(ended, Err(CoreError::Unreachable(m)) if m == STALLED));
        let waited = started.elapsed();
        assert!(waited >= limit && waited < limit * 2, "{waited:?}");
    }

    #[test]
    fn manifest_within_limits_is_accepted() {
        assert!(check_manifest(&[100, 1, 2, 3], 3, 100).is_ok());
    }

    #[test]
    fn manifest_with_too_many_files_is_refused() {
        let err = check_manifest(&[10, 1, 2, 3, 4], 3, 100).unwrap_err();
        assert!(err.to_string().contains("too large"), "{err}");
    }

    #[test]
    fn manifest_with_oversized_names_is_refused() {
        let err = check_manifest(&[101, 1], 3, 100).unwrap_err();
        assert!(err.to_string().contains("too large"), "{err}");
    }

    #[test]
    fn empty_manifest_is_refused() {
        assert!(check_manifest(&[], 3, 100).is_err());
    }

    #[test]
    fn a_receive_is_named_after_what_it_holds() {
        assert_eq!(display_name(&["holiday.zip"]), "holiday.zip");
        assert_eq!(display_name(&["pics/a.jpg", "pics/sub/b.jpg"]), "pics");
        assert_eq!(display_name(&["pics/a.jpg"]), "a.jpg");
        assert_eq!(display_name(&["a.txt", "b.txt"]), "2 files");
        assert_eq!(display_name(&["pics/a.jpg", "docs/b.pdf"]), "2 files");
        assert_eq!(display_name(&["pics", "pics/a.jpg"]), "2 files");
        assert_eq!(display_name(&["Why?.pdf"]), "Why_.pdf");
        assert_eq!(display_name(&[]), "0 files");
    }
}
