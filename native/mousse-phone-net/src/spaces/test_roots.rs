//! Debug builds only: trust a phone test driver's own Plus test server.
//!
//! A driver writes one DER-encoded X.509 root certificate to
//! `<sandbox>/test-hosted-roots.der` (the folder given to `PhoneNetEngine::new`).
//! A debug build passes it to the embedded client, which then also accepts a
//! hosted node at `https://localhost:PORT` that chains to it. This module and
//! each call into it are `cfg(debug_assertions)`: a release build contains
//! neither the name nor the read nor the call, whatever is in the folder.

use std::{io::Read, path::Path};

const FILE: &str = "test-hosted-roots.der";
/// Far above any one root certificate.
const MAX: u64 = 64 * 1024;

/// Give `trust` the driver's test root when the file holds one certificate.
/// Otherwise nothing changes: no file, or an unreadable or malformed one.
pub(super) fn trust_test_roots(sandbox: &Path, trust: impl FnOnce(Vec<Vec<u8>>)) {
    if let Some(der) = read(sandbox) {
        trust(vec![der]);
    }
}

fn read(sandbox: &Path) -> Option<Vec<u8>> {
    let file = std::fs::File::open(sandbox.join(FILE)).ok()?;
    let mut der = Vec::new();
    file.take(MAX + 1).read_to_end(&mut der).ok()?;
    (der.len() as u64 <= MAX && one_sequence(&der)).then_some(der)
}

/// Exactly one DER SEQUENCE, as a certificate is. TLS checks the rest when it
/// connects, and refuses a root that is not a certificate.
fn one_sequence(der: &[u8]) -> bool {
    let [0x30, first, rest @ ..] = der else {
        return false;
    };
    let (len, body) = match *first {
        n @ 0..=0x7f => (usize::from(n), rest),
        0x81..=0x83 => {
            let count = usize::from(*first & 0x7f);
            if rest.len() < count || rest[0] == 0 {
                return false;
            }
            let len = rest[..count]
                .iter()
                .fold(0, |len, b| len << 8 | usize::from(*b));
            // DER uses the long form only when the short one cannot hold it.
            if len < 0x80 {
                return false;
            }
            (len, &rest[count..])
        }
        _ => return false,
    };
    body.len() == len
}

#[cfg(test)]
mod tests {
    use super::trust_test_roots;

    /// A minimal DER SEQUENCE of `len` content bytes, in the long form when
    /// that is what DER requires.
    fn sequence(len: usize) -> Vec<u8> {
        let mut der = vec![0x30];
        match len {
            0..=0x7f => der.push(len as u8),
            0x80..=0xff => der.extend([0x81, len as u8]),
            0x100..=0xffff => der.extend([0x82, (len >> 8) as u8, len as u8]),
            _ => unreachable!("{len}"),
        }
        der.extend(std::iter::repeat_n(0x05, len));
        der
    }

    fn sandbox(contents: Option<&[u8]>) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mousse-phone-test-roots-{}",
            mousse_net_io::store::hex(&mousse_net_io::rng::random_bytes::<6>())
        ));
        std::fs::create_dir_all(&dir).unwrap();
        if let Some(contents) = contents {
            std::fs::write(dir.join("test-hosted-roots.der"), contents).unwrap();
        }
        dir
    }

    fn trusted(dir: &std::path::Path) -> Option<Vec<Vec<u8>>> {
        let mut got = None;
        trust_test_roots(dir, |roots| got = Some(roots));
        let _ = std::fs::remove_dir_all(dir);
        got
    }

    #[test]
    fn without_the_file_nothing_is_trusted() {
        assert_eq!(trusted(&sandbox(None)), None);
    }

    #[test]
    fn a_broken_file_is_trusted_nowhere_and_does_not_fail() {
        let mut truncated = sequence(300);
        truncated.pop();
        let mut trailing = sequence(10);
        trailing.push(0);
        // Well formed, but above the 64 KiB cap.
        let mut oversized = vec![0x30, 0x83, 0x01, 0x00, 0x00];
        oversized.resize(oversized.len() + 0x1_0000, 0x05);
        for broken in [
            &b""[..],
            b"-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
            &[0x31, 0x00],
            &[0x30, 0x80, 0x00, 0x00],
            &[0x30, 0x81, 0x05, 1, 2, 3, 4, 5],
            &[0x30, 0x82, 0x00, 0x01, 0x05],
            &truncated,
            &trailing,
            &oversized,
        ] {
            assert_eq!(
                trusted(&sandbox(Some(broken))),
                None,
                "{:02x?}",
                &broken[..broken.len().min(8)]
            );
        }
        // A folder where the file should be.
        let dir = sandbox(None);
        std::fs::create_dir(dir.join("test-hosted-roots.der")).unwrap();
        assert_eq!(trusted(&dir), None);
    }

    #[test]
    fn the_one_root_in_the_file_is_trusted() {
        for len in [0x10, 0x90, 0x400] {
            let der = sequence(len);
            assert_eq!(trusted(&sandbox(Some(&der))), Some(vec![der]), "{len}");
        }
    }
}
