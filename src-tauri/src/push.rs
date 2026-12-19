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
    use std::{
        sync::{Mutex, Once},
        time::Duration,
    };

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
    /// How often the address is compared with the registered one.
    const WATCH: Duration = Duration::from_secs(30);

    /// The last registration: the address, and why a homeserver refused it.
    static REGISTERED: Mutex<Option<(String, Option<String>)>> = Mutex::new(None);
    /// Held while registering or removing, so that one can't undo the other.
    static CHANGING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn registered() -> Option<(String, Option<String>)> {
        REGISTERED.lock().unwrap().clone()
    }

    pub fn status() -> PushStatus {
        match android_bridge::push_state() {
            Ok(state) => {
                // Only what was registered for the address we have now counts.
                let done = registered().filter(|(e, _)| state.endpoint.as_ref() == Some(e));
                PushStatus {
                    supported: true,
                    distributors: state.distributors,
                    distributor: state.saved,
                    ready: done.as_ref().is_some_and(|(_, refused)| refused.is_none()),
                    error: state.error.or(done.and_then(|(_, refused)| refused)),
                }
            }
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
        watch(app.clone());
        let _changing = CHANGING.lock().await;
        // Read under the lock: push may have just been turned off.
        let Some(endpoint) = android_bridge::push_state().ok().and_then(|s| s.endpoint) else {
            return;
        };
        let mut refused = None;
        for (account, client) in clients(app).await {
            if let Err(e) = register(&client, &account, &endpoint).await {
                tracing::warn!("could not register for push: {e:#}");
                refused = Some(format!("A homeserver refused push: {e}"));
            }
        }
        *REGISTERED.lock().unwrap() = Some((endpoint, refused));
        sync_filter(app).await;
    }

    /// Held from reading the settings to publishing, so a slower, older snapshot
    /// can't replace a newer one.
    static FILTERING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// Mirror the notification settings and mutes into the push receiver, which
    /// runs without us and has to decide on its own. Rooms in a muted space are
    /// listed one by one, each with the time its mute ends.
    pub async fn sync_filter(app: &AppHandle) {
        let _filtering = FILTERING.lock().await;
        let settings = crate::settings::load(app);
        let now = crate::settings::now_ms();
        let mut muted = serde_json::Map::new();
        let open: std::collections::HashMap<String, Client> =
            clients(app).await.into_iter().collect();
        // Only open accounts get an entry: the receiver silences one without, since
        // without a client its muted spaces can't be expanded into their rooms. An
        // account that can't be opened stays silent until it opens.
        let signed_in = crate::session::load_index()
            .map(|i| i.accounts)
            .unwrap_or_default();
        for meta in signed_in {
            let account = meta.id;
            let Some(client) = open.get(&account) else {
                continue;
            };
            let mut until: std::collections::HashMap<String, u64> = Default::default();
            let mut pending: Vec<(String, u64)> = settings
                .mutes_of(&meta.user_id)
                .rooms
                .into_iter()
                .filter(|(_, end)| *end > now)
                .collect();
            while let Some((id, end)) = pending.pop() {
                // A room can sit in several muted spaces: the longest mute wins.
                if until.get(&id).is_some_and(|known| *known >= end) {
                    continue;
                }
                until.insert(id.clone(), end);
                let Ok(id) = matrix_sdk::ruma::RoomId::parse(&id) else {
                    continue;
                };
                let space = client.get_room(&id).filter(|r| r.is_space());
                if let Some(space) = space {
                    let children = crate::rooms::space_children(&space).await;
                    pending.extend(children.into_iter().map(|child| (child, end)));
                }
            }
            muted.insert(account, serde_json::json!(until));
        }
        let filter = serde_json::json!({ "notifications": settings.notifications, "muted": muted });
        if let Err(e) = android_bridge::set_push_filter(&filter.to_string()) {
            tracing::warn!("could not update the push filter: {e:#}");
        }
    }

    /// The push app can answer late or change the address at any time, and a
    /// registration can fail: register again whenever that is the case.
    fn watch(app: AppHandle) {
        static STARTED: Once = Once::new();
        STARTED.call_once(|| {
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(WATCH).await;
                    let Some(endpoint) = android_bridge::push_state().ok().and_then(|s| s.endpoint)
                    else {
                        continue;
                    };
                    if registered() != Some((endpoint, None)) {
                        register_all(&app).await;
                    }
                }
            });
        });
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
        let _changing = CHANGING.lock().await;
        *REGISTERED.lock().unwrap() = None;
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

/// Pass the notification settings and mutes on to the Android push receiver.
/// Call after they change; a no-op elsewhere.
pub fn sync_filter(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { android::sync_filter(&app).await });
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

/// [`sync_filter`], done when this returns: for a caller that must not go on
/// while the receiver still has the old filter.
pub async fn sync_filter_now(app: &AppHandle) {
    #[cfg(target_os = "android")]
    android::sync_filter(app).await;
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

/// Like [`sync_filter`], for things that change often (the room list, where a
/// space can gain a child): waits a moment and folds a burst into one.
pub fn sync_filter_soon(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        use std::sync::atomic::{AtomicBool, Ordering};
        static WAITING: AtomicBool = AtomicBool::new(false);
        if WAITING.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            WAITING.store(false, Ordering::SeqCst);
            android::sync_filter(&app).await;
        });
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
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
