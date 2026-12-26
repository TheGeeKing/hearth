//! Signing in again after the server ended a session, keeping this device's data.
//!
//! The new sign-in is for the same device, so the local store (encryption keys,
//! history, unsent messages) stays valid. It is done by a separate client that
//! keeps nothing: until it has fully succeeded, the account is left as it was and
//! the user can try again.

use matrix_sdk::{
    Client,
    ruma::{
        OwnedDeviceId, OwnedUserId,
        api::client::keys::{get_keys, upload_keys},
        encryption::DeviceKeys,
        serde::Raw,
    },
};
use tauri::{AppHandle, State};

use crate::{
    auth::{self, AppState, UserInfo},
    session::{self, StoredAuth, StoredSession},
};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// The account whose session ended.
struct Ended {
    account_id: String,
    stored: StoredSession,
    user_id: OwnedUserId,
    device_id: OwnedDeviceId,
    /// What other devices know this one by, signed.
    device_keys: Raw<DeviceKeys>,
}

impl Ended {
    /// The active account, read from its client and its saved session: a dead session
    /// answers no request. It must be the one the user signs in to: a password must not
    /// go to the server of another account.
    async fn active(state: &AppState, account_id: String) -> CmdResult<Self> {
        let _switching = state.switching.lock().await;
        if !state.is_active(&account_id).await {
            return Err("Another account is on screen now.".into());
        }
        let client = state.client.lock().await.clone().ok_or("Not signed in")?;
        let stored = session::load(&account_id)
            .map_err(|e| format!("{e:#}"))?
            .ok_or("This account's saved session is missing.")?;
        let meta = client.session_meta().ok_or("Not signed in")?;
        Ok(Self {
            account_id,
            stored,
            user_id: meta.user_id.clone(),
            device_id: meta.device_id.clone(),
            device_keys: own_device_keys(&client).await?,
        })
    }

    /// A client for the sign-in alone. Its store is in memory, and it uploads no keys
    /// of its own, which would replace those of this device.
    async fn temporary_client(&self) -> CmdResult<Client> {
        Client::builder()
            .homeserver_url(&self.stored.homeserver)
            .handle_refresh_tokens()
            .build()
            .await
            .map_err(err)
    }
}

async fn own_device_keys(client: &Client) -> CmdResult<Raw<DeviceKeys>> {
    let device = client
        .encryption()
        .get_own_device()
        .await
        .map_err(err)?
        .ok_or("This device's encryption keys are missing.")?;
    Ok(device.as_device_keys().to_raw())
}

/// Check that the sign-in is for the right account and device, and that the server
/// has this device's keys.
async fn confirm(
    signed_in: &Client,
    user_id: &OwnedUserId,
    device_id: &OwnedDeviceId,
    device_keys: &Raw<DeviceKeys>,
) -> CmdResult<StoredAuth> {
    // Its start-up requests must not outlive it.
    signed_in
        .encryption()
        .wait_for_e2ee_initialization_tasks()
        .await;
    let meta = signed_in
        .session_meta()
        .ok_or("The sign-in returned no session")?;
    if meta.user_id != *user_id || meta.device_id != *device_id {
        let other = meta.user_id.clone();
        // Don't leave a stray session behind on the server.
        let _ = signed_in.logout().await;
        return Err(if other == *user_id {
            "The server did not let this device keep its identity.".into()
        } else {
            format!("You signed in as {other}. Sign in as {user_id} instead.")
        });
    }
    restore_device_keys(signed_in, device_keys)
        .await
        .map_err(|e| format!("Could not check this device's encryption keys: {e}"))?;
    StoredAuth::from_client(signed_in).ok_or_else(|| "The sign-in returned no session".into())
}

