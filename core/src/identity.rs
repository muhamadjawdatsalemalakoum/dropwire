//! Persistent node identity (Ed25519 secret key).
//!
//! A stable identity means the same device keeps the same public key across
//! restarts, which makes tickets/relays predictable and lets transfers resume.

use std::io::{self, Write};
use std::path::Path;

use iroh::SecretKey;

use crate::error::Result;

/// Load the persisted identity at `key_path`, or generate and persist a new one.
///
/// Only a key that is missing or damaged is replaced. One that is there but
/// cannot be read right now is an error: a new identity would make this device a
/// stranger to every device it is paired with.
pub fn load_or_create(key_path: &Path) -> Result<SecretKey> {
    match std::fs::read(key_path) {
        Ok(bytes) => {
            if let Ok(key) = <[u8; 32]>::try_from(bytes.as_slice()) {
                return Ok(SecretKey::from_bytes(&key));
            }
            tracing::warn!("{} is damaged, making a new one", key_path.display());
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let key = SecretKey::generate();
    save(key_path, &key.to_bytes())?;
    Ok(key)
}

/// Write the key in full under another name, readable by this user only from the
/// first byte, then move it into place. A crash leaves no half a key.
fn save(key_path: &Path, key: &[u8]) -> io::Result<()> {
    let tmp = key_path.with_extension("key.tmp");
    // Left by a crash, and possibly with wider permissions.
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    file.write_all(key)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, key_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_kept_and_private() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("node.key");
        std::fs::write(dir.path().join("node.key.tmp"), b"half").unwrap();
        let first = load_or_create(&path).unwrap();
        assert_eq!(load_or_create(&path).unwrap().public(), first.public());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn only_a_damaged_key_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("node.key");
        std::fs::write(&path, b"cut short").unwrap();
        let key = load_or_create(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), key.to_bytes());
        // A folder in its place stands for "cannot be read right now".
        let blocked = dir.path().join("blocked.key");
        std::fs::create_dir(&blocked).unwrap();
        assert!(load_or_create(&blocked).is_err());
        assert!(blocked.is_dir());
    }
}
