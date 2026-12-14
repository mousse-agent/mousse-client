//! Mousse Plus on the phone: the device link (the user approves a code in the
//! browser), its status and cancel, unlink and the account read. The client
//! is mousse-net's shared one (`mousse-plus-client`, the helper's too); this
//! file gives it the phone's settings and keeps the Plus key in the platform
//! keystore (Android Keystore, Secure Enclave), separate from the identity
//! key, so Plus never learns the identity key.
//!
//! Plus is never a trust anchor here either: nothing it serves adds a
//! computer or a pin. A later call (the account's signed device list) goes
//! through the same client and key.

use std::path::Path;
use std::sync::Arc;

use mousse_net_core::identity::{PublicKey, RawSignature};
use mousse_net_io::SystemClock;
use mousse_plus_client::{Failure, KeyLoad, Plus, PlusKeyStore, PlusSigner, Settings};
use tokio::runtime::Runtime;

use crate::identity::IdentityError;

/// The Plus origin builds use unless the app sets another (a dev server).
pub const DEFAULT_PLUS_URL: &str = "https://mousse.work";

/// The Plus key in the platform keystore. The private key never leaves it;
/// signatures are ECDSA P-256 over SHA-256, DER encoded.
#[uniffi::export(callback_interface)]
pub trait PlatformPlusKey: Send + Sync {
    /// The public key (SEC1, 65 bytes), or none when no key was made yet.
    fn public_key_sec1(&self) -> Result<Option<Vec<u8>>, IdentityError>;
    /// Make a new key, replacing any earlier one; its public key.
    fn create(&self) -> Result<Vec<u8>, IdentityError>;
    /// Sign `message` with the key.
    fn sign_der(&self, message: Vec<u8>) -> Result<Vec<u8>, IdentityError>;
}

/// Why a Plus call failed, as the app's error words.
#[derive(Debug, uniffi::Error)]
pub enum PlusError {
    /// No Plus URL, or one that is not an https origin.
    NotConfigured { detail: String },
    /// This phone is not linked to an account.
    NotLinked,
    /// Plus did not answer.
    Unreachable { detail: String },
    /// Plus answered with an error (`code` is its error word).
    Refused { code: String, status: u16 },
    /// A local failure: the key, the sandbox or an unreadable answer.
    Local { detail: String },
}

impl std::fmt::Display for PlusError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for PlusError {}

impl From<Failure> for PlusError {
    fn from(failure: Failure) -> Self {
        match failure {
            Failure::NotConfigured => Self::NotConfigured {
                detail: "no Plus URL".into(),
            },
            Failure::NotLinked => Self::NotLinked,
            Failure::Transport(e) => Self::Unreachable {
                detail: e.to_string(),
            },
            Failure::Plus(e) => Self::Refused {
                code: e.code,
                status: e.status,
            },
            Failure::Bad(detail) | Failure::Local(detail) => Self::Local { detail },
        }
    }
}

/// A link Plus started: the user approves `user_code` at `verify_url`.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusLinkStarted {
    pub user_code: String,
    pub verify_url: String,
    /// Unix seconds.
    pub expires_at: u64,
    pub poll_ms: u64,
}

/// The link state the app reads while the engine polls Plus.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusLinkState {
    /// This phone is linked to an account.
    pub linked: bool,
    /// A link waits for the user in the browser.
    pub pending: bool,
    /// Plus's answer once it gave one: `approved`, `denied`, `expired` or
    /// `gone` (Plus no longer knows the link).
    pub link_result: Option<String>,
}

/// The key store the shared client uses: the platform's Plus key.
struct PlatformKeys(Arc<dyn PlatformPlusKey>);

/// The platform key as a Plus signer.
struct PlatformSigner {
    public_key: PublicKey,
    key: Arc<dyn PlatformPlusKey>,
}

impl PlusSigner for PlatformSigner {
    fn public_key(&self) -> PublicKey {
        self.public_key
    }

    fn sign_raw(&self, message: &[u8]) -> Result<RawSignature, String> {
        let der = self
            .key
            .sign_der(message.to_vec())
            .map_err(|e| format!("platform signing failed: {e}"))?;
        RawSignature::from_der(&der).map_err(|e| e.to_string())
    }
}

impl PlatformKeys {
    fn signer(&self, sec1: &[u8]) -> Result<Arc<dyn PlusSigner>, String> {
        let public_key = PublicKey::from_sec1(sec1).map_err(|e| e.to_string())?;
        Ok(Arc::new(PlatformSigner {
            public_key,
            key: self.0.clone(),
        }))
    }
}

