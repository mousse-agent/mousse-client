use crate::{MobileIdentity, PairingError};
use mousse_net_core::{identity::PublicKey, relay::proof::RelayId, relay_endpoint::RelayRoute};
use mousse_net_io::{
    pipe::{LocalRoute, RouteKind},
    store::{hex, write_atomic, PeerRecord},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, io::ErrorKind, path::PathBuf};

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

fn describe(hint: &str, managed: &[RelayId]) -> Option<(&'static str, String, String)> {
    if let Some(route) = RelayRoute::parse_hint(hint) {
        return (!managed.contains(&route.relay))
            .then(|| ("relay", route.endpoint.to_string(), route.to_hint()));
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

fn route_id(uri: &str) -> String {
    hex(&Sha256::digest(uri.as_bytes()))
}

fn file(identity: &MobileIdentity, peer: &PeerRecord) -> Result<PathBuf, PairingError> {
    Ok(identity
        .sandbox
        .join("caller-relay")
        .join(hex(peer.pin()?.as_bytes()))
        .join("routes.json"))
}

#[derive(Serialize, Deserialize)]
struct Disabled {
    paired_at: u64,
    routes: BTreeSet<String>,
}

fn disabled(
    identity: &MobileIdentity,
    peer: &PeerRecord,
) -> Result<BTreeSet<String>, PairingError> {
    let bytes = match std::fs::read(file(identity, peer)?) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(_) => return Err(PairingError::Storage),
    };
    let saved: Disabled = serde_json::from_slice(&bytes).map_err(|_| PairingError::Storage)?;
    Ok(if saved.paired_at == peer.paired_at {
        saved.routes
    } else {
        BTreeSet::new()
    })
}

fn managed(identity: &MobileIdentity, pin: &PublicKey) -> Vec<RelayId> {
    identity.relay().managed_relays(pin)
}

fn hide(hint: &str, ids: &BTreeSet<String>) -> bool {
    describe(hint, &[]).is_some_and(|(_, _, uri)| ids.contains(&route_id(&uri)))
}

pub(crate) fn configured(
    identity: &MobileIdentity,
    peer: &mut PeerRecord,
) -> Result<Vec<AlternateRoute>, PairingError> {
    let managed = managed(identity, &peer.pin()?);
    let disabled = disabled(identity, peer)?;
    let mut seen = BTreeSet::new();
    let routes = peer
        .routes
        .iter()
        .chain(&peer.addresses)
        .filter_map(|hint| describe(hint, &managed))
        .filter_map(|(kind, host, uri)| {
            let id = route_id(&uri);
            seen.insert(id.clone()).then(|| AlternateRoute {
                enabled: !disabled.contains(&id),
                id,
                kind,
                host,
            })
        })
        .collect();
    // A cached successful route is also subject to the saved preference.
    let disabled: BTreeSet<_> = seen.intersection(&disabled).cloned().collect();
    peer.routes.retain(|hint| !hide(hint, &disabled));
    peer.addresses.retain(|hint| !hide(hint, &disabled));
    if peer
        .last_route
        .as_ref()
        .is_some_and(|hint| hide(hint, &disabled))
    {
        peer.last_route = None;
    }
    Ok(routes)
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
    let managed = managed(identity, &peer.pin()?);
    let saved = peer
        .routes
        .iter()
        .chain(&peer.addresses)
        .any(|hint| describe(hint, &managed).is_some_and(|(_, _, uri)| route_id(&uri) == id));
    if !saved {
        return Err(PairingError::WrongState);
    }
    if matches!(edit, RouteEdit::Remove) {
        let removed = BTreeSet::from([id]);
        guard.update(|peers| {
            if let Some(peer) = peers.iter_mut().find(|peer| peer.identity == computer) {
                peer.routes.retain(|hint| !hide(hint, &removed));
                peer.addresses.retain(|hint| !hide(hint, &removed));
                if peer
                    .last_route
                    .as_ref()
                    .is_some_and(|hint| hide(hint, &removed))
                {
                    peer.last_route = None;
                }
            }
        })?;
        return Ok(());
    }
    let mut routes = disabled(identity, &peer)?;
    match edit {
        RouteEdit::Enable => {
            routes.remove(&id);
        }
        RouteEdit::Disable => {
            routes.insert(id);
        }
        RouteEdit::Remove => unreachable!(),
    }
    let bytes = serde_json::to_vec(&Disabled {
        paired_at: peer.paired_at,
        routes,
    })
    .map_err(|_| PairingError::Storage)?;
    write_atomic(&file(identity, &peer)?, &bytes)?;
    Ok(())
}
