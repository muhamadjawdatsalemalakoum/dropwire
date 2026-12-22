//! What this device is transferring right now, followed here rather than in the
//! webview: a hidden window's timers are throttled, and the things that depend
//! on this (keeping the computer awake, the taskbar's progress, asking before a
//! quit) matter most while the window is hidden.
//!
//! Every transfer's progress events pass through [`Activity::note`] on their way
//! to the UI. What they add up to is worked out in one place ([`Summary`]) and
//! acted on only when it changes.

use std::collections::HashMap;
use std::sync::{mpsc, Mutex};

use irohcore::{Progress, TransferId};
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    /// Reading files to make a code.
    Preparing,
    /// A code is out and nobody has downloaded with it yet.
    Waiting,
    /// Bytes are moving.
    Moving,
    /// The connection dropped and is being got back.
    Reconnecting,
    /// Delivered at least once; the code still serves the same device.
    Delivered,
}

#[derive(Clone, Copy, Debug)]
struct Live {
    phase: Phase,
    done: u64,
    total: u64,
}

/// What the live transfers add up to.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Summary {
    /// Transfers that lose time or data if the computer sleeps or the app quits.
    pub running: usize,
    /// Codes that nobody has used yet. They stop working when the app quits.
    pub waiting: usize,
    /// How far the running ones are together, in percent, once that is known.
    percent: Option<u8>,
    /// Every running one is reconnecting.
    stalled: bool,
}

fn summarize<'a>(live: impl Iterator<Item = &'a Live>) -> Summary {
    let mut s = Summary::default();
    let (mut done, mut total, mut stalled) = (0u128, 0u128, 0);
    for t in live {
        match t.phase {
            Phase::Waiting => s.waiting += 1,
            Phase::Delivered => {}
            Phase::Preparing | Phase::Moving | Phase::Reconnecting => {
                s.running += 1;
                done += u128::from(t.done.min(t.total));
                total += u128::from(t.total);
                stalled += usize::from(t.phase == Phase::Reconnecting);
            }
        }
    }
    s.stalled = s.running > 0 && stalled == s.running;
    if s.running > 0 && total > 0 {
        s.percent = u8::try_from(done * 100 / total).ok();
    }
    s
}

/// The question to ask before quitting, or `None` when nothing would be lost.
pub fn quit_question(s: Summary) -> Option<&'static str> {
    match (s.running, s.waiting) {
        (0, 0) => None,
        (0, 1) => {
            Some("A code is still waiting for its receiver. It stops working when Dropwire quits.")
        }
        (0, _) => Some(
            "Some codes are still waiting for their receivers. They stop working when Dropwire \
             quits.",
        ),
        (1, _) => Some(
            "A transfer is still running. Quitting stops it. What has already arrived is kept, \
             so it can be resumed later.",
        ),
        _ => Some(
            "Transfers are still running. Quitting stops them. What has already arrived is \
             kept, so they can be resumed later.",
        ),
    }
}

/// Keeps the computer from going to sleep by itself while told to.
///
/// It has its own thread because Windows ties the request to the thread that
/// made it, and because the Linux request blocks on D-Bus. The screen may still
/// turn off, and choosing Sleep or closing the lid still works.
struct Awake(mpsc::Sender<bool>);

impl Awake {
    fn start() -> Self {
        let (tx, rx) = mpsc::channel::<bool>();
        let run = move || {
            let mut held = None;
            for on in rx {
                if on == held.is_some() {
                    continue;
                }
                held = on
                    .then(|| {
                        keepawake::Builder::default()
                            .idle(true)
                            .reason("A file transfer is running")
                            .app_name("Dropwire")
                            .app_reverse_domain("app.dropwire.desktop")
                            .create()
                    })
                    // Not every system can do this (a Linux without logind, say).
                    // The transfer goes on either way, and resumes after a sleep.
                    .and_then(Result::ok);
            }
        };
        if let Err(e) = std::thread::Builder::new()
            .name("dropwire-awake".into())
            .spawn(run)
        {
            eprintln!("[dropwire] cannot keep the computer awake: {e}");
        }
        Self(tx)
    }

