//! What this phone knows of one computer, read from the shared store
//! (`peers.json`, [`PeerStateStore`](mousse_net_io::PeerStateStore)), and the
//! person's changes to its routes. Nothing is kept beside that store.

use crate::{MobileIdentity, PairingError};
use mousse_net_core::{
    identity::PublicKey,
    relay_endpoint::RelayRoute,
    route_select::{allowed, Link, Way, WaySet, QUIC_ROUTE},
};
use mousse_net_io::{
    peer_state::{
        AddRouteRequest, PeerStateError, PeerStateRecord, RouteError, RouteSource, RouteStatus,
    },
    pipe::{AddrPolicy, LocalRoute},
    route_way,
    store::{hex, identity_from_hex},
    NetError,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AlternateRoute {
    pub id: String,
    pub kind: &'static str,
    pub host: String,
    pub enabled: bool,
    pub cost: u16,
    pub automatic: bool,
    pub active: bool,
    /// Why it did not work the last time, in plain words.
    pub failure: Option<&'static str>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RouteEdit {
    Enable,
    Disable,
    Remove,
}

/// A route as the store names it: its way, what to show, and its address.
pub(crate) fn describe(hint: &str) -> Option<(Way, String, String)> {
    if hint == QUIC_ROUTE {
        return Some((Way::Quic, String::new(), QUIC_ROUTE.to_owned()));
    }
    if let Some(route) = RelayRoute::parse_hint(hint) {
        return Some((Way::Relay, route.endpoint.to_string(), route.to_hint()));
    }
    let route = LocalRoute::parse(hint).ok()?;
    let uri = route.uri();
    let policy = AddrPolicy::for_build().ok()?;
    let way = route_way(&policy, &route).unwrap_or(Way::Public);
    let address = match way {
        Way::Tunnel => uri.clone(),
        _ => uri.split_once("://")?.1.to_owned(),
    };
    Some((way, address, uri))
}

const AUTOMATIC: &str = "automatic-";

impl AlternateRoute {
    pub(crate) fn automatic(way: Way, enabled: bool) -> Self {
        Self {
            id: automatic_id(way),
            kind: way.name(),
            host: String::new(),
            enabled,
            cost: way.cost(),
            automatic: true,
            active: false,
            failure: None,
        }
    }
}

/// The row of a way the phone finds by itself.
pub(crate) fn automatic_id(way: Way) -> String {
    format!("{AUTOMATIC}{}", way.name())
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AddRouteKind {
    Address,
    Tunnel,
    Tailscale,
    Relay,
    Quic,
}

pub(crate) fn route_id(uri: &str) -> String {
    hex(&Sha256::digest(uri.as_bytes()))
}

pub(crate) fn blocked(uri: &str, ids: &BTreeSet<String>) -> bool {
    !ids.is_empty() && ids.contains(&route_id(uri))
}

/// One computer as its record says now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Known {
    pub identity: String,
    pub name: String,
    pub role: String,
    /// The routes that may be dialled.
    pub routes: Vec<String>,
    /// Those of them this phone only found on the local network: a new one
    /// changes nothing the person sees.
    found: BTreeSet<String>,
    pub last_route: Option<String>,
    /// Routes ([`route_id`]) that are never dialled, whoever names them.
    pub blocked: Arc<BTreeSet<String>>,
    pub ways: WaySet,
    pub paired: bool,
    pub account: bool,
    /// Which pairing this is ([`PeerStateRecord::peer_gen`]).
    pub peer_gen: u64,
    grant: Option<u64>,
    /// What was said of a way that waiting alone does not change, such as the
    /// computer turning it off.
    pub said: BTreeMap<Way, RouteError>,
    /// The saved routes, as Settings lists them.
    pub listed: Vec<AlternateRoute>,
}

impl Known {
    pub(crate) fn of(record: &PeerStateRecord) -> Self {
        let dialable: Vec<(&str, _)> = record.dialable_routes();
        let listed = record
            .routes
            .iter()
            .filter(|(_, entry)| {
                entry.status != RouteStatus::Removed && entry.source != RouteSource::Found
            })
            .filter_map(|(destination, entry)| {
                let (_, host, uri) = describe(destination)?;
                let enabled =
                    entry.status == RouteStatus::Active && record.ways.contains(entry.way);
                Some(AlternateRoute {
                    id: route_id(&uri),
                    kind: entry.way.name(),
                    host,
                    enabled,
                    cost: entry.way.cost(),
                    automatic: false,
                    active: false,
                    failure: entry
                        .last_error
                        .as_ref()
                        .filter(|_| enabled)
                        .map(|error| crate::words::sentence(&error.code)),
                })
            })
            .collect();
        Self {
            identity: record.identity.clone(),
            name: record.shown_name().to_owned(),
            role: record.role_name().to_owned(),
            routes: dialable.iter().map(|(d, _)| (*d).to_owned()).collect(),
            found: dialable
                .iter()
                .filter(|(_, entry)| entry.source == RouteSource::Found)
                .map(|(d, _)| (*d).to_owned())
                .collect(),
            last_route: record.last_route.clone(),
            blocked: Arc::new(
                record
                    .routes
                    .keys()
                    .filter(|d| !record.is_active(d))
                    .map(|d| route_id(d))
                    .collect(),
            ),
            ways: record.ways,
            paired: record.is_paired(),
            account: record.account,
            peer_gen: record.peer_gen,
            grant: record.grant,
            said: dialable
                .iter()
                .filter_map(|(_, entry)| Some((entry.way, entry.last_error.clone()?)))
                .filter(|(_, error)| error.settled())
                .collect(),
            listed,
        }
    }

    pub(crate) fn pin(&self) -> Result<PublicKey, NetError> {
        identity_from_hex(&self.identity)
    }

    /// Which pairing a word that arrives now is about.
    pub(crate) fn seen(&self) -> (u64, Option<u64>) {
        (self.peer_gen, self.grant)
    }

    pub(crate) fn relays(&self) -> impl Iterator<Item = RelayRoute> + '_ {
        self.routes
            .iter()
            .filter_map(|hint| RelayRoute::parse_hint(hint))
    }

    /// The ways this phone may have to the computer, before the ones that are
    /// off: the local network always, the account's relay, those of its saved
    /// routes, and direct QUIC wherever a relay can set it up.
    fn possible(&self) -> Vec<Way> {
        let mut added: Vec<Way> = self
            .routes
            .iter()
            .filter_map(|hint| describe(hint))
            .map(|(way, _, _)| way)
            .collect();
        if self.account {
            added.push(Way::Relay);
        }
        if added.contains(&Way::Relay) {
            added.push(Way::Quic);
        }
        allowed(Link::Paired, &added, &[])
    }

    /// The ways to try, cheapest first.
    pub(crate) fn usable_ways(&self) -> Vec<Way> {
        let mut ways = self.possible();
        ways.retain(|way| self.ways.contains(*way));
        ways
    }

    /// The saved routes and the ways the phone finds by itself. A saved
    /// same-network address is the LAN row: there is no second one.
    pub(crate) fn rows(&self) -> Vec<AlternateRoute> {
        let mut rows = self.listed.clone();
        let relay = self.account || rows.iter().any(|row| row.kind == Way::Relay.name());
        let lan = !rows.iter().any(|row| row.kind == Way::Lan.name());
        for (way, there) in [
            (Way::Lan, lan),
            (Way::Quic, relay),
            (Way::Relay, self.account),
        ] {
            if there {
                rows.push(AlternateRoute::automatic(way, self.ways.contains(way)));
            }
        }
        rows
    }

    /// Whether a session made for `self` still fits `now`: a name, what worked
    /// last, and why a route failed, change nothing for it. A new pairing does: a
    /// computer that refused this phone before starts over.
    pub(crate) fn fits(&self, now: &Self) -> bool {
        let own = |known: &Self| -> Vec<String> {
            let mut routes = known.routes.clone();
            routes.retain(|route| !known.found.contains(route));
            routes
        };
        self.role == now.role
            && own(self) == own(now)
            && self.blocked == now.blocked
            && self.ways == now.ways
            && self.paired == now.paired
            && self.account == now.account
            && self.seen() == now.seen()
    }
}

