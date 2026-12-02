//! Sign-in, session restore and sign-out commands.

use std::time::Duration;

use matrix_sdk::{
    Client, SqliteStoreConfig,
    authentication::oauth::{
        ClientRegistrationData,
        registration::{ApplicationType, ClientMetadata, Localized, OAuthGrantType},
    },
    encryption::{BackupDownloadStrategy, EncryptionSettings},
    reqwest::Url,
    ruma::{api::client::session::get_login_types::v3::LoginType, serde::Raw},
    utils::local_server::{LocalServerBuilder, LocalServerResponse},
    {AuthSession, SessionChange},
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

/// The logged-in client, shared by every command.
#[derive(Default)]
pub struct AppState {
    pub client: Mutex<Option<Client>>,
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
    pub user_id: String,
    pub device_id: String,
    pub homeserver: String,
}

impl UserInfo {
    fn from_client(client: &Client) -> Option<Self> {
        let meta = client.session_meta()?;
        Some(Self {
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

/// Build a client backed by an encrypted SQLite store in the app data folder.
async fn build_client(
    app: &AppHandle,
    server: Server<'_>,
    passphrase: Option<&str>,
) -> anyhow::Result<Client> {
    let store = session::store_dir(app.path().app_data_dir()?);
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

/// Start a fresh login: wipe any previous local store (it belongs to another
/// device/session) and build a client with a new store passphrase.
async fn fresh_client(app: &AppHandle, server: &str) -> anyhow::Result<(Client, String)> {
    // Before anything is wiped: an insecure server must not cost the old session.
    ensure_secure_input(server).map_err(anyhow::Error::msg)?;
    let store = session::store_dir(app.path().app_data_dir()?);
    if store.exists() {
        std::fs::remove_dir_all(&store)?;
    }
    session::clear()?;
    let passphrase = session::new_passphrase();
    let client = build_client(app, Server::UserInput(server), Some(&passphrase)).await?;
    // .well-known discovery can point a secure name at an insecure server.
    ensure_secure(&client.homeserver()).map_err(anyhow::Error::msg)?;
    Ok((client, passphrase))
}

/// Persist the session, keep it fresh, and make the client available.
async fn finish_sign_in(
    app: &AppHandle,
    state: &AppState,
    client: Client,
    passphrase: String,
) -> CmdResult<UserInfo> {
    let auth = StoredAuth::from_client(&client).ok_or("login returned no session")?;
    session::save(&StoredSession {
        homeserver: client.homeserver().to_string(),
        store_passphrase: passphrase,
        auth,
    })
    .map_err(err)?;
    activate(app, state, client).await
}

/// Watch for token refreshes / revocation and store the client in state.
async fn activate(app: &AppHandle, state: &AppState, client: Client) -> CmdResult<UserInfo> {
    let mut changes = client.subscribe_to_session_changes();
    let watched = client.clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Ok(change) = changes.recv().await {
            match change {
                SessionChange::TokensRefreshed => {
                    if let Err(e) = session::update_tokens(&watched) {
                        tracing::warn!("could not save refreshed tokens: {e:#}");
                    }
                }
                SessionChange::UnknownToken(_) => {
                    let _ = app_handle.emit("session-expired", ());
                }
            }
        }
    });

    let info = UserInfo::from_client(&client).ok_or("client has no session")?;
    *state.client.lock().await = Some(client);
    Ok(info)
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
    let (client, passphrase) = fresh_client(&app, &server).await.map_err(err)?;
    client
        .matrix_auth()
        .login_username(username.trim(), &password)
        .initial_device_display_name(CLIENT_NAME)
        .send()
        .await
        .map_err(|e| format!("Login failed: {e}"))?;
    finish_sign_in(&app, &state, client, passphrase).await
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
    let (client, passphrase) = fresh_client(&app, &server).await.map_err(err)?;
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
        .map_err(|e| format!("Sign-in failed: {e}"))?;
    finish_sign_in(&app, &state, client, passphrase).await
}

/// Called at startup: rebuild the client from the stored session, if any.
#[tauri::command]
pub async fn restore_session(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<Option<UserInfo>> {
    if let Some(client) = state.client.lock().await.as_ref() {
        return Ok(UserInfo::from_client(client));
    }
    let Some(stored) = session::load().map_err(err)? else {
        return Ok(None);
    };

    let client = build_client(
        &app,
        Server::Resolved(&stored.homeserver),
        Some(&stored.store_passphrase),
    )
    .await
    .map_err(err)?;
    let auth: AuthSession = stored.auth.into_auth_session();
    client
        .restore_session(auth)
        .await
        .map_err(|e| format!("Could not restore session: {e}"))?;
    activate(&app, &state, client).await.map(Some)
}

/// Sign out on the server, then forget the session and local data.
#[tauri::command]
pub async fn logout(
    app: AppHandle,
    state: State<'_, AppState>,
    chat: State<'_, crate::rooms::ChatState>,
    crypto: State<'_, crate::crypto::CryptoState>,
) -> CmdResult<()> {
    chat.shutdown().await;
    crypto.shutdown().await;
    if let Some(client) = state.client.lock().await.take() {
        // Best effort: still clear local data if the server is unreachable.
        if let Err(e) = client.logout().await {
            tracing::warn!("server logout failed: {e}");
        }
    }
    session::clear().map_err(err)?;
    let store = session::store_dir(app.path().app_data_dir().map_err(err)?);
    if store.exists() {
        std::fs::remove_dir_all(store).map_err(err)?;
    }
    Ok(())
}
