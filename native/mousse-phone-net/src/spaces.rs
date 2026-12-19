//! Native-only access to an already enrolled Spaces profile. These records
//! come from trusted platform storage, never a WebView request.
use crate::PhoneNetEngine;
use mousse_spaces_client::{
    Endpoint, Enrollment, Id, Operation, Profile, PublicKey, Purpose, RawSignature, SignerError,
    SpaceRecord, SpaceSigner,
};
use std::{
    path::Path,
    sync::{Arc, Mutex, MutexGuard, TryLockError},
};

#[derive(uniffi::Record)]
pub struct SpacesEnrollment {
    pub group_id: Vec<u8>,
    pub device_public_key_sec1: Vec<u8>,
}

#[derive(uniffi::Record)]
pub struct SpacesProfileConfig {
    pub private_root: String,
    pub profile_id: Vec<u8>,
    pub address: String,
    pub ca_der: Vec<u8>,
    pub spki_sha256: Vec<u8>,
    pub server_public_key_sec1: Vec<u8>,
    pub enrollments: Vec<SpacesEnrollment>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, uniffi::Enum)]
pub enum SpacesPurpose {
    Open,
    Message,
    Command,
}

/// Resolve the enrolled key for this Group and verify its public key before
/// signing once with ECDSA-P256/SHA-256. Never log or persist the record.
#[uniffi::export(callback_interface)]
pub trait PlatformSpacesSigner: Send + Sync {
    fn sign_der(
        &self,
        group_id: Vec<u8>,
        device_public_key_sec1: Vec<u8>,
        purpose: SpacesPurpose,
        record: Vec<u8>,
    ) -> Result<Vec<u8>, SpacesError>;
}

struct Device {
    group: Id,
    public: PublicKey,
    platform: Arc<dyn PlatformSpacesSigner>,
}

// Use the embedded client's signature types throughout. The computer
// transport has a different Net core and a separate identity callback.
impl SpaceSigner for Device {
    fn public_key(&self) -> PublicKey {
        self.public
    }

    fn sign(&self, record: &SpaceRecord) -> Result<RawSignature, SignerError> {
        if record.group() != self.group {
            return Err(SignerError("wrong group".into()));
        }
        let purpose = match record.purpose() {
            Purpose::Open => SpacesPurpose::Open,
            Purpose::Message => SpacesPurpose::Message,
            Purpose::Command => SpacesPurpose::Command,
        };
        let der = self
            .platform
            .sign_der(
                self.group.to_vec(),
                self.public.as_bytes().to_vec(),
                purpose,
                record.as_bytes().to_vec(),
            )
            .map_err(|_| SignerError("signing failed".into()))?;
        // The wire encoder verifies the result against the enrolled public key.
        RawSignature::from_der(&der).map_err(|_| SignerError("invalid signature".into()))
    }
}

#[derive(Debug, PartialEq, Eq, uniffi::Error)]
pub enum SpacesError {
    Failed { code: String },
}

impl std::fmt::Display for SpacesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed { code } => f.write_str(code),
        }
    }
}

impl std::error::Error for SpacesError {}

fn failure(code: &'static str) -> SpacesError {
    SpacesError::Failed { code: code.into() }
}

impl From<mousse_spaces_client::Failure> for SpacesError {
    fn from(error: mousse_spaces_client::Failure) -> Self {
        failure(error.code())
    }
}

#[derive(uniffi::Object)]
pub struct PhoneSpacesProfile {
    profile: Mutex<Option<Profile>>,
}

fn acquire<T>(slot: &Mutex<T>) -> Result<MutexGuard<'_, T>, SpacesError> {
    slot.try_lock().map_err(|error| match error {
        TryLockError::WouldBlock => failure("busy"),
        TryLockError::Poisoned(_) => failure("unavailable"),
    })
}

#[uniffi::export]
impl PhoneSpacesProfile {
    #[uniffi::constructor]
    pub fn new(
        config: SpacesProfileConfig,
        signer: Box<dyn PlatformSpacesSigner>,
    ) -> Result<Arc<Self>, SpacesError> {
        let invalid = || failure("invalid_request");
        // A fresh phone has no Group yet and joins its first one.
        if config.enrollments.len() > 16 {
            return Err(invalid());
        }
        let endpoint = Endpoint::pinned(
            config
                .address
                .parse::<std::net::SocketAddr>()
                .map_err(|_| invalid())?,
            config.ca_der,
            config.spki_sha256.try_into().map_err(|_| invalid())?,
            PublicKey::from_sec1(&config.server_public_key_sec1).map_err(|_| invalid())?,
        );
        let platform: Arc<dyn PlatformSpacesSigner> = Arc::from(signer);
        let mut bindings = Vec::with_capacity(config.enrollments.len());
        for entry in config.enrollments {
            let group = entry.group_id.try_into().map_err(|_| invalid())?;
            let public =
                PublicKey::from_sec1(&entry.device_public_key_sec1).map_err(|_| invalid())?;
            bindings.push(Enrollment {
                group,
                signer: Box::new(Device {
                    group,
                    public,
                    platform: platform.clone(),
                }),
            });
        }
        let profile = Profile::open(
            Path::new(&config.private_root),
            config.profile_id.try_into().map_err(|_| invalid())?,
            endpoint,
            bindings,
        )?;
        Ok(Arc::new(Self {
            profile: Mutex::new(Some(profile)),
        }))
    }