pub(crate) fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// How a try failed, as the store keeps it. `None`: it says nothing of the
/// route (this phone gave it up).
pub(crate) fn route_error(error: &NetError) -> RouteError {
    RouteError {
        code: crate::words::code(error).to_owned(),
        reason: error.to_string(),
        at: now_secs(),
        key_fp: None,
    }
}

fn no_computer(error: PeerStateError) -> PairingError {
    match error {
        PeerStateError::NoPeer
        | PeerStateError::StaleRoute { .. }
        | PeerStateError::InvalidInput(_) => PairingError::WrongState,
        _ => PairingError::Storage,
    }
}

fn listed(identity: &MobileIdentity, computer: &str) -> Result<PeerStateRecord, PairingError> {
    identity
        .peers()
        .get(computer)?
        .filter(PeerStateRecord::is_listed)
        .ok_or(PairingError::WrongState)
}

/// Turn one row of a computer on or off, or remove it. A row the phone finds
/// by itself is a way: off, it is off for both.
pub(crate) fn edit(
    identity: &MobileIdentity,
    computer: &str,
    id: &str,
    edit: RouteEdit,
) -> Result<(), PairingError> {
    let store = identity.peers();
    let record = listed(identity, computer)?;
    if let Some(name) = id.strip_prefix(AUTOMATIC) {
        let way = Way::ALL
            .into_iter()
            .find(|way| way.name() == name)
            .ok_or(PairingError::WrongState)?;
        let ways = match edit {
            RouteEdit::Enable => record.ways.with(way),
            RouteEdit::Disable => record.ways.without(way),
            RouteEdit::Remove => return Err(PairingError::WrongState),
        };
        store
            .set_ways(computer, ways, Some(record.policy_gen))
            .map_err(no_computer)?;
        return Ok(());
    }
    let (destination, entry) = record
        .routes
        .iter()
        .find(|(destination, entry)| {
            entry.status != RouteStatus::Removed && route_id(destination) == id
        })
        .ok_or(PairingError::WrongState)?;
    match edit {
        RouteEdit::Enable => {
            if !record.ways.contains(entry.way) {
                store
                    .set_ways(
                        computer,
                        record.ways.with(entry.way),
                        Some(record.policy_gen),
                    )
                    .map_err(no_computer)?;
            }
            if entry.status == RouteStatus::Disabled {
                store
                    .enable_route(computer, destination)
                    .map_err(no_computer)?;
            }
        }
        RouteEdit::Disable => {
            store
                .disable_route(computer, destination)
                .map_err(no_computer)?;
        }
        RouteEdit::Remove => {
            store
                .remove_route(computer, destination, entry.way, &[])
                .map_err(no_computer)?;
        }
    }
    Ok(())
}

