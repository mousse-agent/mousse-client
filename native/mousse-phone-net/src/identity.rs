use std::{
    collections::BTreeSet,
    path::Path,
    sync::{Arc, Mutex, Weak},
    time::{SystemTime, UNIX_EPOCH},
};

use mousse_net_core::{
    identity::{IdentityRecord, IdentitySigner, PublicKey, RawSignature, SignerError},
    session_cert::{self, CertError, SessionCertificate, ValidityWindow},
    time::UnixTime,
};
use mousse_net_io::{
    peer_state::{EndName, PeerStateRecord, PeerStateStore, Sources, UnpairEffects},
    pipe::AddrPolicy,
    rng::os_rng,
    DirectRecordStore,
};
use mousse_plus_client::account_client::AccountClient;

use crate::{
    account::PhoneAccount,
    notices::{NoticeKind, Notices},
    session_routes::{now_secs, Known},
    PairingError,
};

#[derive(Debug, uniffi::Error)]
pub enum IdentityError {
    PlatformKey,
    InvalidPublicKey,
    SigningFailed,
    InvalidCertificate,
    WrongIdentity,
    Storage,
    Clock,
}

impl std::fmt::Display for IdentityError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for IdentityError {}

/// The native key stays in the platform store. Rust supplies only engine-built
/// identity records and receives strict DER ECDSA-P256/SHA-256 signatures.
#[uniffi::export(callback_interface)]
pub trait PlatformIdentitySigner: Send + Sync {
    fn public_key_sec1(&self) -> Result<Vec<u8>, IdentityError>;
    fn sign_der(&self, record: Vec<u8>) -> Result<Vec<u8>, IdentityError>;
}

pub struct MobileSigner {
    public_key: PublicKey,
    platform: Box<dyn PlatformIdentitySigner>,
}

impl IdentitySigner for MobileSigner {
    fn public_key(&self) -> PublicKey {
        self.public_key
    }

    fn sign(&self, record: &IdentityRecord) -> Result<RawSignature, SignerError> {
        let der = self
            .platform
            .sign_der(record.as_bytes().to_vec())
            .map_err(|_| SignerError("platform signing failed".into()))?;
        RawSignature::from_der(&der).map_err(|e| SignerError(e.to_string()))
    }
}

/// Caller state rooted in a private, non-backed-up app directory.
pub struct MobileIdentity {
    signer: Arc<MobileSigner>,
    /// All this phone knows of a computer: one record each, whatever links it.
    peers: PeerStateStore,
    relay: Arc<crate::routes::RelayState>,
    direct: DirectRecordStore,
    enrollments: crate::enrollments::Enrollments,
    notices: Notices,
    ending: crate::ending::State,
    /// The Mousse ID this phone is signed in to, while Plus is open.
    account: Mutex<Weak<PhoneAccount>>,
    pub(crate) sandbox: std::path::PathBuf,
    sessions: Mutex<Weak<crate::MobileSessions>>,
}

impl MobileIdentity {
    pub(crate) fn signer(&self) -> mousse_net_io::SharedSigner {
        self.signer.clone()
    }
    pub(crate) fn remember_sessions(&self, sessions: &Arc<crate::MobileSessions>) {
        *self.sessions.lock().unwrap() = Arc::downgrade(sessions);
    }

    pub(crate) fn peers_changed(&self) {
        let sessions = self.sessions.lock().unwrap().upgrade();
        if let Some(sessions) = sessions {
            let _ = sessions.peers_changed();
        }
    }

    pub(crate) fn relay(&self) -> &Arc<crate::routes::RelayState> {
        &self.relay
    }

    pub fn peers(&self) -> &PeerStateStore {
        &self.peers
    }

    pub(crate) fn notices(&self) -> &Notices {
        &self.notices
    }

    pub(crate) fn ending(&self) -> &crate::ending::State {
        &self.ending
    }

    pub(crate) fn use_account(&self, account: &Arc<PhoneAccount>) {
        *self.account.lock().unwrap() = Arc::downgrade(account);
    }

    pub(crate) fn account(&self) -> Option<Arc<PhoneAccount>> {
        self.account.lock().unwrap().upgrade()
    }

