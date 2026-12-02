//! Sign-in, session restore and sign-out commands.

use std::time::Duration;

use matrix_sdk::{
    Client, SessionChange, SqliteStoreConfig,
    authentication::oauth::{
        ClientRegistrationData,
        registration::{ApplicationType, ClientMetadata, Localized, OAuthGrantType},
    },
    encryption::{BackupDownloadStrategy, EncryptionSettings},
    reqwest::Url,
    ruma::{api::client::session::get_login_types::v3::LoginType, serde::Raw},
    utils::local_server::{LocalServerBuilder, LocalServerResponse},
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

use crate::session::{self, StoredAuth, StoredSession};

/// Name shown on the consent screen and in the user's device list.
const CLIENT_NAME: &str = "Hearth";
/// Home page advertised to the OAuth server during client registration, shown
/// on the consent screen so users can tell which app they are authorizing.
const CLIENT_URI: &str = "https://github.com/TheGeeKing/hearth";
/// How long we wait for the user to finish signing in in the browser.
const OAUTH_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// The active account's client, shared by every command.
///
/// Several accounts can be signed in; the other ones are only stored (see
/// `session`) until the user switches to them.
#[derive(Default)]
pub struct AppState {
    pub client: Mutex<Option<Client>>,
    /// ID of the account `client` belongs to.
    active_id: Mutex<Option<String>>,
    /// Watches the active client for token refreshes and revocation.
    watcher: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// What the sign-in screen needs to know about a homeserver.
#[derive(Serialize)]
pub struct HomeserverInfo {
    /// Resolved homeserver URL (after .well-known discovery).
    pub homeserver: String,
    /// Legacy Matrix login flows the server accepts ("password", "sso", ...).
    pub login_flows: Vec<String>,
    /// Whether the server supports the next-gen OAuth 2.0 / OIDC login.
    pub supports_oauth: bool,
}

/// The signed-in account, as shown to the frontend.
#[derive(Serialize)]
pub struct UserInfo {
    /// Local ID of the account (not the Matrix user ID).
    pub account_id: String,
    pub user_id: String,
    pub device_id: String,
    pub homeserver: String,
}

impl UserInfo {
    fn from_client(account_id: &str, client: &Client) -> Option<Self> {
        let meta = client.session_meta()?;
        Some(Self {
            account_id: account_id.to_owned(),
            user_id: meta.user_id.to_string(),
            device_id: meta.device_id.to_string(),
            homeserver: client.homeserver().to_string(),
        })
    }
}

/// Where the client should connect.
enum Server<'a> {
    /// What the user typed ("matrix.org", a URL...): resolved via .well-known.
    UserInput(&'a str),
    /// An already-resolved homeserver URL, e.g. from a stored session.
    Resolved(&'a str),
}

/// Passwords and tokens must not cross the network in the clear: only https
/// homeservers are accepted, plus plain http on this machine for development.
pub(crate) fn ensure_secure(url: &Url) -> Result<(), String> {
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    let local = host == "localhost"
        || host.ends_with(".localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    match url.scheme() {
        "https" => Ok(()),
        "http" if local => Ok(()),
        _ => {
            Err("This server doesn't use a secure (https) connection, so it can't be used.".into())
        }
    }
}

/// Check what the user typed: a full URL must be secure. A bare server name
/// ("matrix.org") is looked up over https.
pub(crate) fn ensure_secure_input(input: &str) -> Result<(), String> {
    let input = input.trim();
    if !input.contains("://") {
        return Ok(());
    }
    let url = Url::parse(input).map_err(|_| "That isn't a valid server address.".to_owned())?;
    ensure_secure(&url)
}

fn app_data(app: &AppHandle) -> CmdResult<std::path::PathBuf> {
    app.path().app_data_dir().map_err(err)
}

/// Build a client backed by an encrypted SQLite store in `store`.
async fn build_client(
    store: std::path::PathBuf,
    server: Server<'_>,
    passphrase: Option<&str>,
) -> anyhow::Result<Client> {
    let builder = match server {
        Server::UserInput(s) => Client::builder().server_name_or_homeserver_url(s.trim()),
        Server::Resolved(url) => Client::builder().homeserver_url(url),
    };
    Ok(builder
        .with_encryption_settings(EncryptionSettings {
            // Brand-new accounts get a cross-signing identity right away.
            auto_enable_cross_signing: true,
            // Fetch a room key from the server-side backup when a message
            // can't be decrypted (needs the recovery key or a verified device).
            backup_download_strategy: BackupDownloadStrategy::AfterDecryptionFailure,
            auto_enable_backups: true,
        })
        // The SDK opens several SQLite stores (state, crypto, event cache,
        // media), each with a pool of 4 connections per CPU core and a 2 MiB
        // page cache per connection. A desktop chat client doesn't need that.
        .sqlite_store_with_config_and_cache_path(
            SqliteStoreConfig::with_low_memory_config(store).passphrase(passphrase),
            None::<&std::path::Path>,
        )
        .handle_refresh_tokens()
        .build()
        .await?)
}

/// A client being signed in, with its own new account ID and store folder.
/// Nothing is saved until sign-in succeeds; `discard` removes what it created.
struct Fresh {
    client: Client,
    passphrase: String,
    id: String,
    store: std::path::PathBuf,
}

impl Fresh {
    /// Abandon a failed sign-in: drop the client (closing its store) and delete the folder.
    fn discard(self) {
        drop(self.client);
        let _ = std::fs::remove_dir_all(self.store);
    }
}

/// Start signing in a new account. Other accounts and their data are untouched.
async fn fresh_client(app: &AppHandle, server: &str) -> anyhow::Result<Fresh> {
    ensure_secure_input(server).map_err(anyhow::Error::msg)?;
    let data = app.path().app_data_dir()?;
    session::migrate_legacy(&data)?;
    let id = session::new_account_id();
    let store = session::store_dir(&data, &id);
    let passphrase = session::new_passphrase();
    let client = build_client(store.clone(), Server::UserInput(server), Some(&passphrase)).await?;
    let fresh = Fresh {
        client,
        passphrase,
        id,
        store,
    };
    // .well-known discovery can point a secure name at an insecure server.
    if let Err(e) = ensure_secure(&fresh.client.homeserver()) {
        fresh.discard();
        return Err(anyhow::Error::msg(e));
    }
    Ok(fresh)
}

/// Persist the new account, make it the active one and make the client available.
async fn finish_sign_in(app: &AppHandle, state: &AppState, fresh: Fresh) -> CmdResult<UserInfo> {
    match register(&fresh) {
        Ok(()) => {
            let Fresh { client, id, .. } = fresh;
            activate(app, state, id, client).await
        }
        Err(e) => {
            // Don't leave a stray device behind on the server.
            let _ = fresh.client.logout().await;
            let _ = session::clear(&fresh.id);
            fresh.discard();
            Err(e)
        }
    }
}

/// Save the session and add the account to the index.
fn register(fresh: &Fresh) -> CmdResult<()> {
    let auth = StoredAuth::from_client(&fresh.client).ok_or("login returned no session")?;
    let user_id = auth.user_id();
    let mut index = session::load_index().map_err(err)?;
    if index.find_user(&user_id).is_some() {
        return Err(format!("{user_id} is already signed in."));
    }
    session::save(
        &fresh.id,
        &StoredSession {
            homeserver: fresh.client.homeserver().to_string(),
            store_passphrase: fresh.passphrase.clone(),
            auth,
        },
    )
    .map_err(err)?;
    index.accounts.push(session::AccountMeta {
        id: fresh.id.clone(),
        user_id,
    });
    index.active = Some(fresh.id.clone());
    session::save_index(&index).map_err(err)
}

/// Stop everything tied to the active account: sync, open rooms, verification
/// and the token watcher. The client itself is dropped by the caller.
async fn deactivate(app: &AppHandle, state: &AppState) {
    app.state::<crate::rooms::ChatState>().shutdown().await;
    app.state::<crate::crypto::CryptoState>().shutdown().await;
    if let Some(watcher) = state.watcher.lock().await.take() {
        watcher.abort();
    }
    *state.client.lock().await = None;
    *state.active_id.lock().await = None;
}

/// Make `client` the active account: watch it for token refreshes / revocation
/// and store it in state, replacing (and shutting down) any previous one.
async fn activate(
    app: &AppHandle,
    state: &AppState,
    id: String,
    client: Client,
) -> CmdResult<UserInfo> {
    let info = UserInfo::from_client(&id, &client).ok_or("client has no session")?;
    deactivate(app, state).await;

    let mut changes = client.subscribe_to_session_changes();
    let watched = client.clone();
    let app_handle = app.clone();
    let watched_id = id.clone();
    let watcher = tauri::async_runtime::spawn(async move {
        while let Ok(change) = changes.recv().await {
            match change {
                SessionChange::TokensRefreshed => {
                    if let Err(e) = session::update_tokens(&watched_id, &watched) {
                        tracing::warn!("could not save refreshed tokens: {e:#}");
                    }
                }
                SessionChange::UnknownToken(_) => {
                    let _ = app_handle.emit("session-expired", ());
                }
            }
        }
    });

    *state.watcher.lock().await = Some(watcher);
    *state.active_id.lock().await = Some(id);
    *state.client.lock().await = Some(client);
    Ok(info)
}

/// Rebuild an account's client from its stored session and make it active.
async fn open_account(app: &AppHandle, state: &AppState, id: &str) -> CmdResult<UserInfo> {
    let stored = session::load(id)
        .map_err(err)?
        .ok_or("This account's session is missing. Sign in again.")?;
    let client = build_client(
        session::store_dir(&app_data(app)?, id),
        Server::Resolved(&stored.homeserver),
        Some(&stored.store_passphrase),
    )
    .await
    .map_err(err)?;
    client
        .restore_session(stored.auth.into_auth_session())
        .await
        .map_err(|e| format!("Could not restore session: {e}"))?;
    activate(app, state, id.to_owned(), client).await
}

/// Resolve a server name (e.g. "matrix.org") or URL and list how users can sign in.
#[tauri::command]
pub async fn check_homeserver(server: String) -> CmdResult<HomeserverInfo> {
    ensure_secure_input(&server)?;
    let client = Client::builder()
        .server_name_or_homeserver_url(server.trim())
        .build()
        .await
        .map_err(|e| format!("Could not reach homeserver: {e}"))?;
    ensure_secure(&client.homeserver())?;

    let login_flows = client
        .matrix_auth()
        .get_login_types()
        .await
        .map(|res| {
            res.flows
                .iter()
                .map(|flow| match flow {
                    LoginType::Password(_) => "password".to_owned(),
                    LoginType::Sso(_) => "sso".to_owned(),
                    LoginType::Token(_) => "token".to_owned(),
                    other => other.login_type().to_owned(),
                })
                .collect()
        })
        .unwrap_or_default();

    let supports_oauth = client.oauth().server_metadata().await.is_ok();

    Ok(HomeserverInfo {
        homeserver: client.homeserver().to_string(),
        login_flows,
        supports_oauth,
    })
}

/// Classic username + password login (servers without OAuth).
#[tauri::command]
pub async fn login_password(
    app: AppHandle,
    state: State<'_, AppState>,
    server: String,
    username: String,
    password: String,
) -> CmdResult<UserInfo> {
    let fresh = fresh_client(&app, &server).await.map_err(err)?;
    let login = fresh
        .client
        .matrix_auth()
        .login_username(username.trim(), &password)
        .initial_device_display_name(CLIENT_NAME)
        .send()
        .await;
    if let Err(e) = login {
        fresh.discard();
        return Err(format!("Login failed: {e}"));
    }
    finish_sign_in(&app, &state, fresh).await
}

pub(crate) fn client_metadata(redirect_uri: Url) -> anyhow::Result<ClientRegistrationData> {
    let mut metadata = ClientMetadata::new(
        ApplicationType::Native,
        vec![OAuthGrantType::AuthorizationCode {
            redirect_uris: vec![redirect_uri],
        }],
        Localized::new(Url::parse(CLIENT_URI)?, None),
    );
    metadata.client_name = Some(Localized::new(CLIENT_NAME.to_owned(), None));
    Ok(Raw::new(&metadata)?.into())
}

const OAUTH_DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Signed in</title>\
<body style=\"font-family:system-ui;text-align:center;padding-top:4rem\">\
<h1>You can close this tab</h1><p>Return to the app to continue.</p></body>";

/// OAuth 2.0 / OIDC login: opens the system browser and catches the redirect
/// on a temporary localhost server.
#[tauri::command]
pub async fn login_oauth(
    app: AppHandle,
    state: State<'_, AppState>,
    server: String,
) -> CmdResult<UserInfo> {
    let fresh = fresh_client(&app, &server).await.map_err(err)?;
    if let Err(e) = oauth_flow(&app, &fresh.client).await {
        fresh.discard();
        return Err(e);
    }
    finish_sign_in(&app, &state, fresh).await
}

/// The browser round trip of an OAuth sign-in.
async fn oauth_flow(app: &AppHandle, client: &Client) -> CmdResult<()> {
    let oauth = client.oauth();

    let (redirect_uri, redirect) = LocalServerBuilder::new()
        .response(LocalServerResponse::Html(OAUTH_DONE_PAGE.to_owned()))
        .spawn()
        .await
        .map_err(err)?;

    let registration = client_metadata(redirect_uri.clone()).map_err(err)?;
    let auth_data = oauth
        .login(redirect_uri, None, Some(registration), None)
        .build()
        .await
        .map_err(|e| format!("Could not start sign-in: {e}"))?;

    app.opener()
        .open_url(auth_data.url.as_str(), None::<&str>)
        .map_err(|e| format!("Could not open the browser: {e}"))?;

    let query = match tokio::time::timeout(OAUTH_TIMEOUT, redirect).await {
        Ok(Some(query)) => query,
        Ok(None) => {
            oauth.abort_login(&auth_data.state).await;
            return Err("Sign-in was interrupted".into());
        }
        Err(_) => {
            oauth.abort_login(&auth_data.state).await;
            return Err("Sign-in timed out".into());
        }
    };

    oauth
        .finish_login(query.into())
        .await
        .map_err(|e| format!("Sign-in failed: {e}"))
}

/// Called at startup: rebuild the active account's client from its stored session, if any.
#[tauri::command]
pub async fn restore_session(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<Option<UserInfo>> {
    if let (Some(client), Some(id)) = (
        state.client.lock().await.as_ref(),
        state.active_id.lock().await.as_ref(),
    ) {
        return Ok(UserInfo::from_client(id, client));
    }
    session::migrate_legacy(&app_data(&app)?).map_err(err)?;
    let Some(id) = session::load_index().map_err(err)?.active_id() else {
        return Ok(None);
    };
    open_account(&app, &state, &id).await.map(Some)
}

/// An account the user is signed in to.
#[derive(Serialize)]
pub struct AccountInfo {
    pub account_id: String,
    pub user_id: String,
    pub active: bool,
}

/// Every signed-in account, in the order they were added.
#[tauri::command]
pub async fn list_accounts(state: State<'_, AppState>) -> CmdResult<Vec<AccountInfo>> {
    let index = session::load_index().map_err(err)?;
    let active = state.active_id.lock().await.clone();
    Ok(index
        .accounts
        .into_iter()
        .map(|a| AccountInfo {
            active: active.as_deref() == Some(a.id.as_str()),
            account_id: a.id,
            user_id: a.user_id,
        })
        .collect())
}

/// Make another signed-in account the active one.
#[tauri::command]
pub async fn switch_account(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> CmdResult<UserInfo> {
    let mut index = session::load_index().map_err(err)?;
    if !index.accounts.iter().any(|a| a.id == account_id) {
        return Err("Unknown account".into());
    }
    if state.active_id.lock().await.as_deref() == Some(account_id.as_str())
        && let Some(client) = state.client.lock().await.as_ref()
    {
        return UserInfo::from_client(&account_id, client).ok_or_else(|| "no session".into());
    }
    // Close the current account first: two clients must never share a store,
    // and only one account syncs at a time.
    deactivate(&app, &state).await;
    let info = open_account(&app, &state, &account_id).await?;
    index.active = Some(account_id);
    session::save_index(&index).map_err(err)?;
    Ok(info)
}

/// Sign the active account out on the server, then forget its session and
/// local data. Other accounts stay signed in; `restore_session` opens the next one.
#[tauri::command]
pub async fn logout(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    let id = state.active_id.lock().await.clone();
    let client = state.client.lock().await.clone();
    deactivate(&app, &state).await;
    if let Some(client) = client {
        // Best effort: still clear local data if the server is unreachable.
        if let Err(e) = client.logout().await {
            tracing::warn!("server logout failed: {e}");
        }
    }
    if let Some(id) = id {
        let mut index = session::load_index().map_err(err)?;
        index.remove(&id);
        session::save_index(&index).map_err(err)?;
        session::clear(&id).map_err(err)?;
        let store = session::store_dir(&app_data(&app)?, &id);
        if store.exists() {
            std::fs::remove_dir_all(store).map_err(err)?;
        }
    }
    Ok(())
}