/// Add a route the person typed. An error is a sentence for them.
pub(crate) fn add(
    identity: &MobileIdentity,
    computer: &str,
    kind: AddRouteKind,
    address: &str,
) -> Result<(), String> {
    const NEEDS_RELAY: &str =
        "Direct QUIC needs a relay route to find public addresses. Add a relay route too.";
    const GONE: &str = "This computer is no longer saved.";
    let invalid = || {
        match kind {
            AddRouteKind::Address => "Enter a host and port, such as computer.example:47100.",
            AddRouteKind::Tailscale => {
                "Enter a Tailscale IP address and port, such as 100.101.102.103:47100."
            }
            AddRouteKind::Tunnel => "Enter a wss:// tunnel URL ending in /mousse-net/1.",
            AddRouteKind::Relay => "Enter the computer’s complete relay:// route.",
            AddRouteKind::Quic => NEEDS_RELAY,
        }
        .to_owned()
    };
    let store = identity.peers();
    let failed = |error: PeerStateError| match error {
        PeerStateError::NoPeer => GONE.to_owned(),
        error => crate::words::sentence(error.code()).to_owned(),
    };
    let mut record = listed(identity, computer).map_err(|error| match error {
        PairingError::WrongState => GONE.to_owned(),
        _ => crate::words::sentence("store_failed").to_owned(),
    })?;
    let address = address.trim();
    let hint = match kind {
        AddRouteKind::Address | AddRouteKind::Tailscale => format!("tcp://{address}"),
        AddRouteKind::Quic => QUIC_ROUTE.to_owned(),
        AddRouteKind::Tunnel | AddRouteKind::Relay => address.to_owned(),
    };
    let (way, _, destination) = describe(&hint).ok_or_else(invalid)?;
    match kind {
        AddRouteKind::Address if !matches!(way, Way::Public | Way::Lan | Way::Tailscale) => {
            return Err(invalid())
        }
        AddRouteKind::Tailscale if way != Way::Tailscale => return Err(invalid()),
        AddRouteKind::Tunnel if way != Way::Tunnel || !destination.starts_with("wss://") => {
            return Err(invalid())
        }
        AddRouteKind::Relay if way != Way::Relay => return Err(invalid()),
        _ => {}
    }
    if way == Way::Quic {
        // Direct QUIC is no address: it comes with any relay.
        if !Known::of(&record).usable_ways().contains(&Way::Relay) {
            return Err(NEEDS_RELAY.into());
        }
        if record.ways.contains(Way::Quic) {
            return Err("Direct QUIC is already on for this computer.".into());
        }
    }
    if !record.ways.contains(way) {
        record = store
            .set_ways(computer, record.ways.with(way), Some(record.policy_gen))
            .map_err(failed)?;
    }
    if way == Way::Quic {
        return Ok(());
    }
    store
        .add_route(AddRouteRequest {
            identity: computer.to_owned(),
            destination,
            way,
            source: RouteSource::Owner,
            op_id: hex(&mousse_net_io::rng::random_bytes::<16>()),
            expected_peer_gen: record.peer_gen,
            expected_route_gen: record.route_gen,
            expected_policy_gen: Some(record.policy_gen),
            ssh: None,
            last_error: None,
            ms: None,
            now: now_secs(),
        })
        .map(|_| ())
        .map_err(failed)
}
