//! The files of the app before computers were kept in the shared store. They
//! are not converted: they go, and the person is told what to do once.

use crate::notices::{NoticeKind, Notices};
use serde_json::Value;
use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};

/// The version of `peers.json` the shared store writes.
const PEERS_VERSION: u64 = 2;

fn json(path: &Path) -> Option<Value> {
    fs::read(path)
        .ok()
        .map(|bytes| serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn folders(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect()
}

fn gone(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Remove what an earlier version of the app left in `dir`, if anything. The
/// sentence for the person is kept first and the files that show that this is
/// an update go last, so a stop part way is finished at the next start.
pub(crate) fn clear(dir: &Path, notices: &Notices) -> io::Result<()> {
    let peers = dir.join("peers.json");
    let old_peers = json(&peers).filter(|file| file["version"] != PEERS_VERSION);
    let relays = dir.join("caller-relay");
    let old_routes = folders(&relays)
        .iter()
        .any(|computer| computer.join("routes.json").exists());
    let accounts: Vec<PathBuf> = folders(&dir.join(crate::plus::PLUS_DIR))
        .into_iter()
        .filter(|folder| {
            json(&folder.join(crate::account::ACCOUNT_FILE))
                .is_some_and(|file| file["version"] != crate::account::FILE_VERSION)
        })
        .collect();
    if old_peers.is_none() && !old_routes && accounts.is_empty() {
        return Ok(());
    }
    let paired = old_routes
        || old_peers.as_ref().is_some_and(|file| {
            file["peers"]
                .as_array()
                .is_none_or(|peers| !peers.is_empty())
        });
    let signed_in = accounts.iter().any(|folder| {
        json(&folder.join(mousse_plus_client::client::PLUS_FILE))
            .is_some_and(|file| !file["endpoint_id"].is_null())
    });
    let kind = match (paired, signed_in) {
        (true, true) => Some(NoticeKind::PairAndSignInAgain),
        (true, false) => Some(NoticeKind::PairAgain),
        (false, true) => Some(NoticeKind::SignInAgain),
        (false, false) => None,
    };
    if let Some(kind) = kind {
        notices.say(kind, None, "")?;
    }
    if old_peers.is_some() || old_routes {
        gone(fs::remove_file(dir.join("enrollments.json")))?;
    }
    for folder in &accounts {
        crate::plus::forget_link_in(folder).map_err(|e| io::Error::other(e.detail))?;
        gone(fs::remove_file(folder.join(crate::account::ACCOUNT_FILE)))?;
    }
    if old_peers.is_some() {
        gone(fs::remove_dir_all(&relays))?;
        gone(fs::remove_file(&peers))?;
    } else if old_routes {
        // Started once with this version and stopped part way: what belongs
        // to computers paired since stays.
        for computer in folders(&relays) {
            gone(fs::remove_file(computer.join("routes.json")))?;
        }
    }
    Ok(())
}
