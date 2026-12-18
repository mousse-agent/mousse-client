use crate::{MobileIdentity, PairingError};
use mousse_net_core::relay_endpoint::RelayRoute;
use mousse_net_io::{
    pipe::{LocalRoute, RouteKind},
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
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RouteEdit {
    Enable,
    Disable,
    Remove,
}

fn describe(hint: &str) -> Option<(&'static str, String, String)> {
    if let Some(route) = RelayRoute::parse_hint(hint) {
        return Some(("relay", route.endpoint.to_string(), route.to_hint()));
    }
    let route = LocalRoute::parse(hint).ok()?;
    let kind = match route.kind() {
        RouteKind::Tcp => "network",
        RouteKind::Ws if hint.starts_with("wss://") => "tunnel",
        _ => return None,
    };
    let uri = route.uri();
    let authority = uri.split_once("://")?.1.split('/').next()?;
    Some((kind, authority.to_owned(), uri))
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
    // What the person typed or added is theirs; a ticket's other routes wait
    // for the person to add them (Enable).
    let typed: BTreeSet<String> = peer
        .addresses
        .iter()
        .filter_map(|hint| describe(hint).map(|(_, _, uri)| route_id(&uri)))
        .collect();
    let used = |id: &String, uri: &str| {
        !preferences.removed.contains(id)
            && !preferences.disabled.contains(id)
            && (automatic(uri) || typed.contains(id) || preferences.added.contains(id))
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
            (!preferences.removed.contains(&id) && seen.insert(id.clone())).then_some(
                AlternateRoute {
                    enabled,
                    id,
                    kind,
                    host,
                },
            )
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

pub(crate) fn edit(
    identity: &MobileIdentity,
    computer: &str,
    id: String,
    edit: RouteEdit,
) -> Result<(), PairingError> {
    let store = identity.peers();
    let guard = store.lock()?;
    let peer = guard
        .load()?
        .into_iter()
        .find(|peer| peer.identity == computer)
        .ok_or(PairingError::WrongState)?;
    let mut preferences = preferences(identity, &peer)?;
    let saved = peer
        .routes
        .iter()
        .chain(&peer.addresses)
        .any(|hint| describe(hint).is_some_and(|(_, _, uri)| route_id(&uri) == id));
    if !saved || preferences.removed.contains(&id) {
        return Err(PairingError::WrongState);
    }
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
            preferences.added.remove(&id);
            preferences.disabled.remove(&id);
            preferences.removed.insert(id);
        }
    }
    let bytes = serde_json::to_vec(&preferences).map_err(|_| PairingError::Storage)?;
    write_atomic(&file(identity, &peer)?, &bytes)?;
    Ok(())
}
