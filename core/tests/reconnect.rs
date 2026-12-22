//! A receive that loses its connection gets it back by itself, and one that is
//! paused carries on when asked.

mod common;

use std::path::Path;
use std::time::Duration;

use common::{local_core, make_payload, wait_done, wait_ready};
use irohcore::{Core, CoreConfig, ErrorCode, Progress, ProgressStream, Status, TransferId};
use tokio_stream::StreamExt;

const SIZE: usize = 64 * 1024 * 1024;

/// A receiver that keeps trying for `window`, as the app does.
async fn stubborn_core(dir: &Path, window: Duration) -> Core {
    Core::start(CoreConfig {
        reconnect_for: window,
        ..CoreConfig::local_only(dir)
    })
    .await
    .unwrap()
}

/// Read events until `found` picks one, failing on an end the test did not ask
/// for.
async fn until<T>(
    stream: &mut ProgressStream,
    what: &str,
    mut found: impl FnMut(&Progress) -> Option<T>,
) -> T {
    let fut = async {
        loop {
            let ev = stream
                .next()
                .await
                .unwrap_or_else(|| panic!("the stream ended before {what}"));
            if let Some(t) = found(&ev) {
                return t;
            }
            assert!(
                !matches!(ev, Progress::Done { .. } | Progress::Error { .. }),
                "ended before {what}: {ev:?}"
            );
        }
    };
    tokio::time::timeout(Duration::from_secs(60), fut)
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for {what}"))
}

/// Wait until some of the file is here, and say how much.
async fn some_arrived(stream: &mut ProgressStream) -> u64 {
    until(stream, "some of the file", |ev| match ev {
        Progress::Transferring { offset, total, .. } if *offset >= total / 8 => Some(*offset),
        _ => None,
    })
    .await
}