    fn set(&self, on: bool) {
        // Fails only when the thread is gone, and then there is nothing to do.
        let _ = self.0.send(on);
    }
}

pub struct Activity {
    live: Mutex<HashMap<TransferId, Live>>,
    shown: Mutex<Summary>,
    awake: Awake,
}

impl Activity {
    pub fn new() -> Self {
        Self {
            live: Mutex::new(HashMap::new()),
            shown: Mutex::new(Summary::default()),
            awake: Awake::start(),
        }
    }

    pub fn summary(&self) -> Summary {
        summarize(lock(&self.live).values())
    }

    /// Take in one event of a transfer and update what depends on it.
    pub fn note(&self, app: &AppHandle, ev: &Progress) {
        {
            let mut live = lock(&self.live);
            let id = ev.id();
            match step(live.get(&id).copied(), ev) {
                Some(t) => live.insert(id, t),
                None => live.remove(&id),
            };
        }
        self.show(app);
    }

    /// The transfer `id` ended, however that happened.
    pub fn ended(&self, app: &AppHandle, id: TransferId) {
        lock(&self.live).remove(&id);
        self.show(app);
    }

    /// Show the summary if it changed. Events of several transfers arrive on
    /// several threads, so `shown` is held from working the summary out until
    /// its effects are queued: an older one must never undo a newer one, or the
    /// computer could sleep in the middle of a transfer.
    fn show(&self, app: &AppHandle) {
        let mut shown = lock(&self.shown);
        let now = self.summary();
        if *shown == now {
            return;
        }
        *shown = now;
        self.awake.set(now.running > 0);
        // Queued on the main thread, in this order. Setting them from here would
        // wait for that thread, which may be waiting for `shown`.
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || display(&handle, now));
    }
}