/// A server that ended the session may have removed the device, and its public keys
/// with it. The SDK sends them only once per store, so nobody could encrypt for this
/// device any more: send the same ones again.
async fn restore_device_keys(signed_in: &Client, raw: &Raw<DeviceKeys>) -> CmdResult<()> {
    let ours = raw.deserialize().map_err(err)?;
    let mut query = get_keys::v3::Request::new();
    query
        .device_keys
        .insert(ours.user_id.clone(), vec![ours.device_id.clone()]);
    let answer = signed_in.send(query).await.map_err(err)?;
    let known = answer
        .device_keys
        .get(&ours.user_id)
        .and_then(|devices| devices.get(&ours.device_id))
        .and_then(|keys| keys.deserialize().ok())
        .is_some_and(|keys| keys.keys == ours.keys);
    if known {
        return Ok(());
    }
    tracing::info!("the server lost this device's keys, sending them again");
    let mut upload = upload_keys::v3::Request::new();
    upload.device_keys = Some(raw.clone());
    signed_in.send(upload).await.map_err(err)?;
    Ok(())
}

/// An earlier sign-in worked, but the account could not be opened with it: try that
/// again, with the tokens that were saved.
async fn resume(app: &AppHandle, state: &AppState, id: &str) -> CmdResult<Option<UserInfo>> {
    let _switching = state.switching.lock().await;
    if !state.is_active(id).await || state.client.lock().await.is_some() {
        return Ok(None);
    }
    auth::open_active(app, state, id).await.map(Some)
}

/// Save the new tokens and reopen the account with them. The user may have moved on
/// during the sign-in: an account that is no longer on screen goes on in the
/// background, and nothing is returned.
async fn reopen(
    app: &AppHandle,
    state: &AppState,
    ended: Ended,
    signed_in: Client,
    auth: StoredAuth,
) -> CmdResult<Option<UserInfo>> {
    let switching = state.switching.lock().await;
    let id = ended.account_id;
    let index = session::load_index().map_err(|e| format!("{e:#}"))?;
    if !state.may_open(&index, &id) {
        drop(switching);
        // Don't leave a stray session behind on the server.
        let _ = signed_in.logout().await;
        return Err("This account was signed out meanwhile.".into());
    }
    drop(signed_in);
    session::save(
        &id,
        &StoredSession {
            auth,
            ..ended.stored
        },
    )
    .map_err(|e| format!("{e:#}"))?;
    state.clear_ended(&id);
    let on_screen = state.is_active(&id).await;
    auth::close(app, state, &id).await;
    if on_screen {
        return auth::open_active(app, state, &id).await.map(Some);
    }
    auth::load_client(app, &id).await?;
    crate::background::start(app, &id).await;
    Ok(None)
}

/// Sign the active account in again with its password. Returns nothing when another
/// account is on screen by then.
#[tauri::command]
pub async fn sign_in_again_password(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    password: String,
) -> CmdResult<Option<UserInfo>> {
    if let Some(info) = resume(&app, &state, &account_id).await? {
        return Ok(Some(info));
    }
    let ended = Ended::active(&state, account_id).await?;
    let client = ended.temporary_client().await?;
    with_password(&client, &ended.user_id, &ended.device_id, &password).await?;
    let auth = confirm(
        &client,
        &ended.user_id,
        &ended.device_id,
        &ended.device_keys,
    )
    .await?;
    reopen(&app, &state, ended, client, auth).await
}

async fn with_password(
    client: &Client,
    user_id: &OwnedUserId,
    device_id: &OwnedDeviceId,
    password: &str,
) -> CmdResult<()> {
    use matrix_sdk::ruma::api::error::ErrorKind;
    client
        .matrix_auth()
        .login_username(user_id.as_str(), password)
        .device_id(device_id.as_str())
        .initial_device_display_name(auth::CLIENT_NAME)
        .send()
        .await
        .map(drop)
        .map_err(|e| match e.client_api_error_kind() {
            Some(ErrorKind::Forbidden) => "Wrong password.".to_owned(),
            _ => format!("Sign-in failed: {e}"),
        })
}

