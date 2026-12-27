use mousse_net_core::ErrorCode;
use mousse_net_io::NetError;

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ComputerStatusKind {
    Online,
    Connecting,
    Offline,
    AccessDenied,
    UpdateNeeded,
    /// An account computer whose owner has not allowed this phone yet: it
    /// shows a card with this phone's short device id, and the phone dials
    /// again every few seconds.
    AwaitingApproval,
    /// The computer is there, but its owner turned off the way this phone came by,
    /// and no other way got through.
    RouteNotAllowed,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ComputerStatus {
    pub identity: String,
    pub name: String,
    pub kind: ComputerStatusKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum CallFailureKind {
    Connecting,
    Offline,
    AwaitingApproval,
    Busy,
    DidNotAnswer,
    AccessDenied,
    UpdateNeeded,
    RouteNotAllowed,
    MayHaveHappened,
}

impl CallFailureKind {
    pub(crate) fn from_net(error: &NetError) -> Self {
        match error {
            NetError::Closed(reason) => match reason.code() {
                Some(code) => Self::from_code(code),
                None => Self::Offline,
            },
            NetError::StreamReset(code) => Self::from_code(*code),
            NetError::StreamLimit => Self::Busy,
            NetError::Timeout(_) => Self::DidNotAnswer,
            NetError::Version { .. } => Self::UpdateNeeded,
            _ => Self::Offline,
        }
    }

    fn from_code(code: ErrorCode) -> Self {
        match code {
            ErrorCode::Cancelled => Self::Connecting,
            ErrorCode::AwaitingApproval => Self::AwaitingApproval,
            ErrorCode::NotAuthorized | ErrorCode::GrantRevoked => Self::AccessDenied,
            ErrorCode::UnsupportedVersion => Self::UpdateNeeded,
            ErrorCode::RouteNotAllowed => Self::RouteNotAllowed,
            ErrorCode::RefusedStream => Self::Busy,
            // The phone moved to a better path: readers open their streams again there.
            ErrorCode::PathReplaced => Self::Connecting,
            _ => Self::Offline,
        }
    }

    pub(crate) fn status(self) -> ComputerStatusKind {
        match self {
            Self::AwaitingApproval => ComputerStatusKind::AwaitingApproval,
            Self::Connecting => ComputerStatusKind::Connecting,
            Self::AccessDenied => ComputerStatusKind::AccessDenied,
            Self::UpdateNeeded => ComputerStatusKind::UpdateNeeded,
            Self::RouteNotAllowed => ComputerStatusKind::RouteNotAllowed,
            _ => ComputerStatusKind::Offline,
        }
    }
}
