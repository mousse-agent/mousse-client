//! A pairing that ends, ends on both sides (mousse-net `mousse-ended`).
//!
//! Removed here: the record goes at once, and the computer is told. One that
//! can't be reached is called again, also after the app was closed, until it
//! knows. Removed there: the computer says so on its connection or when this
//! phone calls it, and the record goes here with one sentence for the person.

use crate::{
    account::PhoneAccount,
    notices::NoticeKind,
    routes::read_frame,
    session::MobileSessions,
    session_routes::{now_secs, Known},
    CallFailureKind, MobileIdentity, PairingError,
};
use mousse_net_core::{
    cbor::{self, Value as Cbor},
    mux::PriorityClass,
    ErrorCode,
};
use mousse_net_io::{
    peer_state::{EndName, EndedLink, PeerStateError, PeerStateRecord},
    store::unhex,
    CloseReason, Connection, MuxStream,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tokio::{
    sync::Notify,
    time::{sleep, timeout, Instant},
};

pub(crate) const LABEL: &str = "mousse-ended";
/// The wire minor that brought the stream.
const MIN_MINOR: u64 = 7;
const MESSAGE_MAX: usize = 256;
const ANSWER_WITHIN: Duration = Duration::from_secs(5);
/// How long the computer's close may take to get here after its answer did not.
const CLOSE_WITHIN: Duration = Duration::from_secs(1);
/// How long this phone's answer may take to get there before it hangs up.
const ANSWER_ARRIVES: Duration = Duration::from_millis(500);
/// How long a pairing waits for a call that tells the same computer.
const LET_GO: Duration = Duration::from_secs(1);
const RETRY_FIRST: Duration = Duration::from_secs(2);
const RETRY_MAX: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
pub(crate) struct State {
    wake: Arc<Notify>,
    /// Per computer: when to call it again, and how long to wait after that.
    due: Mutex<HashMap<String, (Instant, Duration)>>,
    /// Computers a pairing is under way with: nothing else calls them.
    pairing: Mutex<HashSet<String>>,
    calling: tokio::sync::Mutex<()>,
}

impl State {
    /// Tell those that wait now: something ended, the app came back, or the
    /// network changed.
    pub(crate) fn now(&self) {
        self.due.lock().unwrap().clear();
        self.wake.notify_one();
    }

    fn is_pairing(&self, computer: &str) -> bool {
        self.pairing.lock().unwrap().contains(computer)
    }

    fn failed(&self, computer: &str) {
        let mut due = self.due.lock().unwrap();
        let wait = due
            .get(computer)
            .map_or(RETRY_FIRST, |(_, wait)| (*wait * 2).min(RETRY_MAX));
        due.insert(computer.to_owned(), (Instant::now() + wait, wait));
    }

    /// When `computer` is to be called next; `None`: now.
    fn waits(&self, computer: &str) -> Option<Instant> {
        let due = self.due.lock().unwrap();
        due.get(computer)
            .map(|(at, _)| *at)
            .filter(|at| *at > Instant::now())
    }
}

/// A pairing with a computer under way.
pub(crate) struct Pairing<'a>(&'a State, String);

impl Drop for Pairing<'_> {
    fn drop(&mut self) {
        self.0.pairing.lock().unwrap().remove(&self.1);
        self.0.wake.notify_one();
    }
}

/// A pairing with `computer` starts: a removal of it that stopped part way is
/// finished first, and nobody tells it of the last pairing meanwhile.
pub(crate) async fn before_pairing<'a>(
    identity: &'a MobileIdentity,
    computer: &str,
) -> Result<Pairing<'a>, PairingError> {
    let state = identity.ending();
    state.pairing.lock().unwrap().insert(computer.to_owned());
    let pairing = Pairing(state, computer.to_owned());
    finish_pending(identity, computer)?;
    let _ = timeout(LET_GO, state.calling.lock()).await;
    Ok(pairing)
}

/// Finish the removal of `computer` that is written down, if one is.
pub(crate) fn finish_pending(
    identity: &MobileIdentity,
    computer: &str,
) -> Result<(), PairingError> {
    match identity.peers().get(computer)? {
        Some(record) if record.unpair_intent.is_some() => identity.finish_end(computer),
        _ => Ok(()),
    }
}

/// Remove `computer` here: its pairing, and its place on the Mousse ID when it
/// has one. Written down first, then told. While this phone is on a Mousse ID
/// it is kept that the person did this, so that no list brings it back.
pub(crate) fn remove(identity: &MobileIdentity, computer: &str) -> Result<(), PairingError> {
    let Some(record) = identity.peers().get(computer)? else {
        return Ok(());
    };
    if record.account {
        // The computer stays on the Mousse ID for the other devices: a phone
        // may not take it off. The two let go of each other.
        let account = identity.account().ok_or(PairingError::Storage)?;
        if let Some(endpoint) = account.remove(&record.identity)? {
            identity.peers().lock()?.note_taken_off(
                computer,
                &endpoint,
                Some(&record),
                now_secs(),
            )?;
        }
    }
    if record.is_linked() {
        let on_account = identity.account().is_some_and(|a| a.is_linked());
        identity
            .peers()
            .lock()?
            .intend_unpair(computer, on_account, now_secs())?;
    }
    finish_pending(identity, computer)?;
    if let Some(account) = identity.account() {
        account.settle(true)?;
    }
    identity.ending().now();
    Ok(())
}