    pub(crate) fn account_client(&self) -> Option<Arc<AccountClient>> {
        self.account().map(|account| account.client().clone())
    }

    /// The computers this phone has, each once.
    pub(crate) fn computers(&self) -> Result<Vec<Known>, PairingError> {
        Ok(self
            .peers
            .load()?
            .iter()
            .filter(|record| record.is_listed())
            .map(Known::of)
            .collect())
    }

    pub(crate) fn known(&self, computer: &str) -> Option<Known> {
        let record = self.peers.get(computer).ok()??;
        record.is_listed().then(|| Known::of(&record))
    }

    /// Bring the computers in line with the Mousse ID: `listed` are the ones
    /// it links now, with their names; `None` when that is not known. One it
    /// links no more keeps what a pairing gave it, or goes. Then the person
    /// hears of it, unless this phone did it itself (`quiet`). One that was
    /// removed on this phone stays away, whoever names it, until it is paired
    /// again or this phone signs out ([`Self::leave_account`]).
    pub(crate) fn settle_account(
        &self,
        listed: Option<&[(String, String)]>,
        quiet: bool,
    ) -> Result<(), PairingError> {
        self.settle(listed, quiet, true)
    }

    /// This phone is on no Mousse ID: only pairings stay. What it removed is
    /// forgotten too, so the next sign-in starts from the whole list.
    pub(crate) fn leave_account(&self) -> Result<(), PairingError> {
        self.settle(Some(&[]), true, false)
    }

    fn settle(
        &self,
        listed: Option<&[(String, String)]>,
        quiet: bool,
        keep_removed: bool,
    ) -> Result<(), PairingError> {
        let (before, after) = {
            let held = self.peers.lock()?;
            let before = held.load()?;
            let removed: BTreeSet<String> = before
                .iter()
                .filter(|record| record.blocked && keep_removed)
                .map(|record| record.identity.clone())
                .collect();
            let mut account = listed.unwrap_or_default().to_vec();
            account.retain(|(identity, _)| !removed.contains(identity));
            let mut after = held.settle(&Sources {
                grants: Vec::new(),
                account,
                account_known: listed.is_some(),
                denied: removed,
                now: now_secs(),
            })?;
            // The name a pairing gave stays; one from the Mousse ID follows it.
            for (identity, name) in listed.unwrap_or_default() {
                if let Some(record) = after
                    .iter_mut()
                    .find(|r| r.identity == *identity && r.account && !r.is_paired())
                {
                    if record.name.as_deref() != Some(name) {
                        *record = held.edit(identity, |r| {
                            r.name = Some(name.clone());
                            Ok(())
                        })?;
                    }
                }
            }
            (before, after)
        };
        if before == after {
            return Ok(());
        }
        for old in before.iter().filter(|r| r.account && r.is_listed()) {
            let now = after.iter().find(|r| r.identity == old.identity);
            if now.is_some_and(PeerStateRecord::is_listed) {
                continue;
            }
            if !quiet {
                let _ = self.notices.say(
                    NoticeKind::OffAccount,
                    Some(&old.identity),
                    old.shown_name(),
                );
            }
            self.forget_files(&old.identity);
        }
        self.peers_changed();
        Ok(())
    }

    /// Finish a removal that is written down. What it leaves to tell the
    /// computer stays, with what calling it once more takes.
    pub(crate) fn finish_end(&self, computer: &str) -> Result<(), PairingError> {
        struct Nothing;
        // This phone lets nobody in: there is no grant and no denial, and its
        // sessions follow the record.
        impl UnpairEffects for Nothing {
            fn void_joins_and_completions(
                &mut self,
                _: &mousse_net_io::peer_state::PeerStateLock<'_>,
                _: &str,
                _: u64,
            ) -> Result<(), String> {
                Ok(())
            }
            fn close_connections(
                &mut self,
                _: &mousse_net_io::peer_state::PeerStateLock<'_>,
                _: &str,
                _: Option<u64>,
                _: bool,
            ) -> Result<(), String> {
                Ok(())
            }
            fn revoke_grant(
                &mut self,
                _: &mousse_net_io::peer_state::PeerStateLock<'_>,
                _: &str,
                _: Option<u64>,
            ) -> Result<(), String> {
                Ok(())
            }
            fn write_denial(
                &mut self,
                _: &mousse_net_io::peer_state::PeerStateLock<'_>,
                _: &str,
            ) -> Result<(), String> {
                Ok(())
            }
        }
        self.peers
            .replay_unpair(computer, &mut Nothing)
            .map_err(|_| PairingError::Storage)?;
        let _ = self.enrollments.forget(computer);
        self.forget_files(computer);
        Ok(())
    }

