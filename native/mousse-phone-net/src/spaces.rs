//! Native-only access to an already enrolled Spaces profile. These records
//! come from trusted platform storage, never a WebView request.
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

#[derive(Clone, Copy, uniffi::Enum)]
pub enum SpacesOperation {
    List,
    Info,
    ChannelInfo,
    Open,
    Send,
    JoinPreview,
    Join,
    JoinStatus,
    PendingList,
    PendingDecide,
    Leave,
    Delete,
    CommandStatus,
}

impl From<SpacesOperation> for Operation {
    fn from(value: SpacesOperation) -> Self {
        match value {
            SpacesOperation::List => Self::List,
            SpacesOperation::Info => Self::Info,
            SpacesOperation::ChannelInfo => Self::ChannelInfo,
            SpacesOperation::Open => Self::Open,
            SpacesOperation::Send => Self::Send,
            SpacesOperation::JoinPreview => Self::JoinPreview,
            SpacesOperation::Join => Self::Join,
            SpacesOperation::JoinStatus => Self::JoinStatus,
            SpacesOperation::PendingList => Self::PendingList,
            SpacesOperation::PendingDecide => Self::PendingDecide,
            SpacesOperation::Leave => Self::Leave,
            SpacesOperation::Delete => Self::Delete,
            SpacesOperation::CommandStatus => Self::CommandStatus,
        }
    }
}

#[derive(uniffi::Object)]
pub struct PhoneSpacesProfile {
    profile: Mutex<Option<Profile>>,
}

impl PhoneSpacesProfile {
    fn acquire(&self) -> Result<MutexGuard<'_, Option<Profile>>, SpacesError> {
        self.profile.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => failure("busy"),
            TryLockError::Poisoned(_) => failure("unavailable"),
        })
    }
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
    pub fn request(
        &self,
        operation: SpacesOperation,
        input_json: String,
    ) -> Result<String, SpacesError> {
        let mut guard = self.acquire()?;
        let profile = guard.as_mut().ok_or_else(|| failure("closed"))?;
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let result = runtime.block_on(profile.request(operation.into(), &input_json))?;
        serde_json::to_string(&result).map_err(|_| failure("unavailable"))
    }

    /// Release the exclusive database and callback. Retry after any active call.
    pub fn shutdown(&self) -> Result<(), SpacesError> {
        let profile = self.acquire()?.take();
        drop(profile);
        Ok(())
    }
}

#[cfg(test)]
mod tests;
