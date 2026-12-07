//! The transport-level hello. The app hello (`mousse.hello`, its JSON and the
//! desktop's app version) belongs to the TypeScript engine client, which runs it
//! over the loopback pipe. Here a connection only has to finish the wire hello
//! (the agreed minor) within the time an app hello would have had, so a path that
//! never settles is not shown as online.
use super::PairingError;
use mousse_net_io::Connection;
use std::time::Duration;

const HELLO_WITHIN: Duration = Duration::from_secs(15);

/// The minor the computer agreed, once its wire hello arrived.
pub(crate) async fn exchange(connection: &Connection, _name: &str) -> Result<u64, PairingError> {
    match tokio::time::timeout(HELLO_WITHIN, connection.hello_minor()).await {
        Ok(Some(minor)) => Ok(minor),
        Ok(None) => Err(if connection.is_closing() {
            PairingError::Disconnected
        } else {
            PairingError::AppProtocol
        }),
        Err(_) => Err(PairingError::AppProtocol),
    }
}