    /// The relay credentials and manifest of a computer nothing links any
    /// more go, once there is nothing left to tell it.
    pub(crate) fn forget_files(&self, computer: &str) {
        let Ok(record) = self.peers.get(computer) else {
            return;
        };
        if record.is_some_and(|r| r.is_linked() || r.ended.is_some() || r.unpair_intent.is_some()) {
            return;
        }
        if let Ok(pin) = mousse_net_io::store::identity_from_hex(computer) {
            let _ = self.relay.forget(&pin);
        }
    }

    /// The computer knows of the end `end`: nothing of it is kept.
    pub(crate) fn end_known(&self, computer: &str, end: &EndName) -> Result<(), PairingError> {
        self.peers.lock()?.end_known(computer, end)?;
        self.forget_files(computer);
        Ok(())
    }

    pub fn direct_records(&self) -> &DirectRecordStore {
        &self.direct
    }

    pub fn issue_session(&self, now: UnixTime) -> Result<SessionCertificate, IdentityError> {
        let window = ValidityWindow::starting_at(now, 3600).map_err(|_| IdentityError::Clock)?;
        let cert =
            session_cert::issue(self.signer.as_ref(), &mut os_rng(), window).map_err(|error| {
                match error {
                    session_cert::IssueError::Signer(_) => IdentityError::SigningFailed,
                    session_cert::IssueError::Cert(_) => IdentityError::InvalidCertificate,
                }
            })?;
        verify(cert.der(), now, &self.signer.public_key)?;
        Ok(cert)
    }
}

fn verify(der: &[u8], now: UnixTime, pin: &PublicKey) -> Result<(), IdentityError> {
    session_cert::verify(der, now, Some(pin))
        .map(|_| ())
        .map_err(|error| match error {
            CertError::PinMismatch => IdentityError::WrongIdentity,
            _ => IdentityError::InvalidCertificate,
        })
}

impl MobileIdentity {
    pub fn new(
        platform: Box<dyn PlatformIdentitySigner>,
        sandbox: String,
    ) -> Result<Arc<Self>, IdentityError> {
        let public_key = PublicKey::from_sec1(&platform.public_key_sec1()?)
            .map_err(|_| IdentityError::InvalidPublicKey)?;
        let dir = Path::new(&sandbox);
        if !dir.is_absolute() || !dir.is_dir() {
            return Err(IdentityError::Storage);
        }
        let notices = Notices::in_dir(dir);
        crate::old_files::clear(dir, &notices).map_err(|_| IdentityError::Storage)?;
        Ok(Arc::new(Self {
            signer: Arc::new(MobileSigner {
                public_key,
                platform,
            }),
            peers: PeerStateStore::in_dir(dir),
            // Only a debug build's malformed test class map fails: then the strict policy.
            relay: Arc::new(crate::routes::RelayState::new(
                dir,
                AddrPolicy::for_build().unwrap_or_else(|_| AddrPolicy::release()),
            )),
            direct: DirectRecordStore::in_dir(dir),
            enrollments: crate::enrollments::Enrollments::in_dir(dir),
            notices,
            ending: crate::ending::State::default(),
            account: Mutex::new(Weak::new()),
            sandbox: dir.into(),
            sessions: Mutex::new(Weak::new()),
        }))
    }

    /// This phone's endpoint as computers name it: the hex of its 65-byte public key.
    pub fn endpoint(&self) -> String {
        mousse_net_io::store::hex(self.signer.public_key.as_bytes())
    }

    pub(crate) fn enrollments(&self) -> &crate::enrollments::Enrollments {
        &self.enrollments
    }

    pub(crate) fn short_fingerprint(&self) -> String {
        mousse_net_io::store::hex(&self.signer.public_key().fingerprint()[..3])
    }

