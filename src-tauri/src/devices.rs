//! The account's signed-in sessions (devices): list them, rename them, sign
//! them out, and start verifying one.

use matrix_sdk::{
    AuthSession, Client,
    ruma::{
        OwnedDeviceId,
        api::client::{
            discovery::get_authorization_server_metadata::v1::AccountManagementActionData,
            uiaa::{AuthData, MatrixUserIdentifier, Password, UserIdentifier},
        },
    },
};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

/// One session of the account.
#[derive(Serialize)]
pub struct DeviceView {
    device_id: String,
    name: Option<String>,
    last_seen_ip: Option<String>,
    /// Milliseconds since the Unix epoch.
    last_seen: Option<u64>,
    /// The session this app is running as.
    current: bool,
    /// Trusted by our cross-signing identity (or verified by hand).
    verified: bool,
}

#[derive(Serialize)]
pub struct DeviceList {
    devices: Vec<DeviceView>,
    /// The account signs in with OAuth: sessions are ended on the account's
    /// own web page, not with a password.
    oauth: bool,
    /// Where that page is, for OAuth accounts.
    management_url: Option<String>,
}

/// The sessions of the account, this one first, then the most recently used.
#[tauri::command]
pub async fn list_devices(auth: State<'_, AppState>) -> CmdResult<DeviceList> {
    let client = current_client(&auth).await?;
    let me = client.user_id().ok_or("Not signed in")?.to_owned();
    let own = client.device_id().map(ToOwned::to_owned);
    let response = client.devices().await.map_err(err)?;
    let known = client
        .encryption()
        .get_user_devices(&me)
        .await
        .map_err(err)?;

    let mut devices: Vec<DeviceView> = response
        .devices
        .into_iter()
        .map(|d| DeviceView {
            verified: known.get(&d.device_id).is_some_and(|k| k.is_verified()),
            current: own.as_ref() == Some(&d.device_id),
            device_id: d.device_id.to_string(),
            name: d.display_name,
            last_seen_ip: d.last_seen_ip,
            last_seen: d.last_seen_ts.map(|t| u64::from(t.0)),
        })
        .collect();
    devices.sort_by(|a, b| {
        b.current
            .cmp(&a.current)
            .then(b.last_seen.cmp(&a.last_seen))
    });

    let oauth = matches!(client.session(), Some(AuthSession::OAuth(_)));
    let management_url = if oauth {
        client
            .oauth()
            .server_metadata()
            .await
            .ok()
            .and_then(|m| {
                m.account_management_url_with_action(AccountManagementActionData::DevicesList)
            })
            .map(|u| u.to_string())
    } else {
        None
    };
    Ok(DeviceList {
        devices,
        oauth,
        management_url,
    })
}

/// Give a session a name people can recognise.
#[tauri::command]
pub async fn rename_device(
    auth: State<'_, AppState>,
    device_id: String,
    name: String,
) -> CmdResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err("A session needs a name".into());
    }
    if name.chars().count() > 100 {
        return Err("That name is too long (100 characters at most)".into());
    }
    let client = current_client(&auth).await?;
    let id: OwnedDeviceId = device_id.as_str().into();
    client.rename_device(&id, name).await.map_err(err)?;
    Ok(())
}

/// Sign other sessions out. The homeserver may ask for the account password
/// first: then this fails with `password required` and is called again with it.
#[tauri::command]
pub async fn sign_out_devices(
    auth: State<'_, AppState>,
    device_ids: Vec<String>,
    password: Option<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let own = client.device_id().map(ToOwned::to_owned);
    let ids: Vec<OwnedDeviceId> = device_ids
        .iter()
        .map(|d| OwnedDeviceId::from(d.as_str()))
        .filter(|d| Some(d) != own.as_ref())
        .collect();
    if ids.is_empty() {
        return Ok(());
    }
    match client.delete_devices(&ids, None).await {
        Ok(_) => Ok(()),
        Err(e) => {
            let Some(info) = e.as_uiaa_response() else {
                return Err(err(e));
            };
            let Some(password) = password else {
                return Err("password required".into());
            };
            let user = client.user_id().ok_or("Not signed in")?;
            let mut proof = Password::new(
                UserIdentifier::Matrix(MatrixUserIdentifier::new(user.to_string())),
                password,
            );
            proof.session = info.session.clone();
            client
                .delete_devices(&ids, Some(AuthData::Password(proof)))
                .await
                .map(|_| ())
                .map_err(|e| match e.as_uiaa_response() {
                    Some(_) => "That password is not right".to_owned(),
                    None => err(e),
                })
        }
    }
}

/// Ask another session to verify with this one (through the same flow as
/// verifying this device).
#[tauri::command]
pub async fn verify_device(
    app: AppHandle,
    auth: State<'_, AppState>,
    device_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let me = client.user_id().ok_or("Not signed in")?.to_owned();
    let id: OwnedDeviceId = device_id.as_str().into();
    let device = client
        .encryption()
        .get_device(&me, &id)
        .await
        .map_err(err)?
        .ok_or("This session's keys are not known yet. Try again in a moment.")?;
    let request = device.request_verification().await.map_err(err)?;
    crate::crypto::track(app, request).await;
    Ok(())
}
