//! What the app tells the person once: a computer that ended a pairing, and
//! what an update asks of them. Kept in a file until the app has shown it, so
//! closing the app at the wrong moment loses nothing.

use mousse_net_io::store::write_atomic;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

const FILE: &str = "notices.json";
/// More than anyone reads; the oldest go.
const MAX: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NoticeKind {
    /// The computer removed this phone.
    Removed,
    /// The computer left the Mousse ID.
    LeftAccount,
    /// The computer is on the Mousse ID no more, by whoever took it off.
    OffAccount,
    /// The computers paired before this update have to be paired once more.
    PairAgain,
    /// The Mousse ID needs one more sign-in after this update.
    SignInAgain,
    /// Both.
    PairAndSignInAgain,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Notice {
    pub id: String,
    pub kind: NoticeKind,
    /// The computer it is about, if it is about one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    /// The sentence.
    pub text: String,
}

fn text(kind: NoticeKind, name: &str) -> String {
    let name = if name.is_empty() { "A computer" } else { name };
    match kind {
        NoticeKind::Removed => format!("{name} removed this phone. Pair them again to use it."),
        NoticeKind::LeftAccount => format!("{name} left your Mousse ID."),
        NoticeKind::OffAccount => format!("{name} is no longer on your Mousse ID."),
        NoticeKind::PairAgain => {
            "After this update, pair your computers with this phone once more.".into()
        }
        NoticeKind::SignInAgain => {
            "After this update, sign in to your Mousse ID on this phone once more.".into()
        }
        NoticeKind::PairAndSignInAgain => {
            "After this update, pair your computers once more and sign in to your Mousse ID again."
                .into()
        }
    }
}

pub(crate) struct Notices {
    path: PathBuf,
    lock: Mutex<()>,
}

impl Notices {
    pub(crate) fn in_dir(dir: &Path) -> Self {
        Self {
            path: dir.join(FILE),
            lock: Mutex::new(()),
        }
    }

    /// Those the app has not shown yet, oldest first. A file that can't be
    /// read says nothing.
    pub(crate) fn waiting(&self) -> Vec<Notice> {
        let _held = self.lock.lock().unwrap();
        self.load()
    }

    fn load(&self) -> Vec<Notice> {
        std::fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save(&self, notices: &[Notice]) -> std::io::Result<()> {
        let bytes = serde_json::to_vec(notices)?;
        write_atomic(&self.path, &bytes).map_err(|e| std::io::Error::other(e.to_string()))
    }

    /// Keep one to say. The same one still waiting is said once.
    pub(crate) fn say(
        &self,
        kind: NoticeKind,
        identity: Option<&str>,
        name: &str,
    ) -> std::io::Result<()> {
        let _held = self.lock.lock().unwrap();
        let mut notices = self.load();
        if notices
            .iter()
            .any(|n| n.kind == kind && n.identity.as_deref() == identity)
        {
            return Ok(());
        }
        notices.push(Notice {
            id: mousse_net_io::store::hex(&mousse_net_io::rng::random_bytes::<8>()),
            kind,
            identity: identity.map(Into::into),
            text: text(kind, name),
        });
        let old = notices.len().saturating_sub(MAX);
        notices.drain(..old);
        self.save(&notices)
    }

    /// The app showed `id`.
    pub(crate) fn seen(&self, id: &str) {
        let _held = self.lock.lock().unwrap();
        let mut notices = self.load();
        let before = notices.len();
        notices.retain(|n| n.id != id);
        if notices.len() != before {
            let _ = self.save(&notices);
        }
    }

    /// What was to be said of `identity` no longer holds: it is back.
    pub(crate) fn drop_for(&self, identity: &str) {
        let _held = self.lock.lock().unwrap();
        let mut notices = self.load();
        let before = notices.len();
        notices.retain(|n| n.identity.as_deref() != Some(identity));
        if notices.len() != before {
            let _ = self.save(&notices);
        }
    }
}