/// Sign the active account in again in the browser.
#[tauri::command]
pub async fn sign_in_again_oauth(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> CmdResult<Option<UserInfo>> {
    if let Some(info) = resume(&app, &state, &account_id).await? {
        return Ok(Some(info));
    }
    let ended = Ended::active(&state, account_id).await?;
    let client = ended.temporary_client().await?;
    let same = Some((&ended.user_id, &ended.device_id));
    auth::oauth_flow(&app, &client, same).await?;
    let auth = confirm(
        &client,
        &ended.user_id,
        &ended.device_id,
        &ended.device_keys,
    )
    .await?;
    reopen(&app, &state, ended, client, auth).await
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{authentication::matrix::MatrixSession, test_utils::mocks::MatrixMockServer};
    use serde_json::{Value, json};
    use wiremock::{
        Mock, ResponseTemplate,
        matchers::{method, path},
    };

    use super::*;

    #[tokio::test]
    async fn an_account_that_is_not_on_screen_is_refused() {
        let error = Ended::active(&AppState::default(), "a".into()).await;
        assert_eq!(error.err().unwrap(), "Another account is on screen now.");
    }

    const LOGIN: &str = "/_matrix/client/v3/login";
    const QUERY: &str = "/_matrix/client/v3/keys/query";
    const UPLOAD: &str = "/_matrix/client/v3/keys/upload";
    const LOGOUT: &str = "/_matrix/client/v3/logout";

    struct Case {
        server: MatrixMockServer,
        user_id: OwnedUserId,
        device_id: OwnedDeviceId,
        device_keys: Raw<DeviceKeys>,
        signed_in: Client,
    }

    impl Case {
        /// An account with an ended session, and a client to sign it in again.
        async fn new() -> Self {
            let server = MatrixMockServer::new().await;
            let ended = server.client_builder().build().await;
            let meta = ended.session_meta().unwrap().clone();
            let signed_in = server.client_builder().unlogged().build().await;
            Self {
                device_keys: own_device_keys(&ended).await.unwrap(),
                user_id: meta.user_id,
                device_id: meta.device_id,
                server,
                signed_in,
            }
        }

        async fn answer(&self, verb: &str, at: &str, status: u16, body: Value) {
            Mock::given(method(verb))
                .and(path(at))
                .respond_with(ResponseTemplate::new(status).set_body_json(body))
                .mount(self.server.server())
                .await;
        }

        async fn accept_login(&self, user_id: &str, device_id: &str) {
            let body = json!({ "user_id": user_id, "device_id": device_id, "access_token": "new" });
            self.answer("POST", LOGIN, 200, body).await;
        }

        async fn sign_in(&self) -> CmdResult<StoredAuth> {
            let password = session::new_passphrase();
            with_password(&self.signed_in, &self.user_id, &self.device_id, &password).await?;
            confirm(
                &self.signed_in,
                &self.user_id,
                &self.device_id,
                &self.device_keys,
            )
            .await
        }

        async fn sent(&self, at: &str) -> Vec<Value> {
            let requests = self.server.server().received_requests().await.unwrap();
            requests
                .iter()
                .filter(|r| r.url.path() == at)
                .map(|r| serde_json::from_slice(&r.body).unwrap_or_default())
                .collect()
        }

        fn known_devices(&self) -> Value {
            json!({ "device_keys": { self.user_id.as_str(): { self.device_id.as_str(): self.device_keys } } })
        }
    }

    #[tokio::test]
    async fn the_same_device_is_signed_in_again_with_new_tokens() {
        let case = Case::new().await;
        case.accept_login(case.user_id.as_str(), case.device_id.as_str())
            .await;
        case.answer("POST", QUERY, 200, case.known_devices()).await;

        let auth = case.sign_in().await.unwrap();

        let StoredAuth::Matrix(MatrixSession { meta, tokens }) = auth else {
            panic!("a password makes a classic session");
        };
        assert_eq!(meta.user_id, case.user_id);
        assert_eq!(meta.device_id, case.device_id);
        assert_eq!(tokens.access_token, "new");
        assert_eq!(
            case.sent(LOGIN).await[0]["device_id"],
            case.device_id.as_str()
        );
        // The server still has the keys: nothing is replaced.
        assert!(case.sent(UPLOAD).await.is_empty());
    }

    #[tokio::test]
    async fn keys_the_server_lost_are_sent_again_unchanged() {
        let case = Case::new().await;
        case.accept_login(case.user_id.as_str(), case.device_id.as_str())
            .await;
        case.answer("POST", QUERY, 200, json!({ "device_keys": {} }))
            .await;
        case.answer("POST", UPLOAD, 200, json!({ "one_time_key_counts": {} }))
            .await;

        case.sign_in().await.unwrap();

        let uploads = case.sent(UPLOAD).await;
        assert_eq!(uploads.len(), 1);
        assert_eq!(
            uploads[0]["device_keys"],
            serde_json::to_value(&case.device_keys).unwrap()
        );
    }

    #[tokio::test]
    async fn a_failed_key_check_fails_the_sign_in() {
        let case = Case::new().await;
        case.accept_login(case.user_id.as_str(), case.device_id.as_str())
            .await;
        case.answer("POST", QUERY, 200, json!({ "device_keys": {} }))
            .await;
        case.answer(
            "POST",
            UPLOAD,
            400,
            json!({ "errcode": "M_INVALID_PARAM", "error": "no" }),
        )
        .await;
        let error = case.sign_in().await.err().unwrap();
        assert!(error.starts_with("Could not check this device's encryption keys"));
    }

    #[tokio::test]
    async fn a_wrong_password_is_said_plainly() {
        let case = Case::new().await;
        let body = json!({ "errcode": "M_FORBIDDEN", "error": "Invalid username or password" });
        case.answer("POST", LOGIN, 403, body).await;
        assert_eq!(case.sign_in().await.err().unwrap(), "Wrong password.");
    }

    #[tokio::test]
    async fn another_account_is_refused_and_signed_out() {
        let case = Case::new().await;
        case.accept_login("@other:hs.org", case.device_id.as_str())
            .await;
        case.answer("POST", LOGOUT, 200, json!({})).await;
        let error = case.sign_in().await.err().unwrap();
        assert!(error.contains("You signed in as @other:hs.org"), "{error}");
        assert_eq!(case.sent(LOGOUT).await.len(), 1);
        assert!(case.sent(UPLOAD).await.is_empty());
    }

    #[tokio::test]
    async fn another_device_is_refused_and_signed_out() {
        let case = Case::new().await;
        case.accept_login(case.user_id.as_str(), "OTHER").await;
        case.answer("POST", LOGOUT, 200, json!({})).await;
        let error = case.sign_in().await.err().unwrap();
        assert!(error.contains("keep its identity"), "{error}");
        assert_eq!(case.sent(LOGOUT).await.len(), 1);
    }

    /// The browser sign-in asks for this device and names the account.
    #[tokio::test]
    async fn the_browser_sign_in_is_for_the_same_device_and_account() {
        let case = Case::new().await;
        let oauth = case.server.oauth();
        oauth.mock_server_metadata().ok().mount().await;
        oauth.mock_registration().ok().mount().await;
        let redirect = "http://127.0.0.1:1234/".parse().unwrap();
        let same = Some((&case.user_id, &case.device_id));
        let request = auth::authorization(&case.signed_in, redirect, same)
            .await
            .unwrap();
        let query: std::collections::HashMap<_, _> =
            request.url.query_pairs().into_owned().collect();
        assert!(
            query["scope"]
                .split(' ')
                .any(|s| s.ends_with(&format!(":{}", case.device_id)))
        );
        assert_eq!(query["login_hint"], format!("mxid:{}", case.user_id));
    }
}