    /// Call from a native worker. A concurrent or reentrant call fails fast.
    /// Only the embedded library parses the original JSON object.
    pub fn request(&self, operation: String, input_json: String) -> Result<String, SpacesError> {
        let mut guard = acquire(&self.profile)?;
        let profile = guard.as_mut().ok_or_else(|| failure("closed"))?;
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let op: Operation = serde_json::from_value(serde_json::Value::String(operation))
            .map_err(|_| failure("unsupported"))?;
        if !matches!(
            op,
            Operation::List
                | Operation::Info
                | Operation::ChannelInfo
                | Operation::Open
                | Operation::Send
                | Operation::JoinPreview
                | Operation::Join
                | Operation::JoinStatus
                | Operation::PendingList
                | Operation::PendingDecide
                | Operation::Leave
                | Operation::Delete
                | Operation::CommandStatus
                | Operation::Protect
                | Operation::Connect
                | Operation::Confirm
                | Operation::Create
                | Operation::Status
        ) {
            return Err(failure("unsupported"));
        }
        let result = runtime.block_on(profile.request(op, &input_json))?;
        serde_json::to_string(&result).map_err(|_| failure("unavailable"))
    }

    /// Release the exclusive database and callback. Retry after any active call.
    pub fn shutdown(&self) -> Result<(), SpacesError> {
        let profile = acquire(&self.profile)?.take();
        drop(profile);
        Ok(())
    }
}

#[cfg(test)]
mod tests;

pub(crate) struct Hosted {
    link: Arc<mousse_plus_client::Plus>,
    endpoint: Id,
    session: String,
    profile: Profile,
}

#[uniffi::export]
impl PhoneNetEngine {
    /// The linked endpoint owns this database. No bearer, pass, server
    /// address, device key or filesystem path is supplied by the WebView.
    /// Hosted calls share one database, so each waits for the one before it
    /// (the app sends some together); a sign-out ends a waiting call `closed`.
    pub fn hosted_session(&self) -> Result<String, SpacesError> {
        let mut slot = self.hosted.lock().map_err(|_| failure("unavailable"))?;
        let Some((link, endpoint, root)) = self.plus.group_link() else {
            *slot = None;
            return Err(failure("closed"));
        };
        if !slot
            .as_ref()
            .is_some_and(|h| h.endpoint == endpoint && Arc::ptr_eq(&h.link, &link))
        {
            *slot = None;
            let mut dir = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                dir.mode(0o700);
            }
            dir.recursive(true)
                .create(&root)
                .map_err(|_| failure("storage_unavailable"))?;
            *slot = Some(Hosted {
                profile: Profile::open_hosted(&root, endpoint)?,
                link,
                endpoint,
                session: crate::attempt_id(),
            });
        }
        let h = slot.as_ref().ok_or_else(|| failure("closed"))?;
        Ok(serde_json::json!({"sessionId":h.session,"profileId":mousse_net_io::store::hex(&endpoint),
            "pending":h.profile.pending_hosted()?}).to_string())
    }

    pub fn hosted_request(
        &self,
        session_id: String,
        method: String,
        input_json: String,
    ) -> Result<String, SpacesError> {
        if input_json.len() >= mousse_spaces_client::LIMIT {
            return Err(failure("invalid_request"));
        }
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        let mut slot = self.hosted.lock().map_err(|_| failure("unavailable"))?;
        let h = slot
            .as_mut()
            .filter(|h| h.session == session_id)
            .ok_or_else(|| failure("closed"))?;
        let current = || {
            self.plus
                .group_link()
                .is_some_and(|(link, id, _)| id == h.endpoint && Arc::ptr_eq(&link, &h.link))
        };
        if !current() {
            *slot = None;
            return Err(failure("closed"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let link = &h.link;
        let result = runtime.block_on(h.profile.plus_request(
            &method,
            &input_json,
            |path, body| async move {
                if !current() {
                    return None;
                }
                link.post_bearer_raw(path, &body, 2).await.ok()
            },
        ));
        if !current() {
            *slot = None;
            return Err(failure("closed"));
        }
        Ok(result?.to_string())
    }
}
