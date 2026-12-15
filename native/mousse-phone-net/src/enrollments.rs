//! This phone's `own_enrollment` for each pairing (`docs/plans/computer-ids.md`,
//! "Enrollments"): 32 random bytes, base64url, made fresh by every pairing
//! ceremony and signed into each hello proof, so a computer that pinned one
//! pairing never takes an older one for it. Pairings made before enrollments get
//! one at start-up (the backfill). Kept beside the peer pins in the private,
//! non-backed-up sandbox, in a file of their own: the pin store belongs to
//! mousse-net.
use mousse_net_io::{rng::random_bytes, store::write_atomic};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Mutex,
};

const FILE: &str = "enrollments.json";
const VERSION: u32 = 1;
pub(crate) const ENROLLMENT_BYTES: usize = 32;

#[derive(Serialize, Deserialize, Default)]
struct Stored {
    v: u32,
    /// Computer endpoint (hex, as the pin store keys it) to this phone's enrollment with it.
    rows: BTreeMap<String, String>,
}

pub(crate) struct Enrollments {
    path: PathBuf,
    lock: Mutex<()>,
}

#[derive(Debug)]
pub(crate) struct EnrollmentStorage;

impl Enrollments {
    pub(crate) fn in_dir(dir: &Path) -> Self {
        Self {
            path: dir.join(FILE),
            lock: Mutex::new(()),
        }
    }

    /// A fresh enrollment for `identity`, replacing any it had: a new pairing ceremony.
    pub(crate) fn renew(&self, identity: &str) -> Result<String, EnrollmentStorage> {
        let _held = self.lock.lock().unwrap();
        let mut stored = self.load()?;
        let made = new_enrollment();
        stored.rows.insert(identity.to_owned(), made.clone());
        self.save(&stored)?;
        Ok(made)
    }

    /// The enrollment for `identity`, made now if it has none (a pairing from before enrollments).
    pub(crate) fn get_or_make(&self, identity: &str) -> Result<String, EnrollmentStorage> {
        let _held = self.lock.lock().unwrap();
        let mut stored = self.load()?;
        if let Some(found) = stored.rows.get(identity) {
            return Ok(found.clone());
        }
        let made = new_enrollment();
        stored.rows.insert(identity.to_owned(), made.clone());
        self.save(&stored)?;
        Ok(made)
    }

    /// Gives every pairing in `identities` an enrollment, keeps the ones they have, and
    /// drops those of pairings no longer there. Writes only when something changed.
    pub(crate) fn backfill<'a>(
        &self,
        identities: impl IntoIterator<Item = &'a str>,
    ) -> Result<(), EnrollmentStorage> {
        let _held = self.lock.lock().unwrap();
        let stored = self.load()?;
        let rows: BTreeMap<String, String> = identities
            .into_iter()
            .map(|identity| {
                let enrollment = stored
                    .rows
                    .get(identity)
                    .cloned()
                    .unwrap_or_else(new_enrollment);
                (identity.to_owned(), enrollment)
            })
            .collect();
        if rows != stored.rows {
            self.save(&Stored { v: VERSION, rows })?;
        }
        Ok(())
    }

    /// Forgets the enrollment of a pairing that was removed.
    pub(crate) fn forget(&self, identity: &str) -> Result<(), EnrollmentStorage> {
        let _held = self.lock.lock().unwrap();
        let mut stored = self.load()?;
        if stored.rows.remove(identity).is_some() {
            self.save(&stored)?;
        }
        Ok(())
    }

    fn load(&self) -> Result<Stored, EnrollmentStorage> {
        match std::fs::read(&self.path) {
            Ok(bytes) => {
                let stored: Stored =
                    serde_json::from_slice(&bytes).map_err(|_| EnrollmentStorage)?;
                if stored.v != VERSION {
                    return Err(EnrollmentStorage);
                }
                Ok(stored)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Stored {
                v: VERSION,
                rows: BTreeMap::new(),
            }),
            Err(_) => Err(EnrollmentStorage),
        }
    }

    fn save(&self, stored: &Stored) -> Result<(), EnrollmentStorage> {
        let bytes = serde_json::to_vec(stored).map_err(|_| EnrollmentStorage)?;
        write_atomic(&self.path, &bytes).map_err(|_| EnrollmentStorage)
    }
}

fn new_enrollment() -> String {
    base64url(&random_bytes::<ENROLLMENT_BYTES>())
}

/// Unpadded base64url, as the hello carries enrollments.
pub(crate) fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        let chars = chunk.len() + 1;
        for index in 0..chars {
            out.push(ALPHABET[((n >> (18 - 6 * index)) & 63) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use mousse_net_io::store::hex;

    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(hex(&random_bytes::<16>()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn decoded_len(value: &str) -> usize {
        value.len() * 6 / 8
    }

    #[test]
    fn base64url_matches_known_values() {
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
        assert_eq!(base64url(&[0u8; 32]).len(), 43);
    }

    #[test]
    fn backfill_gives_existing_pairings_one_and_keeps_it() {
        let dir = Dir::new();
        let store = Enrollments::in_dir(&dir.0);
        store.backfill(["aa", "bb"]).unwrap();
        let a = store.get_or_make("aa").unwrap();
        let b = store.get_or_make("bb").unwrap();
        assert_ne!(a, b);
        assert_eq!(decoded_len(&a), ENROLLMENT_BYTES);
        // Across a reopen, and a second backfill, nothing changes.
        let again = Enrollments::in_dir(&dir.0);
        again.backfill(["aa", "bb"]).unwrap();
        assert_eq!(again.get_or_make("aa").unwrap(), a);
        assert_eq!(again.get_or_make("bb").unwrap(), b);
        // A pairing that is gone loses its enrollment.
        again.backfill(["aa"]).unwrap();
        assert_eq!(again.get_or_make("aa").unwrap(), a);
        assert_ne!(again.get_or_make("bb").unwrap(), b);
    }

    #[test]
    fn a_new_ceremony_renews_and_forget_drops() {
        let dir = Dir::new();
        let store = Enrollments::in_dir(&dir.0);
        let first = store.get_or_make("aa").unwrap();
        let renewed = store.renew("aa").unwrap();
        assert_ne!(first, renewed);
        assert_eq!(store.get_or_make("aa").unwrap(), renewed);
        store.forget("aa").unwrap();
        assert_ne!(store.get_or_make("aa").unwrap(), renewed);
    }

    #[test]
    fn an_unreadable_file_is_never_written_over() {
        let dir = Dir::new();
        std::fs::write(dir.0.join(FILE), b"not json").unwrap();
        let store = Enrollments::in_dir(&dir.0);
        assert!(store.get_or_make("aa").is_err());
        assert!(store.renew("aa").is_err());
        assert_eq!(std::fs::read(dir.0.join(FILE)).unwrap(), b"not json");
    }
}