/// What `computer` said of the pairing `seen`: it ended it. `true` once it is
/// gone here too; `false` when that could not be written down, or the two were
/// paired again since.
pub(crate) fn heard(identity: &MobileIdentity, computer: &str, seen: (u64, Option<u64>)) -> bool {
    let store = identity.peers();
    let name = store
        .get(computer)
        .ok()
        .flatten()
        .map(|record| record.shown_name().to_owned())
        .unwrap_or_default();
    let ended = store
        .lock()
        .and_then(|held| held.intend_ended_by_peer(computer, seen, now_secs()));
    match ended {
        Ok(true) => {}
        Ok(false) => {
            return !store
                .get(computer)
                .ok()
                .flatten()
                .is_some_and(|record| record.is_paired())
        }
        Err(PeerStateError::NoPeer) => return true,
        Err(_) => return false,
    }
    let _ = identity.finish_end(computer);
    if identity.known(computer).is_none() {
        let _ = identity
            .notices()
            .say(NoticeKind::Removed, Some(computer), &name);
    }
    true
}

/// The refusal `kind` of a call to `known` when the computer says that nothing
/// links the two any more. Whether it was one and this phone's side ended too.
pub(crate) fn refused(identity: &MobileIdentity, known: &Known, kind: CallFailureKind) -> bool {
    match kind {
        CallFailureKind::NotPaired => {
            known.paired && heard(identity, &known.identity, known.seen())
        }
        CallFailureKind::SignedOut => {
            let left = known.account
                && identity
                    .account()
                    .is_some_and(|account| left(&account, identity, known));
            let ended = known.paired && heard(identity, &known.identity, known.seen());
            left || ended
        }
        _ => false,
    }
}

fn left(account: &PhoneAccount, identity: &MobileIdentity, known: &Known) -> bool {
    if account.note_left(&known.identity, None).is_err() {
        return false;
    }
    if identity.known(&known.identity).is_none() {
        let _ = identity
            .notices()
            .say(NoticeKind::LeftAccount, Some(&known.identity), &known.name);
    }
    true
}

/// The computer opened a [`LABEL`] stream on `connection`: its pairing with
/// this phone ended, and this phone's place on the Mousse ID too when the
/// message names it. Answered once it is written down here.
pub(crate) async fn serve(
    identity: &MobileIdentity,
    known: &Known,
    connection: &Connection,
    stream: MuxStream,
) {
    let (reader, writer) = stream.split();
    let message = timeout(ANSWER_WITHIN, read_frame(reader, MESSAGE_MAX)).await;
    let Some(membership) = message.ok().flatten().and_then(|m| read_message(&m)) else {
        return writer.reset(ErrorCode::ProtocolError);
    };
    let done = !known.paired || heard(identity, &known.identity, known.seen());
    if let (Some(endpoint), Some(account)) = (membership, identity.account()) {
        if account.note_left(&known.identity, Some(endpoint)).is_ok()
            && identity.known(&known.identity).is_none()
        {
            let _ = identity
                .notices()
                .say(NoticeKind::Removed, Some(&known.identity), &known.name);
        }
    }
    if !done {
        return writer.reset(ErrorCode::InternalError);
    }
    if writer.write(&frame(&empty())).await.is_ok() {
        writer.finish();
    }
    // The answer goes out before the connection does; the close says it too.
    sleep(ANSWER_ARRIVES).await;
    connection.close(ErrorCode::NotPaired);
    identity.peers_changed();
}

fn empty() -> Vec<u8> {
    cbor::encode(&Cbor::Map(Vec::new()))
}

