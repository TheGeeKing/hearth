//! Persisting the Matrix session between app runs.
//!
//! Secrets (access/refresh tokens and the passphrase that encrypts the local
//! SQLite store) live in the Windows Credential Manager via `keyring`, never in
//! plain files and never in the frontend.

use std::path::PathBuf;

use anyhow::{Context, Result};
use matrix_sdk::{
    AuthSession, Client,
    authentication::{matrix::MatrixSession, oauth::OAuthSession},
};
use rand::RngExt;
use serde::{Deserialize, Serialize};

const KEYRING_SERVICE: &str = "io.github.thegeeking.hearth";
const KEYRING_USER: &str = "session";

/// Everything needed to rebuild a logged-in client at startup.
#[derive(Serialize, Deserialize)]
pub struct StoredSession {
    pub homeserver: String,
    /// Passphrase that encrypts the SQLite store (crypto keys, room state).
    pub store_passphrase: String,
    pub auth: StoredAuth,
}

/// The login API the session came from: classic Matrix login or OAuth 2.0.
#[derive(Serialize, Deserialize)]
pub enum StoredAuth {
    Matrix(MatrixSession),
    OAuth(OAuthSession),
}

impl StoredAuth {
    pub fn from_client(client: &Client) -> Option<Self> {
        match client.session()? {
            AuthSession::Matrix(s) => Some(Self::Matrix(s)),
            AuthSession::OAuth(s) => Some(Self::OAuth(*s)),
            #[allow(unreachable_patterns)]
            _ => None,
        }
    }

    pub fn into_auth_session(self) -> AuthSession {
        match self {
            Self::Matrix(s) => s.into(),
            Self::OAuth(s) => s.into(),
        }
    }
}

fn entry() -> Result<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).context("open credential store")
}

pub fn load() -> Result<Option<StoredSession>> {
    match entry()?.get_password() {
        Ok(json) => Ok(Some(
            serde_json::from_str(&json).context("parse stored session")?,
        )),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e).context("read stored session"),
    }
}

pub fn save(session: &StoredSession) -> Result<()> {
    let json = serde_json::to_string(session)?;
    entry()?.set_password(&json).context("write stored session")
}

pub fn clear() -> Result<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e).context("delete stored session"),
    }
}

/// Re-save the session after the SDK refreshed the tokens.
pub fn update_tokens(client: &Client) -> Result<()> {
    let Some(mut stored) = load()? else {
        return Ok(());
    };
    if let Some(auth) = StoredAuth::from_client(client) {
        stored.auth = auth;
        save(&stored)?;
    }
    Ok(())
}

pub fn new_passphrase() -> String {
    let bytes: [u8; 32] = rand::rng().random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Local SQLite store directory for the logged-in account.
pub fn store_dir(app_data: PathBuf) -> PathBuf {
    app_data.join("matrix-store")
}
