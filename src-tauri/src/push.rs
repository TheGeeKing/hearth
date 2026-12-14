//! Receiving messages while Hearth is closed, without staying connected.
//!
//! On Android this uses UnifiedPush: the user's push app (such as ntfy) gives
//! Hearth an address, and Hearth asks each homeserver to send "something new"
//! pings there through a public Matrix push gateway. The pings carry only room
//! and event ids (`event_id_only`): the gateway and the push app never see who
//! wrote what. `PushReceiver.kt` turns a ping into a generic notification.
//! Elsewhere the desktop app stays running, so there is nothing to do.

use serde::Serialize;
use tauri::AppHandle;
#[cfg(target_os = "android")]
use tauri::Manager;

type CmdResult<T> = Result<T, String>;

/// What the Settings screen shows.
#[derive(Serialize, Default)]
pub struct PushStatus {
    /// Whether this build can do push at all.
    supported: bool,
    /// Installed UnifiedPush apps.
    distributors: Vec<String>,
    /// The one in use; `None` while push is off.
    distributor: Option<String>,
    /// Hearth has an address and told the homeservers about it.
    ready: bool,
    error: Option<String>,
}

#[cfg(target_os = "android")]
mod android {
    use std::time::Duration;

    use matrix_sdk::{
        Client,
        ruma::{
            api::client::push::{PusherIds, PusherInit, PusherKind},
            push::{HttpPusherData, PushFormat},
        },
    };

    use super::*;
    use crate::{android_bridge, auth::AppState};

    /// The public Matrix gateway of the UnifiedPush project.
    const GATEWAY: &str = "https://matrix.gateway.unifiedpush.org/_matrix/push/v1/notify";
    const APP_ID: &str = "io.github.thegeeking.hearth";

    pub fn status() -> PushStatus {
        match android_bridge::push_state() {
            Ok(state) => PushStatus {
                supported: true,
                distributors: state.distributors,
                distributor: state.saved,
                ready: state.endpoint.is_some(),
                error: state.error,
            },
            Err(e) => PushStatus {
                supported: true,
                error: Some(format!("{e:#}")),
                ..Default::default()
            },
        }
    }

    fn ids(endpoint: &str) -> PusherIds {
        PusherIds::new(endpoint.to_owned(), APP_ID.to_owned())
    }

    /// `account` is our random local account ID. The server sends it back with
    /// each ping, so `PushReceiver.kt` knows whose notifications a count is about.
    async fn register(client: &Client, account: &str, endpoint: &str) -> anyhow::Result<()> {
        let mut data = HttpPusherData::new(GATEWAY.to_owned());
        data.format = Some(PushFormat::EventIdOnly);
        data.data.insert("account".to_owned(), account.into());
        let pusher = PusherInit {
            ids: ids(endpoint),
            kind: PusherKind::Http(data),
            app_display_name: "Hearth".to_owned(),
            device_display_name: "Hearth for Android".to_owned(),
            profile_tag: None,
            lang: "en".to_owned(),
        };
        // Append: every account shares this phone's address, and without it the
        // server drops the other accounts' pushers for that address.
        client.pusher().set(pusher.into(), true).await?;
        Ok(())
    }

    /// The opened accounts: their local IDs and clients.
    async fn clients(app: &AppHandle) -> Vec<(String, Client)> {
        let state = app.state::<AppState>();
        let accounts = state.accounts.lock().await;
        accounts
            .iter()
            .map(|(id, a)| (id.clone(), a.client.clone()))
            .collect()
    }

    /// Tell every signed-in account's homeserver where to send pings, if push is on.
    pub async fn register_all(app: &AppHandle) {
        let Some(endpoint) = android_bridge::push_state().ok().and_then(|s| s.endpoint) else {
            return;
        };
        for (account, client) in clients(app).await {
            if let Err(e) = register(&client, &account, &endpoint).await {
                tracing::warn!("could not register for push: {e:#}");
            }
        }
    }

    pub async fn enable(app: AppHandle, distributor: Option<String>) -> CmdResult<()> {
        android_bridge::enable_push(distributor.as_deref()).map_err(|e| format!("{e:#}"))?;
        // The push app answers a moment later with our address.
        tauri::async_runtime::spawn(async move {
            for _ in 0..40 {
                if android_bridge::push_state().is_ok_and(|s| s.endpoint.is_some()) {
                    register_all(&app).await;
                    return;
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        });
        Ok(())
    }

    pub async fn disable(app: AppHandle) -> CmdResult<()> {
        if let Some(endpoint) = android_bridge::push_state().ok().and_then(|s| s.endpoint) {
            for (_, client) in clients(&app).await {
                if let Err(e) = client.pusher().delete(ids(&endpoint)).await {
                    tracing::warn!("could not remove the push registration: {e}");
                }
            }
        }
        android_bridge::disable_push().map_err(|e| format!("{e:#}"))
    }
}

#[tauri::command]
pub fn push_status() -> PushStatus {
    #[cfg(target_os = "android")]
    return android::status();
    #[cfg(not(target_os = "android"))]
    PushStatus::default()
}

#[tauri::command]
pub async fn enable_push(app: AppHandle, distributor: Option<String>) -> CmdResult<()> {
    #[cfg(target_os = "android")]
    return android::enable(app, distributor).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, distributor);
        Err("Push notifications are only used in the Android app.".to_owned())
    }
}

#[tauri::command]
pub async fn disable_push(app: AppHandle) -> CmdResult<()> {
    #[cfg(target_os = "android")]
    return android::disable(app).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(())
    }
}

/// Re-tell the homeservers where to send pings (accounts come and go, the
/// address can change). Called when the chat starts, and again once the
/// background accounts are open. It talks to every homeserver, so don't make
/// the UI wait for it.
pub async fn register_all(app: &AppHandle) {
    #[cfg(target_os = "android")]
    android::register_all(app).await;
    #[cfg(not(target_os = "android"))]
    let _ = app;
}