/// The tray tooltip and the progress on the taskbar or dock icon.
fn display(app: &AppHandle, now: Summary) {
    if let Some(tray) = app.tray_by_id("dropwire") {
        let _ = tray.set_tooltip(Some(tooltip(now)));
    }
    if let Some(w) = app.get_webview_window("main") {
        let status = match now {
            Summary { running: 0, .. } => ProgressBarStatus::None,
            Summary { stalled: true, .. } => ProgressBarStatus::Paused,
            Summary { percent: None, .. } => ProgressBarStatus::Indeterminate,
            _ => ProgressBarStatus::Normal,
        };
        let _ = w.set_progress_bar(ProgressBarState {
            status: Some(status),
            progress: Some(u64::from(now.percent.unwrap_or(0))),
        });
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Where a transfer stands after `ev`, or `None` once it is over.
fn step(was: Option<Live>, ev: &Progress) -> Option<Live> {
    let was = was.unwrap_or(Live {
        phase: Phase::Preparing,
        done: 0,
        total: 0,
    });
    let at = |phase| Some(Live { phase, ..was });
    match ev {
        Progress::Importing { done, total, .. } => Some(Live {
            phase: Phase::Preparing,
            done: *done,
            total: *total,
        }),
        Progress::Ready { .. } => at(Phase::Waiting),
        Progress::PeerJoined { .. } => at(Phase::Moving),
        Progress::Transferring { offset, total, .. } => Some(Live {
            phase: Phase::Moving,
            done: *offset,
            total: *total,
        }),
        Progress::Reconnecting { .. } => at(Phase::Reconnecting),
        Progress::Done { .. } => at(Phase::Delivered),
        Progress::PeerLeft { .. } => at(Phase::Waiting),
        // The receiver looking at the file list, or turning it down, does not
        // change what the send is doing.
        Progress::Previewing { .. } | Progress::Declined { .. } => Some(was),
        Progress::Error { .. } | Progress::Cancelled { .. } | Progress::Paused { .. } => None,
    }
}

fn tooltip(s: Summary) -> String {
    let what = match s.running {
        0 => return "Dropwire".into(),
        1 => "1 transfer".to_string(),
        n => format!("{n} transfers"),
    };
    match s.percent {
        _ if s.stalled => format!("Dropwire: {what}, reconnecting"),
        Some(p) => format!("Dropwire: {what}, {p}%"),
        None => format!("Dropwire: {what}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use irohcore::{Route, TransferStats};

    fn after(evs: &[Progress]) -> Option<Live> {
        evs.iter().fold(None, step)
    }

    fn moving(offset: u64, total: u64) -> Progress {
        Progress::Transferring {
            id: TransferId::new(),
            offset,
            total,
            route: Route::Direct,
        }
    }

    #[test]
    fn a_send_only_counts_as_running_while_it_prepares_or_serves() {
        let id = TransferId::new();
        let ready = Progress::Ready {
            id,
            ticket: String::new(),
            skipped: 0,
            files: 1,
            bytes: 1,
        };
        let preparing = Progress::Importing {
            id,
            done: 1,
            total: 9,
        };
        let done = Progress::Done {
            id,
            stats: TransferStats::default(),
        };
        let sum = |evs: &[Progress]| summarize(after(evs).iter());

        assert_eq!(sum(std::slice::from_ref(&preparing)).running, 1);
        let s = sum(&[preparing.clone(), ready.clone()]);
        assert_eq!((s.running, s.waiting), (0, 1), "a code that waits");
        let s = sum(&[ready.clone(), Progress::PeerJoined { id }, moving(3, 9)]);
        assert_eq!((s.running, s.waiting, s.percent), (1, 0, Some(33)));
        let s = sum(&[ready.clone(), moving(3, 9), Progress::PeerLeft { id }]);
        assert_eq!((s.running, s.waiting), (0, 1), "the receiver may come back");
        let s = sum(&[ready, moving(9, 9), done]);
        assert_eq!((s.running, s.waiting), (0, 0), "delivered: free to quit");
        assert_eq!(quit_question(s), None);
    }

    #[test]
    fn reconnecting_counts_as_running_and_reads_as_stalled() {
        let id = TransferId::new();
        let lost = Progress::Reconnecting {
            id,
            attempt: 1,
            wait_ms: 1000,
        };
        let a = after(&[moving(50, 100), lost]).expect("still live");
        let s = summarize([a].iter());
        assert!(s.stalled && s.running == 1, "{s:?}");
        assert_eq!(s.percent, Some(50), "it keeps its place");
        assert_eq!(tooltip(s), "Dropwire: 1 transfer, reconnecting");
        let b = after(&[moving(0, 100)]).expect("live");
        let s = summarize([a, b].iter());
        assert!(!s.stalled, "one of them is moving");
        assert_eq!(tooltip(s), "Dropwire: 2 transfers, 25%");
        assert!(after(&[moving(1, 2), Progress::Paused { id }]).is_none());
    }

    #[test]
    fn huge_and_unknown_totals_do_not_break_the_percentage() {
        let big = after(&[moving(u64::MAX, u64::MAX)]).expect("live");
        assert_eq!(summarize([big, big].iter()).percent, Some(100));
        let unknown = after(&[moving(0, 0)]).expect("live");
        assert_eq!(summarize([unknown].iter()).percent, None);
    }

    #[test]
    fn quitting_asks_only_when_something_would_stop() {
        let s = |running, waiting| Summary {
            running,
            waiting,
            ..Summary::default()
        };
        assert_eq!(quit_question(s(0, 0)), None);
        assert!(quit_question(s(0, 1)).is_some_and(|q| q.starts_with("A code")));
        assert!(quit_question(s(0, 3)).is_some_and(|q| q.starts_with("Some codes")));
        assert!(quit_question(s(1, 3)).is_some_and(|q| q.starts_with("A transfer")));
        assert!(quit_question(s(2, 0)).is_some_and(|q| q.starts_with("Transfers")));
    }
}
