use std::{
    path::Path,
    sync::{Arc, Mutex, Weak},
    time::{SystemTime, UNIX_EPOCH},
};

use mousse_net_core::{
    identity::{IdentityRecord, IdentitySigner, PublicKey, RawSignature, SignerError},
    session_cert::{self, CertError, SessionCertificate, ValidityWindow},
    time::UnixTime,
};
use mousse_net_io::{pipe::AddrPolicy, rng::os_rng, store::PeerStore, DirectRecordStore};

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
    peers: PeerStore,
    relay: Arc<crate::routes::RelayState>,
    direct: DirectRecordStore,
    enrollments: crate::enrollments::Enrollments,
    #[allow(dead_code)]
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

    pub fn peers(&self) -> &PeerStore {
        &self.peers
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
        Ok(Arc::new(Self {
            signer: Arc::new(MobileSigner {
                public_key,
                platform,
            }),
            peers: PeerStore::in_dir(dir),
            // Only a debug build's malformed test class map fails: then the strict policy.
            relay: Arc::new(crate::routes::RelayState::new(
                dir,
                AddrPolicy::for_build().unwrap_or_else(|_| AddrPolicy::release()),
            )),
            direct: DirectRecordStore::in_dir(dir),
            enrollments: crate::enrollments::Enrollments::in_dir(dir),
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
    use mousse_net_io::{
        rng::random_bytes,
        store::{hex, PeerRecord},
        DirectRecords,
    };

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

    #[test]
    fn disabled_route_is_listed_and_excluded_after_restart() {
        use crate::session_routes::{configured, edit, RouteEdit};

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let tunnel = "wss://studio.example.test:443/phone/mousse-net/1".to_owned();
        let custom = "tcp://192.0.2.10:47100".to_owned();
        let peer = PeerRecord {
            name: "Studio".into(),
            identity: hex(pin.as_bytes()),
            role: "owner".into(),
            routes: vec![tunnel.clone(), custom.clone()],
            last_route: Some(tunnel.clone()),
            addresses: Vec::new(),
            offered: Vec::new(),
            paired_at: 1,
        };
        let id = {
            let phone = sandbox.open(key.public_key(), key.clone());
            phone.peers().upsert(peer.clone()).unwrap();
            let routes = configured(&phone, &mut peer.clone()).unwrap();
            let id = routes
                .listed
                .iter()
                .find(|route| route.kind == "tunnel")
                .unwrap()
                .id
                .clone();
            edit(&phone, &peer.identity, id.clone(), RouteEdit::Disable).unwrap();
            id
        };

        let phone = sandbox.open(key.public_key(), key);
        let mut available = phone.peers().load().unwrap().remove(0);
        let routes = configured(&phone, &mut available).unwrap();
        assert!(routes
            .listed
            .iter()
            .any(|route| route.id == id && !route.enabled));
        // A ticket's routes beyond the LAN wait for the person to add them.
        assert!(available.routes.is_empty());
        assert_eq!(available.last_route, None);
        edit(&phone, &peer.identity, id.clone(), RouteEdit::Enable).unwrap();
        let mut available = phone.peers().load().unwrap().remove(0);
        let listed = configured(&phone, &mut available).unwrap().listed;
        assert!(listed.iter().any(|route| route.id == id && route.enabled));
        assert!(listed
            .iter()
            .any(|route| route.host == "192.0.2.10:47100" && !route.enabled));
        assert_eq!(available.routes, [tunnel]);
        let _ = custom;
    }

    #[test]
    fn add_route_requires_a_relay_for_quic_and_keeps_manual_routes() {
        use crate::session_routes::{add, configured, edit, AddRouteKind, RouteEdit};

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let phone = sandbox.open(key.public_key(), key.clone());
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let peer = PeerRecord {
            name: "Studio".into(),
            identity: hex(pin.as_bytes()),
            role: "owner".into(),
            routes: Vec::new(),
            last_route: None,
            addresses: Vec::new(),
            offered: Vec::new(),
            paired_at: 1,
        };
        phone.peers().upsert(peer.clone()).unwrap();
        assert_eq!(
            add(&phone, &peer, false, AddRouteKind::Quic, "").unwrap_err(),
            "Direct QUIC needs a relay route to find public addresses; add a relay route too"
        );
        add(
            &phone,
            &peer,
            false,
            AddRouteKind::Address,
            "studio.example:47100",
        )
        .unwrap();

        let phone = sandbox.open(key.public_key(), key);
        let routes = configured(&phone, &mut peer.clone()).unwrap();
        let row = &routes.listed[0];
        assert!(row.enabled);
        assert_eq!(row.host, "studio.example:47100");
        edit(&phone, &peer.identity, row.id.clone(), RouteEdit::Disable).unwrap();
        let routes = configured(&phone, &mut peer.clone()).unwrap();
        assert!(!routes.listed[0].enabled);
        edit(&phone, &peer.identity, row.id.clone(), RouteEdit::Remove).unwrap();
        assert!(configured(&phone, &mut peer.clone())
            .unwrap()
            .listed
            .is_empty());
        add(
            &phone,
            &peer,
            false,
            AddRouteKind::Address,
            "studio.example:47100",
        )
        .unwrap();
        assert!(configured(&phone, &mut peer.clone()).unwrap().listed[0].enabled);
    }

    #[test]
    fn add_quic_requires_an_enabled_relay() {
        use crate::session_routes::{add, edit, route_id, AddRouteKind, RouteEdit};
        use mousse_net_core::{manifest::ManifestRoute, relay_endpoint::RelayEndpoint};

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let phone = sandbox.open(key.public_key(), key);
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let relay = ManifestRoute {
            relay_key: SoftwareKey::generate(&mut os_rng()).public_key(),
            endpoints: vec![RelayEndpoint::parse("relay.example:443").unwrap()],
            handle: [3; 32],
            region: String::new(),
        }
        .routes()[0]
            .to_hint();
        let mut peer = PeerRecord {
            name: "Studio".into(),
            identity: hex(pin.as_bytes()),
            role: "owner".into(),
            routes: vec![relay.clone()],
            last_route: None,
            addresses: Vec::new(),
            offered: Vec::new(),
            paired_at: 1,
        };
        phone.peers().upsert(peer.clone()).unwrap();
        let id = route_id(&relay);
        let add_quic = |peer: &PeerRecord| add(&phone, peer, false, AddRouteKind::Quic, "");
        let needs_relay =
            "Direct QUIC needs a relay route to find public addresses; add a relay route too";

        assert_eq!(add_quic(&peer).unwrap_err(), needs_relay);
        edit(&phone, &peer.identity, id.clone(), RouteEdit::Enable).unwrap();
        add_quic(&peer).unwrap();

        edit(&phone, &peer.identity, id.clone(), RouteEdit::Disable).unwrap();
        assert_eq!(add_quic(&peer).unwrap_err(), needs_relay);
        add(&phone, &peer, false, AddRouteKind::Relay, &relay).unwrap();
        add_quic(&peer).unwrap();

        edit(&phone, &peer.identity, id, RouteEdit::Remove).unwrap();
        assert_eq!(add_quic(&peer).unwrap_err(), needs_relay);

        let typed = ManifestRoute {
            relay_key: SoftwareKey::generate(&mut os_rng()).public_key(),
            endpoints: vec![RelayEndpoint::parse("typed.example:443").unwrap()],
            handle: [4; 32],
            region: String::new(),
        }
        .routes()[0]
            .to_hint();
        peer.addresses.push(typed);
        add_quic(&peer).unwrap();
    }

    /// A computer paired by invitation goes direct over any relay the person
    /// uses, with nothing added, and stays on the relay once they turn direct
    /// QUIC off or no relay is left.
    #[test]
    fn a_relay_in_use_brings_direct_quic_until_the_person_turns_it_off() {
        use crate::session_routes::{add, configured, edit, route_id, AddRouteKind, RouteEdit};
        use mousse_net_core::{
            manifest::ManifestRoute,
            relay_endpoint::RelayEndpoint,
            route_select::{Way, QUIC_ROUTE},
        };
        use mousse_net_io::pipe::AddrPolicy;

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let phone = sandbox.open(key.public_key(), key);
        let pin = SoftwareKey::generate(&mut os_rng()).public_key();
        let relay = ManifestRoute {
            relay_key: SoftwareKey::generate(&mut os_rng()).public_key(),
            endpoints: vec![RelayEndpoint::parse("relay.example:443").unwrap()],
            handle: [3; 32],
            region: String::new(),
        }
        .routes()[0]
            .to_hint();
        let peer = PeerRecord {
            name: "Studio".into(),
            identity: hex(pin.as_bytes()),
            role: "work".into(),
            routes: vec![relay.clone()],
            last_route: None,
            addresses: Vec::new(),
            offered: Vec::new(),
            paired_at: 1,
        };
        phone.peers().upsert(peer.clone()).unwrap();
        let ways = |plus| {
            let mut record = phone.peers().load().unwrap().remove(0);
            let routes = configured(&phone, &mut record).unwrap();
            crate::session::ways_for(plus, &record, &routes.blocked, &AddrPolicy::release())
        };
        let quic_row = || {
            let routes = configured(&phone, &mut peer.clone()).unwrap();
            let row = routes.listed.into_iter().find(|route| route.kind == "quic");
            row.map(|route| route.enabled)
        };
        let change = |id: &str, to| edit(&phone, &peer.identity, id.into(), to).unwrap();
        let (relay_id, quic_id) = (route_id(&relay), route_id(QUIC_ROUTE));

        // The ticket's relay waits for the person, and direct QUIC with it.
        assert_eq!((ways(false), quic_row()), (vec![Way::Lan], None));

        change(&relay_id, RouteEdit::Enable);
        let direct = [Way::Lan, Way::Quic, Way::Relay];
        assert_eq!((ways(false), quic_row()), (direct.to_vec(), Some(true)));

        // Off stays off, on an account computer too, until it is on again.
        change(&quic_id, RouteEdit::Disable);
        let relayed = vec![Way::Lan, Way::Relay];
        assert_eq!((ways(false), quic_row()), (relayed.clone(), Some(false)));
        assert_eq!(ways(true), relayed);
        change(&quic_id, RouteEdit::Enable);
        assert_eq!(ways(false), direct);

        // So does removed, until it is added again.
        change(&quic_id, RouteEdit::Remove);
        assert_eq!((ways(false), quic_row()), (relayed.clone(), None));
        assert_eq!(ways(true), relayed);
        for plus in [false, true] {
            add(&phone, &peer, plus, AddRouteKind::Quic, "").unwrap();
            assert_eq!((ways(plus), quic_row()), (direct.to_vec(), Some(true)));
            change(&quic_id, RouteEdit::Remove);
        }
    }

    #[test]
    fn removed_relay_stays_out_of_reconnect_after_a_new_host_manifest() {
        use crate::{
            routes::RelayState,
            session_routes::{configured, edit, RouteEdit},
        };
        use mousse_net_core::{
            identity::{IdentityRecord, IdentitySigner},
            manifest::{Manifest, ManifestRoute},
            relay_endpoint::RelayEndpoint,
        };

        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let phone = sandbox.open(key.public_key(), key.clone());
        let host = SoftwareKey::generate(&mut os_rng());
        let pin = host.public_key();
        let relay = ManifestRoute {
            relay_key: SoftwareKey::generate(&mut os_rng()).public_key(),
            endpoints: vec![RelayEndpoint::parse("relay.example:443").unwrap()],
            handle: [3; 32],
            region: String::new(),
        };
        let relay_hint = relay.routes()[0].to_hint();
        let tunnel = "wss://studio.example.test:443/phone/mousse-net/1".to_owned();
        let mut peer = PeerRecord {
            name: "Studio".into(),
            identity: hex(pin.as_bytes()),
            role: "owner".into(),
            routes: vec![relay_hint.clone(), tunnel.clone()],
            last_route: Some(relay_hint.clone()),
            addresses: vec![relay_hint],
            offered: Vec::new(),
            paired_at: 1,
        };
        phone.peers().upsert(peer.clone()).unwrap();
        let keep_manifest = |sequence, route: ManifestRoute| {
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

        // The first advertisement must leave the explicitly saved relay editable.
        keep_manifest(1, relay.clone());
        let id = configured(&phone, &mut peer.clone())
            .unwrap()
            .listed
            .into_iter()
            .find(|route| route.kind == "relay")
            .unwrap()
            .id;
        edit(&phone, &peer.identity, id.clone(), RouteEdit::Disable).unwrap();
        let reopened = sandbox.open(key.public_key(), key.clone());
        let mut available = reopened.peers().load().unwrap().remove(0);
        let disabled = configured(&reopened, &mut available).unwrap();
        assert!(disabled
            .listed
            .iter()
            .any(|route| route.id == id && !route.enabled));
        assert!(reopened
            .relay()
            .dial_routes(
                &pin,
                RelayState::ticket_routes(&available.routes),
                None,
                &disabled.blocked,
            )
            .unwrap()
            .is_empty());

        edit(&phone, &peer.identity, id, RouteEdit::Remove).unwrap();

        // A fresh signature and a rotated handle still cannot authorize a dial.
        let mut rotated = relay;
        rotated.handle = [4; 32];
        keep_manifest(2, rotated);
        let phone = sandbox.open(key.public_key(), key);
        let mut available = phone.peers().load().unwrap().remove(0);
        let configured = configured(&phone, &mut available).unwrap();
        assert_eq!(configured.listed.len(), 1);
        assert_eq!(configured.listed[0].kind, "tunnel");
        // Listed, but a ticket's tunnel waits for the person to add it.
        assert!(available.routes.is_empty());
        let _ = tunnel;
        assert!(available.addresses.is_empty());
        assert!(crate::session_routes::kept_addresses(&phone, &peer)
            .unwrap()
            .is_empty());
        assert_eq!(available.last_route, None);
        let dials = phone
            .relay()
            .dial_routes(
                &pin,
                RelayState::ticket_routes(&available.routes),
                None,
                &configured.blocked,
            )
            .unwrap();
        assert!(dials.is_empty());

        // A new pairing of the same computer, offering the relay again, still
        // cannot bring it back: removed stays removed.
        peer.paired_at += 1;
        phone.peers().upsert(peer.clone()).unwrap();
        let again = crate::session_routes::configured(&phone, &mut peer).unwrap();
        assert!(again.listed.iter().all(|route| route.kind != "relay"));
        assert!(peer.routes.iter().all(|hint| !hint.starts_with("relay")));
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
            identity
                .peers()
                .upsert(PeerRecord {
                    name: "Desktop".into(),
                    identity: hex(pin.as_bytes()),
                    role: "admin".into(),
                    routes: Vec::new(),
                    last_route: None,
                    addresses: Vec::new(),
                    offered: Vec::new(),
                    paired_at: ledger.first_debit.0,
                })
                .unwrap();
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
