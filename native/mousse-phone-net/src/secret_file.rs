//! A 32-byte key secret in its own owner-only file (`0600`, written
//! atomically) in the engine's non-backed-up sandbox: the Plus key and the
//! account agreement key. Every copy of the secret read or written here is
//! zeroized.

use std::path::Path;

use mousse_net_io::store::{hex, unhex, write_atomic};
use serde::Deserialize;
use zeroize::{Zeroize, Zeroizing};

const VERSION: u32 = 1;

/// What a key file holds.
pub(crate) enum Read {
    /// No file.
    None,
    Secret(Zeroizing<[u8; 32]>),
    /// A file that is not a key.
    NotAKey,
    /// The file could not be read.
    Failed(String),
}

#[derive(Deserialize)]
struct KeyFile {
    version: u32,
    secret: String,
}

impl Drop for KeyFile {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

/// The secret in `bytes` (a key file's content), if it is one.
fn secret_of(bytes: &[u8]) -> Option<Zeroizing<[u8; 32]>> {
    let file: KeyFile = serde_json::from_slice(bytes).ok()?;
    if file.version != VERSION {
        return None;
    }
    let decoded = Zeroizing::new(unhex(&file.secret).ok()?);
    let mut secret = Zeroizing::new([0u8; 32]);
    if decoded.len() != secret.len() {
        return None;
    }
    secret.copy_from_slice(&decoded);
    Some(secret)
}

pub(crate) fn read(path: &Path) -> Read {
    match std::fs::read(path).map(Zeroizing::new) {
        Ok(bytes) => secret_of(&bytes).map_or(Read::NotAKey, Read::Secret),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Read::None,
        Err(e) => Read::Failed(e.to_string()),
    }
}

/// Write `secret` to `path`, replacing what is there.
pub(crate) fn write(path: &Path, secret: &[u8; 32]) -> Result<(), String> {
    let hexed = Zeroizing::new(hex(secret));
    let text = Zeroizing::new(format!(
        "{{\"version\":{VERSION},\"secret\":\"{}\"}}",
        hexed.as_str()
    ));
    write_atomic(path, text.as_bytes()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_file_round_trips_owner_only() {
        let dir = std::env::temp_dir().join(hex(&mousse_net_io::rng::random_bytes::<8>()));
        let path = dir.join("key.json");
        assert!(matches!(read(&path), Read::None));
        write(&path, &[7; 32]).unwrap();
        match read(&path) {
            Read::Secret(s) => assert_eq!(*s, [7; 32]),
            _ => panic!("the secret written is read"),
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        for bad in [
            &b"{}"[..],
            br#"{"version":1,"secret":"00"}"#,
            br#"{"version":2,"secret":"0000000000000000000000000000000000000000000000000000000000000000"}"#,
        ] {
            std::fs::write(&path, bad).unwrap();
            assert!(matches!(read(&path), Read::NotAKey));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
