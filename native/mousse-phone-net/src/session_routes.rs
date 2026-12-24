use crate::{MobileIdentity, PairingError};
use mousse_net_core::{
    relay_endpoint::RelayRoute,
    route_select::{Way, QUIC_ROUTE},
};
use mousse_net_io::route_way;
use mousse_net_io::{
    pipe::LocalRoute,
    store::{hex, write_atomic, PeerRecord},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, io::ErrorKind, path::PathBuf, sync::Arc};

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
    pub failure: Option<&'static str>,
    /// It reached the computer on the network the phone is on, and has not failed since.
    pub proven: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RouteEdit {
    Enable,
    Disable,
    Remove,
}

fn describe(hint: &str) -> Option<(Way, String, String)> {
    if hint == QUIC_ROUTE {
        return Some((Way::Quic, String::new(), QUIC_ROUTE.to_owned()));
    }
    if let Some(route) = RelayRoute::parse_hint(hint) {
        return Some((Way::Relay, route.endpoint.to_string(), route.to_hint()));
    }
    let route = LocalRoute::parse(hint).ok()?;
    let uri = route.uri();
    let policy = mousse_net_io::pipe::AddrPolicy::for_build().ok()?;
    let way = route_way(&policy, &route).unwrap_or(Way::Public);
    let address = match way {
        Way::Tunnel => uri.clone(),
        _ => uri.split_once("://")?.1.to_owned(),
    };
    Some((way, address, uri))
}

impl AlternateRoute {
    fn new(id: String, way: Way, host: String, enabled: bool, automatic: bool) -> Self {
        Self {
            id,
            kind: way.name(),
            host,
            enabled,
            cost: way.cost(),
            automatic,
            active: false,
            failure: None,
            proven: false,
        }
    }

    pub(crate) fn automatic(way: Way) -> Self {
        Self::new(
            format!("automatic-{}", way.name()),
            way,
            String::new(),
            true,
            true,
        )
    }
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

fn file(identity: &MobileIdentity, peer: &PeerRecord) -> Result<PathBuf, PairingError> {
    Ok(identity
        .sandbox
        .join("caller-relay")
        .join(hex(peer.pin()?.as_bytes()))
        .join("routes.json"))
}

/// The person's choices for one computer's routes. Kept through a new pairing of
/// the same computer: a route the person removed stays removed, whatever a new
/// ticket, manifest or learned address offers.
#[derive(Default, Serialize, Deserialize)]
struct Preferences {
    #[serde(default)]
    manual: BTreeSet<String>,
    /// Routes the person added (Enable): used although not automatic.
    #[serde(default)]
    added: BTreeSet<String>,
    /// Routes the person turned off: listed, not used.
    #[serde(default, rename = "routes")]
    disabled: BTreeSet<String>,
    /// Routes the person removed: neither listed nor used, ever.
    #[serde(default)]
    removed: BTreeSet<String>,
}

#[derive(Default, PartialEq, Eq)]
pub(crate) struct ConfiguredRoutes {
    pub listed: Vec<AlternateRoute>,
    pub blocked: Arc<BTreeSet<String>>,
}

pub(crate) fn blocked(uri: &str, ids: &BTreeSet<String>) -> bool {
    !ids.is_empty() && ids.contains(&route_id(uri))
}

fn preferences(identity: &MobileIdentity, peer: &PeerRecord) -> Result<Preferences, PairingError> {
    match std::fs::read(file(identity, peer)?) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| PairingError::Storage),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(Preferences::default()),
        Err(_) => Err(PairingError::Storage),
    }
}

/// Whether `uri` is used without the person adding it: a LAN address (the
/// automatic way of every link).
fn automatic(uri: &str) -> bool {
    let Ok(policy) = mousse_net_io::pipe::AddrPolicy::for_build() else {
        return false;
    };
    LocalRoute::parse(uri).is_ok_and(|route| policy.automatic(&route))
}

/// Build the display list and strip blocked routes from the worker's copy.
pub(crate) fn configured(
    identity: &MobileIdentity,
    peer: &mut PeerRecord,
) -> Result<ConfiguredRoutes, PairingError> {
    let preferences = preferences(identity, peer)?;
    peer.addresses.extend(preferences.manual.iter().cloned());
    // What the person typed or added is theirs; a ticket's other routes wait
    // for the person to add them (Enable).
    let mut typed: BTreeSet<String> = peer
        .addresses
        .iter()
        .filter_map(|hint| describe(hint).map(|(_, _, uri)| route_id(&uri)))
        .collect();
    let off = |id: &String| preferences.removed.contains(id) || preferences.disabled.contains(id);
    // A relay in use brings direct QUIC with it: listed like an added route, so
    // the person can turn it off or remove it.
    let relayed = peer.routes.iter().chain(&peer.addresses).any(|hint| {
        describe(hint).is_some_and(|(way, _, uri)| {
            let id = route_id(&uri);
            way == Way::Relay
                && !off(&id)
                && (typed.contains(&id) || preferences.added.contains(&id))
        })
    });
    if relayed && typed.insert(route_id(QUIC_ROUTE)) {
        peer.addresses.push(QUIC_ROUTE.to_owned());
    }
    let used = |id: &String, uri: &str| {
        !off(id) && (automatic(uri) || typed.contains(id) || preferences.added.contains(id))
    };
    let mut seen = BTreeSet::new();
    let mut unused = BTreeSet::new();
    let listed = peer
        .routes
        .iter()
        .chain(&peer.addresses)
        .filter_map(|hint| describe(hint))
        .filter_map(|(kind, host, uri)| {
            let id = route_id(&uri);
            let enabled = used(&id, &uri);
            if !enabled {
                unused.insert(id.clone());
            }
            (!preferences.removed.contains(&id) && seen.insert(id.clone()))
                .then_some(AlternateRoute::new(id, kind, host, enabled, false))
        })
        .collect();
    let blocked_ids: BTreeSet<String> = unused.union(&preferences.removed).cloned().collect();
    let allowed =
        |hint: &String| describe(hint).is_some_and(|(_, _, uri)| !blocked(&uri, &blocked_ids));
    peer.routes.retain(allowed);
    peer.addresses.retain(allowed);
    if !peer.last_route.as_ref().is_some_and(allowed) {
        peer.last_route = None;
    }
    Ok(ConfiguredRoutes {
        listed,
        blocked: Arc::new(blocked_ids),
    })
}

