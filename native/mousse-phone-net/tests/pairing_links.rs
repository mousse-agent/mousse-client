//! An in-person pairing link that did not come from the in-app scanner, through
//! the engine's own entry points (wire 10.1): it pairs only once the app sends
//! the host's short device id the person compared, and never with another id
//! or none.

use std::sync::Arc;

use mousse_net_core::{
    identity::SoftwareKey,
    pairing::{InvitationId, InvitationKind, Ticket, TicketSecret, TICKET_VERSION},
    UnixTime,
};
use mousse_net_io::{
    rng::os_rng,
    store::{hex, short_id},
};
use mousse_phone_net::{
    EngineComputersChanged, EngineError, IdentityError, PairingUpdate, PhoneNetEngine,
    PhoneNetEvents, PlatformIdentitySigner,
};

struct Signer(SoftwareKey);

impl PlatformIdentitySigner for Signer {
    fn public_key_sec1(&self) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.public_key().as_bytes().to_vec())
    }
    fn sign_der(&self, record: Vec<u8>) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.sign_raw(&record).to_der())
    }
}

struct NoEvents;

impl PhoneNetEvents for NoEvents {
    fn computers_changed(&self, _event: EngineComputersChanged) {}
    fn pairing_update(&self, _event: PairingUpdate) {}
}

fn engine() -> (Arc<PhoneNetEngine>, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!(
        "mousse-phone-pairing-links-{}",
        hex(&mousse_net_io::rng::random_bytes::<6>())
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let engine = PhoneNetEngine::new(
        Box::new(Signer(SoftwareKey::generate(&mut os_rng()))),
        dir.to_str().unwrap().into(),
        "phone".into(),
        "http://localhost".into(),
        Box::new(NoEvents),
    )
    .unwrap();
    (engine, dir)
}

/// A desktop-style link (`mousse://pair?n=…#ticket`) and its host's short id.
fn link(kind: InvitationKind) -> (String, String) {
    let host = SoftwareKey::generate(&mut os_rng()).public_key();
    let ticket = Ticket {
        version: TICKET_VERSION,
        kind,
        host_identity: host,
        invitation: InvitationId([7; 16]),
        secret: TicketSecret::from_bytes([9; 16]),
        expires_at: UnixTime(u64::MAX / 2),
        routes: vec!["tcp://192.0.2.1:47100".into()],
    };
    (
        format!("mousse://pair?n=Studio#{}", ticket.to_fragment()),
        short_id(&host),
    )
}

fn refused(result: Result<String, EngineError>) -> String {
    match result {
        Err(EngineError::Pairing { code }) => code,
        other => panic!("expected a refusal before dialling, got {other:?}"),
    }
}

#[test]
fn a_pasted_in_person_link_pairs_only_with_its_hosts_id_confirmed() {
    let (engine, dir) = engine();
    let (raw, id) = link(InvitationKind::InPerson);

    // The app reads the host's id from the link to show the person.
    assert_eq!(
        engine
            .parse_pairing_input(raw.clone())
            .host_device
            .as_deref(),
        Some(id.as_str())
    );

    // Not confirmed, or confirmed against another computer: refused before dialling.
    assert_eq!(
        refused(engine.start_pairing(raw.clone(), None, None, false, None)),
        "scan_in_app"
    );
    let (_, other) = link(InvitationKind::InPerson);
    assert_eq!(
        refused(engine.start_pairing(raw.clone(), None, None, false, Some(other))),
        "scan_in_app"
    );

    // Confirmed as the computer shows it (grouped, capitals): the pairing starts.
    let shown = id
        .to_uppercase()
        .as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect::<Vec<_>>()
        .join(" ");
    let attempt = engine
        .start_pairing(raw, None, None, false, Some(shown))
        .expect("a confirmed link starts pairing");
    engine.cancel_pairing(attempt);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_send_link_has_no_id_to_confirm_and_pairs_as_before() {
    let (engine, dir) = engine();
    let (raw, _) = link(InvitationKind::SendLink);
    assert_eq!(engine.parse_pairing_input(raw.clone()).host_device, None);
    let attempt = engine
        .start_pairing(raw, None, None, false, None)
        .expect("a send link starts pairing and asks for its code");
    engine.cancel_pairing(attempt);
    std::fs::remove_dir_all(dir).ok();
}