    pub fn fingerprint(&self) -> String {
        self.signer
            .public_key
            .fingerprint()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// Exercise the full certificate path without opening a connection.
    pub fn check_session(&self) -> Result<(), IdentityError> {
        self.issue_session(system_time()?).map(|_| ())
    }

    /// Verify a newly issued certificate against a supplied peer pin.
    pub fn check_session_pin(&self, expected_sec1: Vec<u8>) -> Result<(), IdentityError> {
        let pin =
            PublicKey::from_sec1(&expected_sec1).map_err(|_| IdentityError::InvalidPublicKey)?;
        let now = system_time()?;
        verify(self.issue_session(now)?.der(), now, &pin)
    }
}

fn system_time() -> Result<UnixTime, IdentityError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| UnixTime(duration.as_secs()))
        .map_err(|_| IdentityError::Clock)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use mousse_net_core::{
        identity::SoftwareKey,
        pairing::{DirectAddress, DirectLedger, DirectLookup},
    };
    use mousse_net_io::{rng::random_bytes, store::hex, DirectRecords};

    struct DerSigner {
        public: PublicKey,
        signing: SoftwareKey,
    }

    impl PlatformIdentitySigner for DerSigner {
        fn public_key_sec1(&self) -> Result<Vec<u8>, IdentityError> {
            Ok(self.public.as_bytes().to_vec())
        }

        fn sign_der(&self, record: Vec<u8>) -> Result<Vec<u8>, IdentityError> {
            Ok(self.signing.sign_raw(&record).to_der())
        }
    }

    /// A throwaway app directory, removed when dropped.
    pub(crate) struct Sandbox(pub(crate) std::path::PathBuf);

    impl Sandbox {
        pub(crate) fn new() -> Self {
            let path = std::env::temp_dir().join(hex(&random_bytes::<16>()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }

        pub(crate) fn open(&self, public: PublicKey, signing: SoftwareKey) -> Arc<MobileIdentity> {
            MobileIdentity::new(
                Box::new(DerSigner { public, signing }),
                self.0.to_str().unwrap().into(),
            )
            .unwrap()
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn der_signer_must_hold_the_advertised_key() {
        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let pin = key.public_key();
        let other = SoftwareKey::generate(&mut os_rng());
        let now = UnixTime(1_800_000_000);
        let cert = sandbox.open(pin, key).issue_session(now).unwrap();
        assert!(session_cert::verify(cert.der(), now, Some(&pin)).is_ok());
        assert_eq!(
            session_cert::verify(cert.der(), now, Some(&other.public_key())),
            Err(CertError::PinMismatch)
        );
        assert!(matches!(
            sandbox.open(pin, other).issue_session(now),
            Err(IdentityError::InvalidCertificate)
        ));
    }

    /// Keep a pairing with `pin` as one that offered `routes` and went over
    /// `over` does. Returns the computer's identity.
    pub(crate) fn pair(
        phone: &MobileIdentity,
        pin: &PublicKey,
        routes: &[&str],
        over: &str,
    ) -> String {
        let computer = hex(pin.as_bytes());
        let routes: Vec<String> = routes.iter().map(|r| (*r).to_owned()).collect();
        crate::pairing::keep_pairing(
            phone,
            &crate::pairing::Paired {
                identity: computer.clone(),
                name: "Studio".into(),
            },
            "owner",
            mousse_net_io::peer_state::RouteSource::Ticket,
            &routes,
            over,
        )
        .unwrap();
        computer
    }

    /// A relay a computer is registered on, as its hint and as its manifest
    /// names it.
    fn relay_at(host: &str, handle: u8) -> mousse_net_core::manifest::ManifestRoute {
        mousse_net_core::manifest::ManifestRoute {
            relay_key: SoftwareKey::generate(&mut os_rng()).public_key(),
            endpoints: vec![mousse_net_core::relay_endpoint::RelayEndpoint::parse(host).unwrap()],
            handle: [handle; 32],
            region: String::new(),
        }
    }

    const TUNNEL: &str = "wss://studio.example.test:443/phone/mousse-net/1";

    #[test]
    fn every_route_of_a_pairing_is_used_and_one_turned_off_stays_off_after_a_restart() {
        use crate::session_routes::{edit, RouteEdit};

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let custom = "tcp://192.0.2.10:47100";
        let phone = sandbox.open(key.public_key(), key.clone());
        let computer = pair(&phone, &pin, &[TUNNEL, custom], TUNNEL);
        let known = phone.known(&computer).unwrap();
        assert_eq!(known.routes.len(), 2, "{:?}", known.routes);
        let row = known.listed.iter().find(|r| r.kind == "tunnel").unwrap();
        let id = row.id.clone();
        edit(&phone, &computer, &id, RouteEdit::Disable).unwrap();
        drop(phone);

        let phone = sandbox.open(key.public_key(), key);
        let known = phone.known(&computer).unwrap();
        assert!(known.listed.iter().any(|r| r.id == id && !r.enabled));
        assert_eq!(known.routes, [custom]);
        assert!(crate::session_routes::blocked(TUNNEL, &known.blocked));
        edit(&phone, &computer, &id, RouteEdit::Enable).unwrap();
        let known = phone.known(&computer).unwrap();
        assert!(known.listed.iter().all(|r| r.enabled));
        assert_eq!(known.routes.len(), 2);
    }

    #[test]
    fn a_typed_address_is_kept_turned_off_removed_and_added_again() {
        use crate::session_routes::{add, edit, AddRouteKind, RouteEdit};

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let phone = sandbox.open(key.public_key(), key.clone());
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let computer = pair(&phone, &pin, &[], "");
        assert!(add(&phone, &computer, AddRouteKind::Quic, "")
            .unwrap_err()
            .contains("needs a relay"));
        let typed = || {
            add(
                &phone,
                &computer,
                AddRouteKind::Address,
                "studio.example:47100",
            )
        };
        typed().unwrap();

        let reopened = sandbox.open(key.public_key(), key);
        let row = reopened.known(&computer).unwrap().listed.remove(0);
        assert!(row.enabled);
        assert_eq!(row.host, "studio.example:47100");
        edit(&reopened, &computer, &row.id, RouteEdit::Disable).unwrap();
        assert!(!reopened.known(&computer).unwrap().listed[0].enabled);
        edit(&reopened, &computer, &row.id, RouteEdit::Remove).unwrap();
        assert!(reopened.known(&computer).unwrap().listed.is_empty());
        typed().unwrap();
        assert!(phone.known(&computer).unwrap().listed[0].enabled);
    }

    /// Direct QUIC comes with any relay in use, and is a way like the others:
    /// turned off, it stays off until it is turned on.
    #[test]
    fn direct_quic_comes_with_a_relay_and_goes_with_it() {
        use crate::session_routes::{add, automatic_id, edit, route_id, AddRouteKind, RouteEdit};
        use mousse_net_core::route_select::Way;

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let phone = sandbox.open(key.public_key(), key);
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let relay = relay_at("relay.example:443", 3).routes()[0].to_hint();
        let computer = pair(&phone, &pin, &[&relay], "");
        let id = route_id(&relay);
        let ways = || phone.known(&computer).unwrap().usable_ways();

        assert_eq!(ways(), [Way::Lan, Way::Quic, Way::Relay]);
        edit(
            &phone,
            &computer,
            &automatic_id(Way::Quic),
            RouteEdit::Disable,
        )
        .unwrap();
        assert_eq!(ways(), [Way::Lan, Way::Relay]);
        add(&phone, &computer, AddRouteKind::Quic, "").unwrap();
        assert_eq!(ways(), [Way::Lan, Way::Quic, Way::Relay]);
        assert!(add(&phone, &computer, AddRouteKind::Quic, "")
            .unwrap_err()
            .contains("already on"));

        edit(&phone, &computer, &id, RouteEdit::Disable).unwrap();
        assert_eq!(ways(), [Way::Lan]);
        assert!(add(&phone, &computer, AddRouteKind::Quic, "")
            .unwrap_err()
            .contains("needs a relay"));
        add(&phone, &computer, AddRouteKind::Relay, &relay).unwrap();
        assert_eq!(ways(), [Way::Lan, Way::Quic, Way::Relay]);
        edit(&phone, &computer, &id, RouteEdit::Remove).unwrap();
        assert_eq!(ways(), [Way::Lan]);
    }

    #[test]
    fn a_removed_relay_stays_out_after_a_new_manifest_and_a_new_pairing() {
        use crate::{
            routes::RelayState,
            session_routes::{edit, route_id, RouteEdit},
        };
        use mousse_net_core::{
            identity::{IdentityRecord, IdentitySigner},
            manifest::{Manifest, ManifestRoute},
        };

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let phone = sandbox.open(key.public_key(), key.clone());
        let host = SoftwareKey::generate(&mut os_rng());
        let pin = host.public_key();
        let relay = relay_at("relay.example:443", 3);
        let hint = relay.routes()[0].to_hint();
        let computer = pair(&phone, &pin, &[&hint, TUNNEL], &hint);
        let keep_manifest = |phone: &MobileIdentity, sequence, route: ManifestRoute| {
            let record = IdentityRecord::manifest(&Manifest {
                host: pin,
                sequence,
                issued_at: 10,
                expires_at: 20,
                routes: vec![route],
            })
            .unwrap();
            let envelope = Manifest::seal(&record, host.sign(&record).unwrap());
            phone.relay().keep_manifest(&pin, &envelope.encode());
        };
        let dials = |phone: &MobileIdentity| {
            let known = phone.known(&computer).unwrap();
            let hints = RelayState::ticket_routes(&known.routes);
            let dials = phone.relay().dial_routes(&pin, hints, None, &known.blocked);
            dials.unwrap().len()
        };
        phone.relay().make_key(&pin);
        keep_manifest(&phone, 1, relay.clone());
        assert_eq!(dials(&phone), 1);
        let id = route_id(&hint);
        edit(&phone, &computer, &id, RouteEdit::Disable).unwrap();
        let phone = sandbox.open(key.public_key(), key.clone());
        assert_eq!(dials(&phone), 0);
        edit(&phone, &computer, &id, RouteEdit::Remove).unwrap();

        // A fresh signature and a rotated handle still cannot authorize a dial.
        let mut rotated = relay;
        rotated.handle = [4; 32];
        keep_manifest(&phone, 2, rotated);
        let phone = sandbox.open(key.public_key(), key);
        let known = phone.known(&computer).unwrap();
        assert_eq!(known.listed.len(), 1);
        assert_eq!(known.listed[0].kind, "tunnel");
        assert_eq!(known.last_route, None);
        assert_eq!(dials(&phone), 0);

        // A new pairing that offers the relay again and went another way
        // cannot bring it back. One that went over it does.
        pair(&phone, &pin, &[&hint, TUNNEL], TUNNEL);
        assert_eq!(dials(&phone), 0);
        pair(&phone, &pin, &[&hint, TUNNEL], &hint);
        assert_eq!(dials(&phone), 1);
    }

    #[test]
    fn sandbox_keeps_peer_pin_and_direct_attempts_across_reopen() {
        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let lookup = DirectLookup::from_canonical("K7QM").unwrap();
        let address = DirectAddress::parse("192.0.2.1:443").unwrap();
        let ledger = DirectLedger {
            lookup: lookup.clone(),
            attempts_left: 2,
            first_debit: UnixTime(1_800_000_000),
        };
        {
            let identity = sandbox.open(key.public_key(), key.clone());
            pair(&identity, &pin, &[], "");
            let records = identity.direct_records();
            let _hold = records.hold(&lookup).unwrap().unwrap();
            records.swap_ledger(None, &ledger).unwrap();
        }
        let identity = sandbox.open(key.public_key(), key);
        assert_eq!(identity.peers().load().unwrap()[0].pin().unwrap(), pin);
        let records = identity.direct_records();
        let _hold = records.hold(&lookup).unwrap().unwrap();
        assert_eq!(
            records.load(&lookup, &address).unwrap().0,
            Some(ledger.clone())
        );
        assert!(records.swap_ledger(None, &ledger).is_err());
        let empty = Sandbox::new();
        let other = SoftwareKey::generate(&mut os_rng());
        let isolated = empty.open(other.public_key(), other);
        assert!(isolated.peers().load().unwrap().is_empty());
        assert_eq!(
            isolated.direct_records().load(&lookup, &address).unwrap(),
            (None, None)
        );
    }
}
