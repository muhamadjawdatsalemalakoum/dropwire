//! A damaged blob store must not keep the app from starting.

mod common;
use std::path::Path;
use std::time::Duration;

use common::{local_core, make_payload, wait_done, wait_ready};
use irohcore::{Core, CoreConfig};

/// Start an engine on `dir`, which must neither fail nor hang.
async fn starts(dir: &Path, what: &str) -> Core {
    tokio::time::timeout(
        Duration::from_secs(20),
        Core::start(CoreConfig::local_only(dir)),
    )
    .await
    .unwrap_or_else(|_| panic!("the engine hung on a store that was {what}"))
    .unwrap_or_else(|e| panic!("the engine refused to start on a store that was {what}: {e:#}"))
}

/// The store's database is damaged (a power loss, a disk error). iroh-blobs
/// hangs on such a file, so the app used to stay invisible at every launch
/// from then on. The store holds nothing that cannot be fetched again: start a
/// new one, and transfers work.
#[tokio::test(flavor = "multi_thread")]
async fn a_damaged_store_is_replaced_instead_of_hanging() {
    let work = tempfile::tempdir().unwrap();
    let send_data = tempfile::tempdir().unwrap();
    let recv_data = tempfile::tempdir().unwrap();
    let payload = make_payload(300_000);
    let src = work.path().join("a.bin");
    std::fs::write(&src, &payload).unwrap();
    let blobs = recv_data.path().join("blobs");
    let db = blobs.join("blobs.db");

    let sender = local_core(send_data.path()).await;
    let (_sid, mut ss) = sender.send(src).await.unwrap();
    let ticket = wait_ready(&mut ss).await;

    type Damage = fn(&Path);
    let damages: [(&str, Damage); 3] = [
        ("overwritten", |db| {
            std::fs::write(db, vec![7u8; 100_000]).unwrap()
        }),
        ("cut to a few bytes", |db| {
            std::fs::write(db, [1u8; 10]).unwrap()
        }),
        ("cut in half", |db| {
            let file = std::fs::OpenOptions::new().write(true).open(db).unwrap();
            let len = file.metadata().unwrap().len();
            file.set_len(len / 2).unwrap();
        }),
    ];
    for (n, (what, damage)) in damages.into_iter().enumerate() {
        // A store with something in it, closed properly.
        let receiver = starts(recv_data.path(), "sound").await;
        let id = receiver.endpoint_id();
        receiver.shutdown().await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        // Content only the lost database knew about.
        let orphan = blobs.join("data").join("orphan.data");
        std::fs::write(&orphan, b"unreachable").unwrap();
        damage(&db);

        let receiver = starts(recv_data.path(), what).await;
        assert_eq!(receiver.endpoint_id(), id, "still the same device");
        assert!(!orphan.exists(), "no disk space is left behind");
        let out = work.path().join(format!("out{n}"));
        let (_rid, mut rs) = receiver.receive(ticket.clone(), out.clone()).await.unwrap();
        wait_done(&mut rs).await;
        assert!(std::fs::read(out.join("a.bin")).unwrap() == payload);
        receiver.shutdown().await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}