async fn status(core: &Core, id: TransferId) -> Status {
    core.transfers()
        .await
        .into_iter()
        .find(|r| r.id == id)
        .expect("the receive's record")
        .status
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_connection_comes_back_by_itself() {
    let work = tempfile::tempdir().unwrap();
    let (send_data, recv_data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let src = work.path().join("big.bin");
    let payload = make_payload(SIZE);
    std::fs::write(&src, &payload).unwrap();

    let sender = local_core(send_data.path()).await;
    let receiver = stubborn_core(recv_data.path(), Duration::from_secs(60)).await;
    let (_sid, mut ss) = sender.send(src).await.unwrap();
    let ticket = wait_ready(&mut ss).await;
    let out = work.path().join("out");
    let (id, mut rs) = receiver.receive(ticket, out.clone()).await.unwrap();

    let before = some_arrived(&mut rs).await;
    receiver.drop_connections_for_tests().await;
    let (attempt, wait_ms) = until(&mut rs, "reconnecting", |ev| match ev {
        Progress::Reconnecting {
            attempt, wait_ms, ..
        } => Some((*attempt, *wait_ms)),
        _ => None,
    })
    .await;
    assert_eq!(attempt, 1);
    assert!(wait_ms > 0, "the app can say when the next try is");
    assert_eq!(
        status(&receiver, id).await,
        Status::Active,
        "it is still running, so history must not offer to clear or resume it"
    );

    // It carries on from what it had rather than starting over.
    let after = until(&mut rs, "more of the file", |ev| match ev {
        Progress::Transferring { offset, .. } => Some(*offset),
        _ => None,
    })
    .await;
    assert!(after >= before, "went back from {before} to {after}");
    wait_done(&mut rs).await;

    assert!(std::fs::read(out.join("big.bin")).unwrap() == payload);
    assert_eq!(status(&receiver, id).await, Status::Done);
    assert_eq!(
        receiver.transfers().await.len(),
        1,
        "one receive, one entry"
    );
}

/// It does not try forever: with the sender gone for good it ends as an
/// interrupted receive, which history can resume.
#[tokio::test(flavor = "multi_thread")]
async fn a_sender_that_stays_away_ends_it_as_interrupted() {
    let work = tempfile::tempdir().unwrap();
    let (send_data, recv_data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let src = work.path().join("big.bin");
    std::fs::write(&src, make_payload(SIZE)).unwrap();

    let sender = local_core(send_data.path()).await;
    let receiver = stubborn_core(recv_data.path(), Duration::from_secs(2)).await;
    let (_sid, mut ss) = sender.send(src).await.unwrap();
    let ticket = wait_ready(&mut ss).await;
    let (id, mut rs) = receiver
        .receive(ticket, work.path().join("out"))
        .await
        .unwrap();
    some_arrived(&mut rs).await;
    sender.shutdown().await.unwrap();

    let mut tries = 0;
    let (code, message) = until(&mut rs, "the end", |ev| match ev {
        Progress::Reconnecting { attempt, .. } => {
            tries = *attempt;
            None
        }
        Progress::Error { code, message, .. } => Some((*code, message.clone())),
        _ => None,
    })
    .await;
    assert!(tries >= 1, "it tried before giving up");
    assert_eq!(code, ErrorCode::Interrupted, "{message}");
    assert!(message.contains("pick up where it left off"), "{message}");
    assert_eq!(status(&receiver, id).await, Status::Interrupted);
}

/// A code that never connected is reported at once instead of being retried.
#[tokio::test(flavor = "multi_thread")]
async fn a_sender_that_was_never_there_is_not_retried() {
    let work = tempfile::tempdir().unwrap();
    let (send_data, recv_data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let src = work.path().join("note.txt");
    std::fs::write(&src, b"hello").unwrap();
    let sender = local_core(send_data.path()).await;
    let receiver = stubborn_core(recv_data.path(), Duration::from_secs(60)).await;
    let (_sid, mut ss) = sender.send(src).await.unwrap();
    let ticket = wait_ready(&mut ss).await;
    sender.shutdown().await.unwrap();

    let (_id, mut rs) = receiver
        .receive(ticket, work.path().join("out"))
        .await
        .unwrap();
    let code = until(&mut rs, "the error", |ev| match ev {
        Progress::Error { code, .. } => Some(*code),
        Progress::Reconnecting { .. } => panic!("there was no connection to get back"),
        _ => None,
    })
    .await;
    assert_eq!(code, ErrorCode::Unreachable);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_while_it_waits_to_reconnect_ends_it() {
    let work = tempfile::tempdir().unwrap();
    let (send_data, recv_data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let src = work.path().join("big.bin");
    std::fs::write(&src, make_payload(SIZE)).unwrap();
    let sender = local_core(send_data.path()).await;
    let receiver = stubborn_core(recv_data.path(), Duration::from_secs(60)).await;
    let (_sid, mut ss) = sender.send(src).await.unwrap();
    let ticket = wait_ready(&mut ss).await;
    let (id, mut rs) = receiver
        .receive(ticket, work.path().join("out"))
        .await
        .unwrap();
    some_arrived(&mut rs).await;
    sender.shutdown().await.unwrap();
    until(&mut rs, "reconnecting", |ev| {
        matches!(ev, Progress::Reconnecting { .. }).then_some(())
    })
    .await;
    receiver.cancel(id).await;
    until(&mut rs, "cancelled", |ev| {
        matches!(ev, Progress::Cancelled { .. }).then_some(())
    })
    .await;
    assert_eq!(status(&receiver, id).await, Status::Cancelled);
}

/// Pausing keeps what arrived; resuming fetches only the rest, under the same
/// history entry.
#[tokio::test(flavor = "multi_thread")]
async fn a_paused_receive_carries_on_where_it_stopped() {
    let work = tempfile::tempdir().unwrap();
    let (send_data, recv_data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let src = work.path().join("big.bin");
    let payload = make_payload(SIZE);
    std::fs::write(&src, &payload).unwrap();
    let sender = local_core(send_data.path()).await;
    let receiver = stubborn_core(recv_data.path(), Duration::from_secs(60)).await;
    let (_sid, mut ss) = sender.send(src).await.unwrap();
    let ticket = wait_ready(&mut ss).await;
    let out = work.path().join("out");
    let (id, mut rs) = receiver.receive(ticket, out.clone()).await.unwrap();
    some_arrived(&mut rs).await;

    receiver.pause(id).await;
    until(&mut rs, "paused", |ev| {
        matches!(ev, Progress::Paused { .. }).then_some(())
    })
    .await;
    assert!(rs.next().await.is_none(), "pausing ends the stream");
    let rec = receiver.transfers().await.remove(0);
    assert_eq!((rec.id, rec.status), (id, Status::Interrupted));
    assert!(rec.transferred > 0, "history knows how far it got");
    assert!(
        !out.join("big.bin").exists(),
        "nothing half-written is saved"
    );

    let (again, mut rs) = receiver.resume(id).await.unwrap();
    assert_eq!(again, id);
    let first = until(&mut rs, "the rest", |ev| match ev {
        Progress::Transferring { offset, .. } => Some(*offset),
        _ => None,
    })
    .await;
    assert!(first > 0, "it started over");
    wait_done(&mut rs).await;
    assert!(std::fs::read(out.join("big.bin")).unwrap() == payload);
}

/// The sender cancels: reaching it again gets a refusal, which ends the receive
/// at once with a reason, still resumable, instead of asking for half an hour.
#[tokio::test(flavor = "multi_thread")]
async fn a_sender_that_stops_sharing_is_not_asked_again_and_again() {
    let work = tempfile::tempdir().unwrap();
    let (send_data, recv_data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let src = work.path().join("big.bin");
    std::fs::write(&src, make_payload(SIZE)).unwrap();
    let sender = local_core(send_data.path()).await;
    let receiver = stubborn_core(recv_data.path(), Duration::from_secs(60)).await;
    let (sid, mut ss) = sender.send(src).await.unwrap();
    let ticket = wait_ready(&mut ss).await;
    let (id, mut rs) = receiver
        .receive(ticket, work.path().join("out"))
        .await
        .unwrap();
    some_arrived(&mut rs).await;
    sender.cancel(sid).await;
    let (code, message) = until(&mut rs, "the end", |ev| match ev {
        Progress::Error { code, message, .. } => Some((*code, message.clone())),
        _ => None,
    })
    .await;
    assert_eq!(code, ErrorCode::Interrupted, "{message}");
    assert!(message.contains("stopped sharing"), "{message}");
    assert_eq!(status(&receiver, id).await, Status::Interrupted);
}