/// Carry forward only addresses the person kept when a new ticket replaces a pairing.
pub(crate) fn kept_addresses(
    identity: &MobileIdentity,
    peer: &PeerRecord,
) -> Result<Vec<String>, PairingError> {
    let removed = preferences(identity, peer)?.removed;
    Ok(peer
        .addresses
        .iter()
        .filter(|hint| describe(hint).is_some_and(|(_, _, uri)| !blocked(&uri, &removed)))
        .cloned()
        .collect())
}

#[cfg(test)]
pub(crate) fn edit(
    identity: &MobileIdentity,
    computer: &str,
    id: String,
    edit: RouteEdit,
) -> Result<(), PairingError> {
    edit_for(identity, computer, id, edit, None)
}

pub(crate) fn edit_for(
    identity: &MobileIdentity,
    computer: &str,
    id: String,
    edit: RouteEdit,
    account: Option<&PeerRecord>,
) -> Result<(), PairingError> {
    let store = identity.peers();
    let guard = store.lock()?;
    let peer = guard
        .load()?
        .into_iter()
        .find(|peer| peer.identity == computer)
        .or_else(|| account.cloned())
        .ok_or(PairingError::WrongState)?;
    let listed = configured(identity, &mut peer.clone())?.listed;
    if !listed.iter().any(|route| route.id == id) {
        return Err(PairingError::WrongState);
    }
    let mut preferences = preferences(identity, &peer)?;
    match edit {
        RouteEdit::Enable => {
            preferences.disabled.remove(&id);
            preferences.added.insert(id);
        }
        RouteEdit::Disable => {
            preferences.added.remove(&id);
            preferences.disabled.insert(id);
        }
        RouteEdit::Remove => {
            preferences.manual.retain(|hint| route_id(hint) != id);
            preferences.added.remove(&id);
            preferences.disabled.remove(&id);
            preferences.removed.insert(id);
        }
    }
    save(identity, &peer, &preferences)
}

pub(crate) fn add(
    identity: &MobileIdentity,
    peer: &PeerRecord,
    plus: bool,
    kind: AddRouteKind,
    address: &str,
) -> Result<(), String> {
    const NEEDS_RELAY: &str =
        "Direct QUIC needs a relay route to find public addresses; add a relay route too";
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
    let address = address.trim();
    let hint = match kind {
        AddRouteKind::Address | AddRouteKind::Tailscale => format!("tcp://{address}"),
        AddRouteKind::Quic => QUIC_ROUTE.to_owned(),
        AddRouteKind::Tunnel | AddRouteKind::Relay => address.to_owned(),
    };
    let (way, _, hint) = describe(&hint).ok_or_else(invalid)?;
    match kind {
        AddRouteKind::Address if !matches!(way, Way::Public | Way::Lan | Way::Tailscale) => {
            return Err(invalid())
        }
        AddRouteKind::Tailscale if way != Way::Tailscale => return Err(invalid()),
        AddRouteKind::Tunnel if way != Way::Tunnel || !hint.starts_with("wss://") => {
            return Err(invalid())
        }
        AddRouteKind::Relay if way != Way::Relay => return Err(invalid()),
        _ => {}
    }
    let mut preferences = preferences(identity, peer).map_err(|e| e.to_string())?;
    let id = route_id(&hint);
    if way == Way::Quic {
        let off = preferences.removed.contains(&id) || preferences.disabled.contains(&id);
        if plus && !off {
            return Err("Direct QUIC is already automatic for this computer.".into());
        }
        if !plus
            && !configured(identity, &mut peer.clone())
                .map_err(|e| e.to_string())?
                .listed
                .iter()
                .any(|route| route.kind == Way::Relay.name() && route.enabled)
        {
            return Err(NEEDS_RELAY.into());
        }
    }
    preferences.removed.remove(&id);
    preferences.disabled.remove(&id);
    preferences.manual.insert(hint);
    save(identity, peer, &preferences).map_err(|e| e.to_string())
}

fn save(
    identity: &MobileIdentity,
    peer: &PeerRecord,
    preferences: &Preferences,
) -> Result<(), PairingError> {
    let bytes = serde_json::to_vec(preferences).map_err(|_| PairingError::Storage)?;
    write_atomic(&file(identity, peer)?, &bytes)?;
    Ok(())
}