impl PlusKeyStore for PlatformKeys {
    fn load(&self) -> KeyLoad {
        match self.0.public_key_sec1() {
            Ok(None) => KeyLoad::None,
            Ok(Some(sec1)) => match self.signer(&sec1) {
                Ok(signer) => KeyLoad::Key(signer),
                // A key this build cannot read is lost: the link made with it goes.
                Err(e) => KeyLoad::Lost(e),
            },
            Err(e) => KeyLoad::Failed(e.to_string()),
        }
    }

    /// The platform keystore replaces a key in place; nothing is set aside.
    fn has_set_aside(&self) -> bool {
        false
    }

    fn create(&self, _fresh: bool) -> Result<Arc<dyn PlusSigner>, String> {
        let sec1 = self.0.create().map_err(|e| e.to_string())?;
        self.signer(&sec1)
    }

    fn set_aside(&self, _now: u64) -> Result<(), String> {
        Ok(())
    }
}

/// Mousse Plus for the app: one per process, next to the engine.
#[derive(uniffi::Object)]
pub struct PhonePlus {
    plus: Arc<Plus>,
    runtime: &'static Runtime,
}

#[uniffi::export]
impl PhonePlus {
    /// `url` is the Plus origin (empty for [`DEFAULT_PLUS_URL`]); `sandbox` the
    /// engine's private directory, where `plus.json` keeps the link state.
    #[uniffi::constructor]
    pub fn new(
        url: String,
        sandbox: String,
        key: Box<dyn PlatformPlusKey>,
    ) -> Result<Arc<Self>, PlusError> {
        let runtime = crate::pairing::runtime().map_err(|e| PlusError::Local {
            detail: format!("runtime: {e:?}"),
        })?;
        Self::open(&url, Path::new(&sandbox), Arc::from(key), runtime)
    }

    /// Ask Plus for a code. The app opens `verify_url` with the code; the
    /// engine polls Plus until the user approves or denies, or it expires.
    pub fn link_start(&self) -> Result<PlusLinkStarted, PlusError> {
        let _entered = self.runtime.enter();
        let link = self.runtime.block_on(self.plus.link_start())?;
        Ok(PlusLinkStarted {
            user_code: link.user_code,
            verify_url: link.verify_url,
            expires_at: link.expires_at,
            poll_ms: link.poll_ms,
        })
    }

    /// The link state, at once, from what the engine stored.
    pub fn link_status(&self) -> PlusLinkState {
        state_of(&self.plus.status())
    }

    /// Stop polling and forget the link in progress.
    pub fn link_cancel(&self) -> Result<(), PlusError> {
        Ok(self.plus.link_cancel()?)
    }

    /// Unlink this phone from the account: Plus stops serving it.
    pub fn unlink(&self) -> Result<(), PlusError> {
        let _entered = self.runtime.enter();
        Ok(self.runtime.block_on(self.plus.unlink())?)
    }

    /// The account and usage, fresh from Plus (JSON, as the helper's
    /// `plus.status`: `linked`, `account`, `usage`, `fetched_at`, ...).
    pub fn account(&self) -> Result<String, PlusError> {
        let _entered = self.runtime.enter();
        let status = self.runtime.block_on(self.plus.refresh())?;
        Ok(status.to_string())
    }
}

impl PhonePlus {
    fn open(
        url: &str,
        sandbox: &Path,
        key: Arc<dyn PlatformPlusKey>,
        runtime: &'static Runtime,
    ) -> Result<Arc<Self>, PlusError> {
        let url = if url.trim().is_empty() {
            DEFAULT_PLUS_URL
        } else {
            url.trim()
        };
        let url = mousse_plus_client::check_plus_url(url)
            .map_err(|detail| PlusError::NotConfigured { detail })?;
        // Events go nowhere: the app reads the state with link_status.
        let (events, _) = tokio::sync::mpsc::unbounded_channel();
        let plus = Plus::open(
            Some(&url),
            sandbox,
            Arc::new(SystemClock::new()),
            Box::new(PlatformKeys(key)),
            Settings::default(),
            mousse_plus_client::no_log(),
            events,
        )
        .map_err(|detail| PlusError::NotConfigured { detail })?
        .ok_or_else(|| PlusError::NotConfigured {
            detail: "no Plus URL".into(),
        })?;
        {
            // Resume a link in progress and refresh the account, in the background.
            let _entered = runtime.enter();
            plus.start();
        }
        Ok(Arc::new(Self { plus, runtime }))
    }
}

fn state_of(status: &serde_json::Value) -> PlusLinkState {
    PlusLinkState {
        linked: status["linked"].as_bool().unwrap_or(false),
        pending: !status["link"].is_null(),
        link_result: status["link_result"].as_str().map(str::to_owned),
    }
}

#[cfg(test)]
mod tests;
