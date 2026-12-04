//! Persisting the Matrix sessions between app runs.
//!
//! Several accounts can be signed in at once. Each one has an opaque random
//! account ID, its own credential entry and its own SQLite store directory; an
//! index lists the accounts and remembers which one is active.
//!
//! Secrets (access/refresh tokens and the passphrase that encrypts the local
//! SQLite store) live in the system credential store via `keyring`, never in
//! plain files and never in the frontend.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use matrix_sdk::{
    AuthSession, Client,
    authentication::{matrix::MatrixSession, oauth::OAuthSession},
};
use rand::RngExt;
use serde::{Deserialize, Serialize};

pub(crate) const KEYRING_SERVICE: &str = "io.github.thegeeking.hearth";
/// Credential name of the single session older versions stored.
const LEGACY_KEYRING_USER: &str = "session";
const INDEX_KEYRING_USER: &str = "accounts";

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

    pub fn user_id(&self) -> String {
        match self {
            Self::Matrix(s) => s.meta.user_id.to_string(),
            Self::OAuth(s) => s.user.meta.user_id.to_string(),
        }
    }

    pub fn into_auth_session(self) -> AuthSession {
        match self {
            Self::Matrix(s) => s.into(),
            Self::OAuth(s) => s.into(),
        }
    }
}

/// One signed-in account, as listed in the index.
#[derive(Serialize, Deserialize, Clone)]
pub struct AccountMeta {
    pub id: String,
    pub user_id: String,
}

/// Which accounts exist and which one the app opens with.
#[derive(Serialize, Deserialize, Default)]
pub struct Index {
    pub active: Option<String>,
    pub accounts: Vec<AccountMeta>,
}

impl Index {
    /// The active account, or the first one if none is marked active.
    pub fn active_id(&self) -> Option<String> {
        self.active
            .as_ref()
            .filter(|id| self.accounts.iter().any(|a| &a.id == *id))
            .or_else(|| self.accounts.first().map(|a| &a.id))
            .cloned()
    }

    pub fn find_user(&self, user_id: &str) -> Option<&AccountMeta> {
        self.accounts.iter().find(|a| a.user_id == user_id)
    }

    /// Forget an account; the first remaining one becomes active if needed.
    pub fn remove(&mut self, id: &str) {
        self.accounts.retain(|a| a.id != id);
        self.active = self.active_id();
    }
}

/// Turn a keyring error into a readable one; the usual cause is that no
/// credential store is running (Linux without a Secret Service).
pub(crate) fn keyring_error(e: keyring::Error) -> anyhow::Error {
    match e {
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_) => anyhow::anyhow!(
            "Can't reach the system keyring. Hearth stores its keys there: on Linux, run a Secret Service such as GNOME Keyring or KWallet."
        ),
        e => e.into(),
    }
}

fn entry(user: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, user)
        .map_err(keyring_error)
        .context("open credential store")
}

fn session_user(id: &str) -> String {
    format!("session:{id}")
}

fn read(user: &str) -> Result<Option<String>> {
    match entry(user)?.get_password() {
        Ok(json) => Ok(Some(json)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(keyring_error(e)).context("read credential"),
    }
}

fn delete(user: &str) -> Result<()> {
    match entry(user)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(keyring_error(e)).context("delete credential"),
    }
}

pub fn load_index() -> Result<Index> {
    match read(INDEX_KEYRING_USER)? {
        Some(json) => serde_json::from_str(&json).context("parse account index"),
        None => Ok(Index::default()),
    }
}

pub fn save_index(index: &Index) -> Result<()> {
    entry(INDEX_KEYRING_USER)?
        .set_password(&serde_json::to_string(index)?)
        .map_err(keyring_error)
        .context("write account index")
}

pub fn load(id: &str) -> Result<Option<StoredSession>> {
    read(&session_user(id))?
        .map(|json| serde_json::from_str(&json).context("parse stored session"))
        .transpose()
}

pub fn save(id: &str, session: &StoredSession) -> Result<()> {
    let json = serde_json::to_string(session)?;
    entry(&session_user(id))?
        .set_password(&json)
        .map_err(keyring_error)
        .context("write stored session")
}

pub fn clear(id: &str) -> Result<()> {
    delete(&session_user(id))
}

/// Re-save an account's session after the SDK refreshed the tokens.
pub fn update_tokens(id: &str, client: &Client) -> Result<()> {
    let Some(mut stored) = load(id)? else {
        return Ok(());
    };
    if let Some(auth) = StoredAuth::from_client(client) {
        stored.auth = auth;
        save(id, &stored)?;
    }
    Ok(())
}

pub fn new_passphrase() -> String {
    let bytes: [u8; 32] = rand::rng().random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn new_account_id() -> String {
    let bytes: [u8; 8] = rand::rng().random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Local SQLite store directory of one account.
pub fn store_dir(app_data: &Path, id: &str) -> PathBuf {
    app_data.join("accounts").join(id)
}

/// Move the single session older versions kept (one credential, one
/// `matrix-store` folder) into the multi-account layout. Does nothing once done.
pub fn migrate_legacy(app_data: &Path) -> Result<()> {
    let Some(json) = read(LEGACY_KEYRING_USER)? else {
        return Ok(());
    };
    let stored: StoredSession = serde_json::from_str(&json).context("parse stored session")?;
    let mut index = load_index()?;
    let id = new_account_id();
    let user_id = stored.auth.user_id();

    // Move the store first: if that fails, nothing has changed yet.
    let legacy_store = app_data.join("matrix-store");
    if legacy_store.exists() {
        let target = store_dir(app_data, &id);
        std::fs::create_dir_all(target.parent().context("account folder")?)?;
        std::fs::rename(&legacy_store, &target).context(
            "move the local data: close every other Hearth window or tray icon, then try again",
        )?;
    }
    save(&id, &stored)?;
    index.accounts.push(AccountMeta {
        id: id.clone(),
        user_id,
    });
    index.active.get_or_insert(id);
    save_index(&index)?;
    delete(LEGACY_KEYRING_USER)
}