fn frame(message: &[u8]) -> Vec<u8> {
    let mut out = (message.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(message);
    out
}

fn message(ended: &EndedLink) -> Vec<u8> {
    match ended.membership.as_ref().and_then(|e| unhex(e).ok()) {
        Some(endpoint) => cbor::encode(&Cbor::Map(vec![(1, Cbor::Bytes(endpoint))])),
        None => empty(),
    }
}

/// The membership a [`message`] names, or nothing; `None` for any other.
fn read_message(message: &[u8]) -> Option<Option<[u8; 16]>> {
    let Cbor::Map(entries) = cbor::decode(message).ok()? else {
        return None;
    };
    match entries.as_slice() {
        [] => Some(None),
        [(1, Cbor::Bytes(endpoint))] => Some(Some(endpoint.as_slice().try_into().ok()?)),
        _ => None,
    }
}

/// Runs while the sessions do: tells every computer that does not know yet.
pub(crate) async fn run(sessions: Weak<MobileSessions>, wake: Arc<Notify>) {
    loop {
        let next = {
            let Some(sessions) = sessions.upgrade() else {
                return;
            };
            round(&sessions).await
        };
        tokio::select! {
            () = wake.notified() => {}
            () = async {
                match next {
                    Some(at) => tokio::time::sleep_until(at).await,
                    None => std::future::pending().await,
                }
            } => {}
        }
    }
}

pub(crate) fn wake_of(identity: &MobileIdentity) -> Arc<Notify> {
    identity.ending().wake.clone()
}

/// One try for each computer that is due; when to look again.
async fn round(sessions: &Arc<MobileSessions>) -> Option<Instant> {
    let identity = &sessions.identity;
    // Nothing is called from the background: coming back wakes this.
    if !sessions.in_foreground() {
        return None;
    }
    let Ok(records) = identity.peers().load() else {
        return Some(Instant::now() + RETRY_FIRST);
    };
    let mut next: Option<Instant> = None;
    for record in records {
        if record.ended.is_none() && record.unpair_intent.is_none() {
            continue;
        }
        let computer = &record.identity;
        if identity.ending().is_pairing(computer) {
            continue;
        }
        let mut at = identity.ending().waits(computer);
        if at.is_none() && !tell(sessions, &record).await {
            identity.ending().failed(computer);
            at = identity.ending().waits(computer);
        }
        if let Some(at) = at {
            next = Some(next.map_or(at, |n| n.min(at)));
        }
    }
    next
}

/// Whether nothing of the end of `record` is left to tell.
async fn tell(sessions: &Arc<MobileSessions>, record: &PeerStateRecord) -> bool {
    let identity = &sessions.identity;
    let computer = &record.identity;
    if record.unpair_intent.is_some() && identity.finish_end(computer).is_err() {
        return false;
    }
    let Ok(Some(record)) = identity.peers().get(computer) else {
        return false;
    };
    let Some(ended) = &record.ended else {
        return true;
    };
    let (end, Ok(pin)) = (ended.end(), record.pin()) else {
        return true;
    };
    // One of the two is off the Mousse ID by now: Plus tells the computer.
    let by_plus = !ended.can_dial
        && ended.membership.as_ref().is_some_and(|endpoint| {
            identity
                .account()
                .is_some_and(|account| !account.has_left(endpoint))
        });
    if by_plus {
        return identity.end_known(computer, &end).is_ok();
    }
    let _turn = identity.ending().calling.lock().await;
    let told = match record.to_tell() {
        Some(as_it_was) => {
            let mut known = Known::of(&as_it_was);
            known.account = ended.membership.is_some();
            match sessions.call_once(known, pin).await {
                Ok(connection) => {
                    let told = say(identity, computer, &end, &connection).await;
                    connection.close(ErrorCode::NoError);
                    told
                }
                // It knows: that is why it refuses. A computer of the Mousse ID
                // also says `not_paired` before it heard of this phone, so
                // that proves nothing while the list names both.
                Err(CallFailureKind::SignedOut) => true,
                Err(CallFailureKind::NotPaired) => ended.membership.is_none(),
                Err(_) => false,
            }
        }
        // The Mousse ID still links the two: over the connection that is up.
        None => match sessions.live(computer) {
            Some(connection) => say(identity, computer, &end, &connection).await,
            None => false,
        },
    };
    told && identity.end_known(computer, &end).is_ok()
}

/// Say it on `connection` and wait for the answer. Whether the computer knows.
async fn say(
    identity: &MobileIdentity,
    computer: &str,
    end: &EndName,
    connection: &Connection,
) -> bool {
    if connection.hello_minor().await.is_none() || !connection.supports_minor(MIN_MINOR) {
        return false;
    }
    // Paired again while the call was out: there is nothing to say any more.
    let ended = identity.peers().get(computer).ok().flatten();
    let Some(ended) = ended.and_then(|r| r.ended).filter(|e| e.end() == *end) else {
        return false;
    };
    let Ok(stream) = connection
        .open_stream(PriorityClass::Interactive, LABEL)
        .await
    else {
        return false;
    };
    let (reader, writer) = stream.split();
    if writer.write(&frame(&message(&ended))).await.is_err() {
        return false;
    }
    writer.finish();
    if let Ok(Some(answer)) = timeout(ANSWER_WITHIN, read_frame(reader, MESSAGE_MAX)).await {
        return answer == empty();
    }
    // It took this phone's access away, which closed the connection before its
    // answer got here.
    matches!(
        timeout(CLOSE_WITHIN, connection.closed()).await,
        Ok(CloseReason::Peer(
            ErrorCode::GrantRevoked | ErrorCode::NotPaired | ErrorCode::SignedOut
        ))
    )
}
