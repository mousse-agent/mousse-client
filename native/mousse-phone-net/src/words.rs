//! What a person reads for each code a computer or this phone answers with.
//! The desktop app shows the same sentences. A code itself is never shown.

use mousse_net_core::session_cert::CertError;
use mousse_net_io::{CloseReason, NetError};

/// The one word the store keeps for why a try failed.
pub(crate) fn code(error: &NetError) -> &'static str {
    match error {
        NetError::PeerCertificate(CertError::PinMismatch) => "pin_mismatch",
        NetError::PeerCertificate(_) => "peer_certificate",
        NetError::Closed(CloseReason::Unresponsive) => "unresponsive",
        NetError::Closed(reason) => match reason.code() {
            Some(code) => known(&code.name().to_lowercase()),
            None => "connection_dropped",
        },
        NetError::Version { .. } => "unsupported_version",
        NetError::Tls(_) => "tls",
        NetError::Timeout(_) => "timeout",
        NetError::Forbidden(_) => "forbidden_address",
        NetError::NoRoutes => "no_routes",
        NetError::Store(_) | NetError::Keystore { .. } => "store_failed",
        _ => "unreachable",
    }
}

const TEXT: &[(&str, &str)] = &[
    ("bad_route", "That address can't be used."),
    ("connection_dropped", "The connection was cut off."),
    ("forbidden_address", "That address can't be used."),
    (
        "grant_revoked",
        "The other device no longer lets this one in. Pair them again.",
    ),
    (
        "no_routes",
        "There is no way to reach the other device now.",
    ),
    (
        "not_authorized",
        "The other device doesn't let this one in. Pair them again.",
    ),
    (
        "not_paired",
        "The other device removed this one. Pair them again.",
    ),
    (
        "peer_certificate",
        "The other device couldn't prove who it is.",
    ),
    ("pin_mismatch", "Another device answered at that address."),
    (
        "route_not_allowed",
        "That way is turned off for this device.",
    ),
    ("signed_out", "The other device left your Mousse ID."),
    ("stale_route", "It was changed meanwhile. Try again."),
    ("store_failed", "Networking couldn't save that. Try again."),
    ("timeout", "The other device took too long to answer."),
    ("tls", "Couldn't make a safe connection there."),
    (
        "too_many_removed",
        "Too many addresses were removed for this device.",
    ),
    ("unreachable", "Couldn't reach the other device."),
    ("unresponsive", "The other device stopped answering."),
    (
        "unsupported_version",
        "The two Mousse versions don’t work together. Update both.",
    ),
    ("ways_off", "Every way to connect is off."),
];

/// `code` itself when there are words for it, else the one for a route that
/// did not work.
pub(crate) fn known(code: &str) -> &'static str {
    TEXT.iter()
        .find(|(known, _)| *known == code)
        .map_or("unreachable", |(known, _)| known)
}

pub(crate) fn sentence(code: &str) -> &'static str {
    TEXT.iter()
        .find(|(known, _)| *known == code)
        .map_or("Networking couldn't do that. Try again.", |(_, text)| text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mousse_net_core::codes::ErrorCode;

    /// Every end the wire has reads as a sentence, never as its code.
    #[test]
    fn every_code_reads_as_a_sentence() {
        let codes = ErrorCode::ALL.iter().map(|code| code.name().to_lowercase());
        for code in codes.chain(["a_code_of_a_newer_computer".into()]) {
            let text = sentence(known(&code));
            assert!(text.ends_with('.') && !text.contains('_'), "{code}: {text}");
            assert!(text.starts_with(char::is_uppercase), "{code}: {text}");
        }
        assert_eq!(known("not_paired"), "not_paired");
        assert_eq!(known("signed_out"), "signed_out");
        assert_eq!(known("route_not_allowed"), "route_not_allowed");
    }
}
