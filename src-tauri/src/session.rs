//! Persisting the Matrix sessions between app runs.
//!
//! Several accounts can be signed in at once. Each one has an opaque random
//! account ID, its own credential entry and its own SQLite store directory; an
//! index lists the accounts and remembers which one is active.
//!
//! Secrets (access/refresh tokens and the passphrase that encrypts the local
//! SQLite store) live in the system credential store (see `secrets`), never in
//! the frontend.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result};
use matrix_sdk::{
    AuthSession, Client,
    authentication::{matrix::MatrixSession, oauth::OAuthSession},
};
use rand::RngExt;
use serde::{Deserialize, Serialize};

use crate::secrets;

/// Credential name of the single session older versions stored.
const LEGACY_KEYRING_USER: &str = "session";
const INDEX_KEYRING_USER: &str = "accounts";

/// How long a closing store may keep its files before we stop trying to delete them.
const STORE_CLOSES_WITHIN: Duration = Duration::from_secs(5);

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

fn session_user(id: &str) -> String {
    format!("session:{id}")
}

fn read(user: &str) -> Result<Option<String>> {
    secrets::get(user)
}

fn delete(user: &str) -> Result<()> {
    secrets::delete(user)
}

pub fn load_index() -> Result<Index> {
    Ok(saved_index()?.unwrap_or_default())
}

/// The index, or nothing when none was ever saved.
fn saved_index() -> Result<Option<Index>> {
    read(INDEX_KEYRING_USER)?
        .map(|json| serde_json::from_str(&json).context("parse account index"))
        .transpose()
}

pub fn save_index(index: &Index) -> Result<()> {
    secrets::set(INDEX_KEYRING_USER, &serde_json::to_string(index)?).context("write account index")
}

pub fn load(id: &str) -> Result<Option<StoredSession>> {
    read(&session_user(id))?
        .map(|json| serde_json::from_str(&json).context("parse stored session"))
        .transpose()
}

pub fn save(id: &str, session: &StoredSession) -> Result<()> {
    let json = serde_json::to_string(session)?;
    secrets::set(&session_user(id), &json).context("write stored session")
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

/// Delete the store folder of an account whose client was dropped.
///
/// The files close a moment after the client: the SDK's tasks hold the stores too, and
/// only let go of them when the runtime gets to run them. Windows deletes no open file, so
/// try again for a while, and never block the thread meanwhile: it may be the one those
/// tasks wait for.
pub async fn delete_store(store: &Path) -> Result<()> {
    let until = tokio::time::Instant::now() + STORE_CLOSES_WITHIN;
    loop {
        match std::fs::remove_dir_all(store) {
            Ok(()) => return Ok(()),
            // Not judged by the error: a file that closes meanwhile can be the one not found.
            Err(_) if !store.exists() => return Ok(()),
            Err(e) if tokio::time::Instant::now() >= until => {
                return Err(e).context("delete the local data");
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
}

/// The account folders nothing can open any more: a sign-out or a failed sign-in could not
/// delete them, or the app ended before it did. Call before any sign-in can start: the
/// folder of a new account is not in the index yet.
pub fn orphaned_stores(app_data: &Path) -> Result<Vec<PathBuf>> {
    Ok(orphans(app_data, saved_index()?.as_ref(), |id| {
        matches!(read(&session_user(id)), Ok(None))
    }))
}

/// A folder holds encryption keys, so it only counts as orphaned when that is certain:
/// there is an index, it doesn't list the account, and the account has no saved session.
fn orphans(
    app_data: &Path,
    index: Option<&Index>,
    has_no_session: impl Fn(&str) -> bool,
) -> Vec<PathBuf> {
    let (Some(index), Ok(folders)) = (index, std::fs::read_dir(app_data.join("accounts"))) else {
        return Vec::new();
    };
    folders
        .flatten()
        .filter(|folder| folder.file_type().is_ok_and(|t| t.is_dir()))
        .filter(|folder| {
            folder.file_name().to_str().is_some_and(|id| {
                is_account_id(id)
                    && !index.accounts.iter().any(|a| a.id == id)
                    && has_no_session(id)
            })
        })
        .map(|folder| folder.path())
        .collect()
}

/// Whether this looks like an ID made by `new_account_id`.
fn is_account_id(name: &str) -> bool {
    name.len() == 16 && name.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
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

#[cfg(test)]
mod tests {
    use matrix_sdk::test_utils::mocks::MatrixMockServer;

    use super::*;

    /// An empty folder of this test's own.
    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hearth-session-{}", new_account_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// One thread runs everything here, as when the SDK's tasks wait for the very thread
    /// that deletes: they must get their turn to close the files.
    #[tokio::test]
    async fn a_store_is_deleted_once_the_last_task_lets_go_of_it() {
        let store = temp_dir();
        let server = MatrixMockServer::new().await;
        let client = server
            .client_builder()
            .on_builder(|builder| builder.sqlite_store(&store, None))
            .build()
            .await;
        assert!(std::fs::read_dir(&store).unwrap().next().is_some());
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            drop(client);
        });

        delete_store(&store).await.unwrap();
        assert!(!store.exists());
        // Already gone: nothing to do.
        delete_store(&store).await.unwrap();
    }

    #[test]
    fn only_folders_nothing_can_open_are_orphaned() {
        let data = temp_dir();
        let [listed, saved, orphan] = ["00000000000000aa", "00000000000000bb", "00000000000000cc"];
        for name in [listed, saved, orphan, "something-else"] {
            std::fs::create_dir_all(data.join("accounts").join(name)).unwrap();
        }
        std::fs::write(data.join("accounts").join("00000000000000dd"), "a file").unwrap();
        let index = Index {
            active: None,
            accounts: vec![AccountMeta {
                id: listed.into(),
                user_id: "@a:x".into(),
            }],
        };
        let has_no_session = |id: &str| id != saved;

        assert_eq!(
            orphans(&data, Some(&index), has_no_session),
            [store_dir(&data, orphan)]
        );
        // No index at all: the credentials may be out of reach, so nothing is certain.
        assert!(orphans(&data, None, has_no_session).is_empty());
        // No account was ever added: there is no folder to look in.
        assert!(orphans(&data.join("none"), Some(&index), has_no_session).is_empty());
        std::fs::remove_dir_all(&data).unwrap();
    }
}
