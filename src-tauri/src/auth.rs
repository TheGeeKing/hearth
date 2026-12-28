//! Sign-in, session restore and sign-out commands.

use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex as StdMutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

#[cfg(not(target_os = "android"))]
use matrix_sdk::utils::local_server::{LocalServerBuilder, LocalServerResponse};
use matrix_sdk::{
    Client, SessionChange, SqliteStoreConfig,
    authentication::oauth::{
        ClientRegistrationData, OAuthAuthorizationData,
        registration::{ApplicationType, ClientMetadata, Localized, OAuthGrantType},
    },
    encryption::{BackupDownloadStrategy, EncryptionSettings},
    reqwest::Url,
    ruma::{
        OwnedDeviceId, OwnedUserId, api::client::session::get_login_types::v3::LoginType,
        serde::Raw,
    },
    utils::UrlOrQuery,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{Mutex, broadcast};

use crate::{
    background::{self, Loaded},
    session::{self, StoredAuth, StoredSession},
};

/// Name shown on the consent screen and in the user's device list.
pub(crate) const CLIENT_NAME: &str = "Hearth";
/// Home page advertised to the OAuth server during client registration, shown
/// on the consent screen so users can tell which app they are authorizing.
// On Android the redirect scheme must be the reverse of this host (io.github.thegeeking.*).
#[cfg(target_os = "android")]
const CLIENT_URI: &str = "https://thegeeking.github.io/hearth";
#[cfg(not(target_os = "android"))]
const CLIENT_URI: &str = "https://github.com/TheGeeKing/hearth";
/// How long we wait for the user to finish signing in in the browser.
const OAUTH_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// The active account's client, shared by every command.
///
/// Several accounts can be signed in; the other ones sync in the background
/// (see `background`) until the user switches to them.
#[derive(Default)]
pub struct AppState {
    pub client: Mutex<Option<Client>>,
    /// ID of the account `client` belongs to.
    active_id: Mutex<Option<String>>,
    /// Every account opened in this run, active or syncing in the background.
    pub(crate) accounts: Mutex<HashMap<String, Loaded>>,
    /// Held while the active account changes, or something is done to it that must
    /// not hit the next one: switching, signing in or out, the end of a session.
    pub(crate) switching: Mutex<()>,
    /// Accounts whose session the server ended, until they are signed in again.
    ended: StdMutex<HashSet<String>>,
    /// Accounts being signed out: still saved until the server was told, but nothing
    /// may open them again.
    leaving: StdMutex<HashSet<String>>,
    /// Whether this run looked for account folders an earlier one left behind.
    swept: AtomicBool,
}

impl AppState {
    /// ID of the active account.
    pub async fn active_account_id(&self) -> Option<String> {
        self.active_id.lock().await.clone()
    }

    fn ended(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.ended.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn leaving(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.leaving.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether an account is signed in, and not on its way out.
    pub(crate) fn may_open(&self, index: &session::Index, id: &str) -> bool {
        index.accounts.iter().any(|a| a.id == id) && !self.leaving().contains(id)
    }

    /// The server accepts this account again, or it is gone.
    pub(crate) fn clear_ended(&self, id: &str) {
        self.ended().remove(id);
    }

    /// What the UI is told about an account.
    fn info(&self, id: &str, client: &Client) -> Option<UserInfo> {
        let meta = client.session_meta()?;
        Some(UserInfo {
            account_id: id.to_owned(),
            user_id: meta.user_id.to_string(),
            device_id: meta.device_id.to_string(),
            homeserver: client.homeserver().to_string(),
            session_ended: self.ended().contains(id),
        })
    }

    pub async fn is_active(&self, id: &str) -> bool {
        self.active_id.lock().await.as_deref() == Some(id)
    }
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
    /// The server is known to have ended its session, maybe while the account was
    /// in the background.
    pub session_ended: bool,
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
    let client = builder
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
        .await?;
    client
        .set_media_fetcher(Arc::new(crate::media::FewRetries))
        .await;
    Ok(client)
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
    async fn discard(self) {
        drop(self.client);
        if let Err(e) = session::delete_store(&self.store).await {
            tracing::warn!("could not delete the data of a failed sign-in: {e:#}");
        }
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
        fresh.discard().await;
        return Err(anyhow::Error::msg(e));
    }
    Ok(fresh)
}

/// Persist the new account, make it the active one and make the client available.
async fn finish_sign_in(app: &AppHandle, state: &AppState, fresh: Fresh) -> CmdResult<UserInfo> {
    let _switching = state.switching.lock().await;
    match register(&fresh) {
        Ok(()) => {
            let Fresh { client, id, .. } = fresh;
            persist_tokens(&client, &id)?;
            track(app, state, &id, client).await;
            activate(app, state, &id).await
        }
        Err(e) => {
            // Don't leave a stray device behind on the server.
            let _ = fresh.client.logout().await;
            let _ = session::clear(&fresh.id);
            fresh.discard().await;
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

/// Stop everything tied to the active account: sync, open rooms and
/// verification. Its client stays in `accounts`. Returns the account's ID.
async fn deactivate(app: &AppHandle, state: &AppState) -> Option<String> {
    app.state::<crate::rooms::ChatState>().shutdown().await;
    app.state::<crate::spaces::SpaceHomes>().clear().await;
    app.state::<crate::search_index::SearchState>()
        .detach()
        .await;
    app.state::<crate::crypto::CryptoState>().shutdown().await;
    *state.client.lock().await = None;
    state.active_id.lock().await.take()
}

/// Call `on_expired` each time the server rejects the session for good.
///
/// The SDK's channel holds a single event, and every request that fails on a dead
/// session sends one: missing some is normal. The newest is still delivered next,
/// so a lag must not end the loop, or the expiry would never be reported.
async fn watch_session<F: Future<Output = ()>>(
    mut changes: broadcast::Receiver<SessionChange>,
    on_expired: impl Fn() -> F,
) {
    loop {
        match changes.recv().await {
            Ok(SessionChange::UnknownToken(_)) => on_expired().await,
            // Saved by the callback set in `save_renewed_tokens`.
            Ok(SessionChange::TokensRefreshed) => {}
            Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => break,
        }
    }
}

/// Save the tokens each time the SDK renews them.
///
/// The SDK calls this during the refresh itself. The server may accept a refresh
/// token only once, so a renewed one that is not saved ends the session at the
/// next launch.
fn save_renewed_tokens(
    client: &Client,
    save: impl Fn(&Client) -> anyhow::Result<()> + Send + Sync + 'static,
) -> matrix_sdk::Result<()> {
    client.set_session_callbacks(
        // Only used when several processes share a session, which Hearth never does.
        Box::new(|client| {
            client
                .session_tokens()
                .ok_or_else(|| "the client has no session".into())
        }),
        Box::new(move |client| {
            save(&client)
                .or_else(|e| {
                    tracing::warn!("could not save renewed tokens, trying again: {e:#}");
                    save(&client)
                })
                .map_err(Into::into)
        }),
    )
}

/// Keep the saved session of this account up to date with its client.
fn persist_tokens(client: &Client, id: &str) -> CmdResult<()> {
    let id = id.to_owned();
    save_renewed_tokens(client, move |client| session::update_tokens(&id, client)).map_err(err)
}

/// Register a signed-in client: desktop notifications, and a watcher for
/// revocation.
async fn track(app: &AppHandle, state: &AppState, id: &str, client: Client) {
    crate::notifications::register(&client, app.clone(), id.to_owned()).await;
    crate::knocking::register(&client, app.clone(), id.to_owned());

    let changes = client.subscribe_to_session_changes();
    let app_handle = app.clone();
    let watched_id = id.to_owned();
    let watcher = tauri::async_runtime::spawn(async move {
        watch_session(changes, || expired(&app_handle, &watched_id)).await;
    });
    state
        .accounts
        .lock()
        .await
        .insert(id.to_owned(), Loaded::new(client, watcher));
}

/// The server ended this account's session: stop syncing it, which can only fail
/// from now on, and tell the UI. Nothing is deleted: that waits for the user to
/// sign out.
async fn expired(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    // The account must not change between the check and stopping its sync.
    let _switching = state.switching.lock().await;
    state.ended().insert(id.to_owned());
    if state.is_active(id).await {
        let _ = app.emit("session-expired", id);
        app.state::<crate::rooms::ChatState>().stop_sync().await;
        // Decrypted copies: they must not stay behind while nobody is signed in.
        crate::media::clear_opened_files(app);
        return;
    }
    background::stop(app, id).await;
    let user_id = session::load_index()
        .ok()
        .and_then(|i| i.accounts.into_iter().find(|a| a.id == id))
        .map(|a| a.user_id);
    let _ = app.emit("account-expired", user_id);
}

/// Close an account, active or not, without touching what is saved, so that it can
/// be opened again from its saved session.
pub(crate) async fn close(app: &AppHandle, state: &AppState, id: &str) {
    if state.is_active(id).await {
        deactivate(app, state).await;
    } else {
        background::stop(app, id).await;
    }
    if let Some(loaded) = state.accounts.lock().await.remove(id) {
        loaded.watcher.abort();
    }
}

/// Open an account that was closed as the active one. When that fails it stays the
/// active one, without a client: opening it can be tried again, and signing out
/// deletes its data.
pub(crate) async fn open_active(
    app: &AppHandle,
    state: &AppState,
    id: &str,
) -> CmdResult<UserInfo> {
    *state.active_id.lock().await = Some(id.to_owned());
    load_client(app, id).await?;
    activate(app, state, id).await
}

/// Delete an account's saved session and mutes. Its store is left to the caller.
fn forget(app: &AppHandle, id: &str) {
    crate::media::clear_opened_files(app);
    if let Ok(mut index) = session::load_index() {
        if let Some(account) = index.accounts.iter().find(|a| a.id == id)
            && let Err(e) = crate::settings::forget_mutes(app, &account.user_id)
        {
            tracing::warn!("could not delete the mutes of account {id}: {e:#}");
        }
        index.remove(id);
        let _ = session::save_index(&index);
    }
    let _ = session::clear(id);
}

/// Delete the account folders an earlier run could not delete, once per run. Call before
/// anyone can sign in (see `session::orphaned_stores`).
fn sweep_orphaned_stores(state: &AppState, app_data: &std::path::Path) {
    if state.swept.swap(true, Ordering::SeqCst) {
        return;
    }
    let orphans = match session::orphaned_stores(app_data) {
        Ok(orphans) => orphans,
        Err(e) => return tracing::warn!("could not look for old account data: {e:#}"),
    };
    // Not awaited: it must not hold up the start.
    tauri::async_runtime::spawn(async move {
        for store in orphans {
            match session::delete_store(&store).await {
                Ok(()) => tracing::info!("deleted the data of an account that was signed out"),
                Err(e) => tracing::warn!("could not delete old account data: {e:#}"),
            }
        }
    });
}

/// Make an opened account the active one. The previous active account moves to
/// background sync.
pub(crate) async fn activate(app: &AppHandle, state: &AppState, id: &str) -> CmdResult<UserInfo> {
    let client = state
        .accounts
        .lock()
        .await
        .get(id)
        .map(|l| l.client.clone())
        .ok_or("Unknown account")?;
    let info = state.info(id, &client).ok_or("client has no session")?;
    // A client never runs two sync services: take it off the background first.
    background::stop(app, id).await;
    let previous = deactivate(app, state).await;
    *state.active_id.lock().await = Some(id.to_owned());
    *state.client.lock().await = Some(client);
    if let Some(previous) = previous.filter(|p| p != id) {
        background::start(app, &previous).await;
    }
    Ok(info)
}

/// The client of a signed-in account, rebuilt from its stored session the first
/// time it is needed in this run.
pub(crate) async fn load_client(app: &AppHandle, id: &str) -> CmdResult<Client> {
    let state = app.state::<AppState>();
    if let Some(loaded) = state.accounts.lock().await.get(id) {
        return Ok(loaded.client.clone());
    }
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
    // Before the session is restored: that already sends requests.
    persist_tokens(&client, id)?;
    client
        .restore_session(stored.auth.into_auth_session())
        .await
        .map_err(|e| format!("Could not restore session: {e}"))?;
    track(app, &state, id, client.clone()).await;
    Ok(client)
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
        fresh.discard().await;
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

#[cfg(not(target_os = "android"))]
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
    if let Err(e) = oauth_flow(&app, &fresh.client, None).await {
        fresh.discard().await;
        return Err(e);
    }
    finish_sign_in(&app, &state, fresh).await
}

/// Ask the server for the page where the user signs in. `same` is the account and
/// device to sign in again; without it, the user picks an account for a new device.
pub(crate) async fn authorization(
    client: &Client,
    redirect_uri: Url,
    same: Option<(&OwnedUserId, &OwnedDeviceId)>,
) -> CmdResult<OAuthAuthorizationData> {
    let registration = client_metadata(redirect_uri.clone()).map_err(err)?;
    let device_id = same.map(|(_, device_id)| device_id.clone());
    let mut login = client
        .oauth()
        .login(redirect_uri, device_id, Some(registration), None);
    if let Some((user_id, _)) = same {
        login = login.user_id_hint(user_id);
    }
    login
        .build()
        .await
        .map_err(|e| format!("Could not start sign-in: {e}"))
}

/// The browser round trip of an OAuth sign-in. See `authorization` for `same`.
pub(crate) async fn oauth_flow(
    app: &AppHandle,
    client: &Client,
    same: Option<(&OwnedUserId, &OwnedDeviceId)>,
) -> CmdResult<()> {
    let oauth = client.oauth();

    let (redirect_uri, redirect) = oauth_redirect().await?;

    let auth_data = authorization(client, redirect_uri, same).await?;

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
        .finish_login(query)
        .await
        .map_err(|e| format!("Sign-in failed: {e}"))
}

type Redirect = std::pin::Pin<Box<dyn std::future::Future<Output = Option<UrlOrQuery>> + Send>>;

/// Where the browser sends the user back: a temporary localhost server on desktop.
#[cfg(not(target_os = "android"))]
async fn oauth_redirect() -> CmdResult<(Url, Redirect)> {
    let (uri, handle) = LocalServerBuilder::new()
        .response(LocalServerResponse::Html(OAUTH_DONE_PAGE.to_owned()))
        .spawn()
        .await
        .map_err(err)?;
    Ok((uri, Box::pin(async move { handle.await.map(Into::into) })))
}

/// On Android the browser sits in front of the app, which a loopback server
/// cannot serve reliably, so the user comes back through a custom link that
/// MainActivity hands to the bridge.
#[cfg(target_os = "android")]
async fn oauth_redirect() -> CmdResult<(Url, Redirect)> {
    let uri = Url::parse("io.github.thegeeking.hearth:/oauth").map_err(err)?;
    // Forget a stale redirect from an earlier attempt.
    let _ = crate::android_bridge::take_oauth_redirect();
    Ok((
        uri,
        Box::pin(async {
            loop {
                if let Ok(Some(url)) = crate::android_bridge::take_oauth_redirect() {
                    return Url::parse(&url).ok().map(UrlOrQuery::Url);
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        }),
    ))
}

/// Called at startup: rebuild the active account's client from its stored
/// session, if any, and start syncing the other accounts in the background.
#[tauri::command]
pub async fn restore_session(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<Option<UserInfo>> {
    let _switching = state.switching.lock().await;
    if let (Some(client), Some(id)) = (
        state.client.lock().await.as_ref(),
        state.active_id.lock().await.as_ref(),
    ) {
        return Ok(state.info(id, client));
    }
    let data = app_data(&app)?;
    session::migrate_legacy(&data).map_err(err)?;
    sweep_orphaned_stores(&state, &data);
    let Some(id) = session::load_index().map_err(err)?.active_id() else {
        return Ok(None);
    };
    if let Err(e) = load_client(&app, &id).await {
        // No account is open: replace any filter saved by an earlier run, or the push
        // receiver would go on showing notifications for it.
        crate::push::sync_filter_now(&app).await;
        return Err(e);
    }
    let info = activate(&app, &state, &id).await?;
    tauri::async_runtime::spawn(background::start_all(app));
    Ok(Some(info))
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
    let _switching = state.switching.lock().await;
    let mut index = session::load_index().map_err(err)?;
    if !state.may_open(&index, &account_id) {
        return Err("Unknown account".into());
    }
    if state.active_id.lock().await.as_deref() == Some(account_id.as_str())
        && let Some(client) = state.client.lock().await.as_ref()
    {
        return state
            .info(&account_id, client)
            .ok_or_else(|| "no session".into());
    }
    load_client(&app, &account_id).await?;
    let info = activate(&app, &state, &account_id).await?;
    index.active = Some(account_id);
    session::save_index(&index).map_err(err)?;
    Ok(info)
}

/// Sign the active account out on the server, then forget its session and
/// local data. Other accounts stay signed in; `restore_session` opens the next one.
#[tauri::command]
pub async fn logout(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    let switching = state.switching.lock().await;
    let Some(id) = deactivate(&app, &state).await else {
        return Ok(());
    };
    let loaded = state.accounts.lock().await.remove(&id);
    state.leaving().insert(id.clone());
    // Not held for the request: a slow server must not block the other accounts.
    drop(switching);
    if let Some(loaded) = loaded {
        loaded.watcher.abort();
        // Best effort: still clear local data if the server is unreachable.
        if let Err(e) = loaded.client.logout().await {
            tracing::warn!("server logout failed: {e}");
        }
    }
    let switching = state.switching.lock().await;
    forget(&app, &id);
    state.clear_ended(&id);
    crate::background::update_keep_alive(&app);
    // Not held for the deletion either, which may have to wait for the store to close.
    drop(switching);
    let deleted = match app_data(&app) {
        Ok(data) => session::delete_store(&session::store_dir(&data, &id)).await,
        Err(e) => Err(anyhow::Error::msg(e)),
    };
    if let Err(e) = deleted {
        // The next start tries again.
        tracing::warn!("could not delete the local data of account {id}: {e:#}");
    }
    state.leaving().remove(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn an_account_on_its_way_out_is_not_opened_again() {
        let state = AppState::default();
        let index = session::Index {
            accounts: vec![session::AccountMeta {
                id: "a".into(),
                user_id: "@a:x".into(),
            }],
            ..Default::default()
        };
        assert!(state.may_open(&index, "a"));
        assert!(!state.may_open(&index, "b"));
        state.leaving().insert("a".into());
        assert!(!state.may_open(&index, "a"));
    }

    use matrix_sdk::test_utils::mocks::MatrixMockServer;
    use serde_json::json;
    use wiremock::{
        Mock, ResponseTemplate,
        matchers::{method, path},
    };

    use super::*;

    /// Several requests fail together on a dead session: the channel holds one
    /// event, so the watcher lags. It must report the expiry all the same.
    #[tokio::test]
    async fn an_expiry_is_reported_when_many_requests_fail_at_once() {
        let (sender, changes) = broadcast::channel(1);
        let expired = AtomicUsize::new(0);
        for _ in 0..3 {
            sender
                .send(SessionChange::UnknownToken(Default::default()))
                .unwrap();
        }
        drop(sender);
        watch_session(changes, || async {
            expired.fetch_add(1, Ordering::SeqCst);
        })
        .await;
        assert_eq!(expired.load(Ordering::SeqCst), 1);
    }

    /// Nobody listens to session changes here: the renewed tokens are saved by
    /// the refresh itself, and a write that fails once is tried again.
    #[tokio::test]
    async fn renewed_tokens_are_saved_by_the_refresh() {
        let server = MatrixMockServer::new().await;
        Mock::given(method("POST"))
            .and(path("/_matrix/client/v3/refresh"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "access_token": "new-access",
                "refresh_token": "new-refresh",
            })))
            .expect(1)
            .mount(server.server())
            .await;
        let signed_in = server.client_builder().build().await;
        let mut session = signed_in.matrix_auth().session().unwrap();
        session.tokens.refresh_token = Some("old-refresh".to_owned());
        let client = server.client_builder().unlogged().build().await;

        let tries = AtomicUsize::new(0);
        let saved = Arc::new(StdMutex::new(None));
        let store = saved.clone();
        save_renewed_tokens(&client, move |client| {
            if tries.fetch_add(1, Ordering::SeqCst) == 0 {
                anyhow::bail!("the credential store is busy");
            }
            *store.lock().unwrap() = client.session_tokens();
            Ok(())
        })
        .unwrap();
        client.restore_session(session).await.unwrap();
        client.refresh_access_token().await.unwrap();

        let saved = saved.lock().unwrap().clone().expect("tokens were saved");
        assert_eq!(saved.access_token, "new-access");
        assert_eq!(saved.refresh_token.as_deref(), Some("new-refresh"));
    }
}
