//! Whether a receive will fit on the disk, checked before it starts.

use std::path::Path;

/// What the preview shows about disk space. It warns and never blocks: a disk
/// can be freed while the transfer runs, and a full one is reported anyway.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    /// Free bytes on the tighter of the disks involved.
    pub free: u64,
    /// Free bytes this receive needs there.
    pub needed: u64,
    pub verdict: Verdict,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Ok,
    /// The files fit, but maybe not together with the working copy.
    Tight,
    /// The files alone do not fit.
    Short,
}

/// Work out the verdict from the free space of the disk holding Dropwire's
/// working copy and of the disk being saved to.
///
/// A receive downloads into Dropwire's own store, then copies each file to its
/// folder, so it needs room for both. On one disk that is twice the size, unless
/// the file system shares the blocks (`clones`: APFS on macOS). Linux and Windows
/// can do that on some file systems too, so there it is only a caution.
fn judge(bytes: u64, store_free: u64, dest_free: u64, same_disk: bool, clones: bool) -> Space {
    let free = store_free.min(dest_free);
    if free < bytes {
        return Space {
            free,
            needed: bytes,
            verdict: Verdict::Short,
        };
    }
    let needed = if same_disk && !clones {
        bytes.saturating_mul(2)
    } else {
        bytes
    };
    let verdict = if free < needed {
        Verdict::Tight
    } else {
        Verdict::Ok
    };
    Space {
        free,
        needed,
        verdict,
    }
}

/// The closest folder to `path` that exists: the save folder is only created
/// once a receive starts.
fn existing(path: &Path) -> Option<&Path> {
    path.ancestors().find(|p| p.is_dir())
}

#[cfg(unix)]
fn same_disk(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(a), Ok(b)) => a.dev() == b.dev(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn same_disk(a: &Path, b: &Path) -> bool {
    // The drive or share. A folder mounted from another disk reads as the same
    // one, which can only make the check more careful.
    let drive = |p: &Path| p.components().next().map(|c| c.as_os_str().to_owned());
    drive(a) == drive(b)
}

/// Whether `bytes` fit, for a receive into `dest` with the store in `store`.
/// `None` when the system does not say.
pub fn check(store: &Path, dest: &Path, bytes: u64) -> Option<Space> {
    let (store, dest) = (existing(store)?, existing(dest)?);
    let store_free = fs4::available_space(store).ok()?;
    let dest_free = fs4::available_space(dest).ok()?;
    Some(judge(
        bytes,
        store_free,
        dest_free,
        same_disk(store, dest),
        clones(dest),
    ))
}

/// Whether a copy on this volume shares its blocks with the original. Only said
/// of APFS: a Mac can also save to an exFAT or network volume, which cannot.
#[cfg(target_os = "macos")]
fn clones(path: &Path) -> bool {
    rustix::fs::statfs(path).is_ok_and(|fs| {
        let name = fs.f_fstypename.iter().map(|c| c.to_ne_bytes()[0]);
        name.take_while(|b| *b != 0).eq(*b"apfs")
    })
}

#[cfg(not(target_os = "macos"))]
fn clones(_: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_verdict_counts_the_working_copy() {
        let v = |bytes, store, dest, same, clones| judge(bytes, store, dest, same, clones).verdict;
        // One disk: room for both copies, for one, for none.
        assert_eq!(v(10, 25, 25, true, false), Verdict::Ok);
        assert_eq!(v(10, 15, 15, true, false), Verdict::Tight);
        assert_eq!(v(10, 9, 9, true, false), Verdict::Short);
        // Shared blocks need no second copy.
        assert_eq!(v(10, 15, 15, true, true), Verdict::Ok);
        // Two disks: each holds one copy, and the tighter one decides.
        assert_eq!(v(10, 15, 15, false, false), Verdict::Ok);
        assert_eq!(v(10, 5, 500, false, false), Verdict::Short);
        assert_eq!(judge(10, 5, 500, false, false).free, 5);
        // A made-up size from a hostile sender must not overflow.
        assert_eq!(v(u64::MAX, 5, 5, true, false), Verdict::Short);
        assert_eq!(v(u64::MAX, u64::MAX, u64::MAX, true, false), Verdict::Ok);
    }

    #[test]
    fn a_folder_that_does_not_exist_yet_is_measured_by_its_parent() {
        let tmp = std::env::temp_dir();
        let dest = tmp.join("dropwire-not-made-yet").join("deeper");
        let s = check(&tmp, &dest, 1).expect("the temp folder's disk can be read");
        assert!(s.free > 0);
        assert_eq!(s.verdict, Verdict::Ok);
    }
}
