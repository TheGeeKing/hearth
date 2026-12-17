//! Keeping the accounts that aren't on screen in sync.
//!
//! Every signed-in account has a client in `AppState::accounts`. The active one
//! is driven by the chat commands; the others sync here, so their desktop
//! notifications keep arriving and the account menu can show their unread count
//! (`account-unread` event). Switching hands a client from one side to the other:
//! only one sync service ever runs per client.

use std::{sync::Arc, time::Duration};

use matrix_sdk::Client;
use matrix_sdk_ui::sync_service::{State, SyncService};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, async_runtime::JoinHandle};

use crate::{auth::AppState, notifications, session, settings};

/// A signed-in account that has been opened in this run.
pub struct Loaded {
    pub client: Client,
    /// Watches the client for token refreshes and revocation.
    pub watcher: JoinHandle<()>,
    /// Set while the account syncs in the background.
    sync: Option<BackgroundSync>,
}

impl Loaded {
    pub fn new(client: Client, watcher: JoinHandle<()>) -> Self {
        Self {
            client,
            watcher,
            sync: None,
        }
    }
}

struct BackgroundSync {
    service: Arc<SyncService>,
    counter: JoinHandle<()>,
}

/// Unread totals of one background account, as shown on its badge.
#[derive(Serialize, Clone, PartialEq, Eq)]
struct AccountUnread {
    account_id: String,
    /// Rooms and invites that want attention (muted rooms excluded).
    notifications: u64,
    /// Of which direct mentions.
    mentions: u64,
}

/// Build and start a sync service that heals itself: offline mode waits for
/// the server to come back (sleep, lost network), and `keep_alive` restarts it
/// when a sync fails for good, which would otherwise leave it dead until the
/// app restarts.
pub async fn start_service(
    client: Client,
) -> Result<Arc<SyncService>, matrix_sdk_ui::sync_service::Error> {
    let service = Arc::new(
        SyncService::builder(client)
            .with_offline_mode()
            .build()
            .await?,
    );
    service.start().await;
    keep_alive(&service);
    Ok(service)
}

/// Restart the service whenever it ends up in a terminal state. It holds only
/// a weak reference, so it ends with the service.
fn keep_alive(service: &Arc<SyncService>) {
    let weak = Arc::downgrade(service);
    let mut states = service.state();
    tauri::async_runtime::spawn(async move {
        let mut delay = Duration::from_secs(2);
        while let Some(state) = states.next().await {
            let Some(service) = weak.upgrade() else { break };
            match state {
                State::Error(e) => {
                    tracing::warn!("sync stopped ({e}), restarting in {delay:?}");
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(Duration::from_secs(60));
                    service.start().await;
                }
                State::Running => delay = Duration::from_secs(2),
                // Terminated also follows a deliberate `stop`, which goes
                // through Idle: leave those alone.
                _ => {}
            }
        }
    });
}

/// Let the account sync in the background, unless it is the active one.
pub async fn start(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    if state.is_active(id).await {
        return;
    }
    let mut accounts = state.accounts.lock().await;
    let Some(loaded) = accounts.get_mut(id).filter(|l| l.sync.is_none()) else {
        return;
    };
    let service = match start_service(loaded.client.clone()).await {
        Ok(service) => service,
        Err(e) => {
            tracing::warn!("could not sync account {id} in the background: {e}");
            return;
        }
    };
    let counter = tauri::async_runtime::spawn(count_task(
        app.clone(),
        id.to_owned(),
        loaded.client.clone(),
    ));
    loaded.sync = Some(BackgroundSync { service, counter });
}

/// Stop an account's background sync (before it becomes active, or goes away).
pub async fn stop(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let sync = state
        .accounts
        .lock()
        .await
        .get_mut(id)
        .and_then(|l| l.sync.take());
    if let Some(sync) = sync {
        sync.counter.abort();
        sync.service.stop().await;
    }
}

/// Open every other signed-in account and start syncing it.
pub async fn start_all(app: AppHandle) {
    let Ok(index) = session::load_index() else {
        return;
    };
    for account in index.accounts {
        if app.state::<AppState>().is_active(&account.id).await {
            continue;
        }
        match crate::auth::load_client(&app, &account.id).await {
            Ok(_) => start(&app, &account.id).await,
            Err(e) => tracing::warn!("could not open account {}: {e}", account.user_id),
        }
    }
    // These accounts weren't open yet when the chat registered for push.
    crate::push::register_all(&app).await;
}

/// Recount (and tell the UI) each time the account's rooms change.
async fn count_task(app: AppHandle, id: String, client: Client) {
    let mut updates = client.subscribe_to_all_room_updates();
    let mut last: Option<AccountUnread> = None;
    loop {
        let counts = count(&app, &id, &client).await;
        // Most syncs leave the totals alone: don't wake the UI for those.
        if last.as_ref() != Some(&counts) {
            let _ = app.emit("account-unread", counts.clone());
            last = Some(counts);
        }
        match updates.recv().await {
            Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                // A sync touches many rooms at once: count once for the burst.
                tokio::time::sleep(Duration::from_millis(500)).await;
                while updates.try_recv().is_ok() {}
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        }
    }
}

async fn count(app: &AppHandle, id: &str, client: &Client) -> AccountUnread {
    // Settings live on disk: only read them once a room actually has unread.
    let mut muted = None;
    let (mut notifications, mut mentions) = (0, 0);
    for room in client.rooms() {
        if room.state() == matrix_sdk::RoomState::Invited {
            notifications += 1;
            continue;
        }
        if room.state() != matrix_sdk::RoomState::Joined || room.is_space() {
            continue;
        }
        let (n, m) = (room.num_unread_notifications(), room.num_unread_mentions());
        if !(n > 0 || m > 0 || room.is_marked_unread()) {
            continue;
        }
        let muted = muted.get_or_insert_with(|| {
            settings::load(app)
                .mutes_of(client.user_id().map_or("", |id| id.as_str()))
                .active_rooms()
        });
        if !notifications::is_muted(client, room.room_id(), muted).await {
            notifications += n.max(u64::from(room.is_marked_unread()));
            mentions += m;
        }
    }
    AccountUnread {
        account_id: id.to_owned(),
        notifications,
        mentions,
    }
}

/// Android only: keep the app alive in the background (a foreground service
/// with a quiet notification) while the "keep running" setting is on and an
/// account is signed in, so messages keep arriving. Elsewhere the tray does this.
pub fn update_keep_alive(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        let wanted = settings::load(app).close_to_tray
            // The saved session too: the index can be out of date when it could
            // not be written at sign-out, the session is gone either way.
            && session::load_index().is_ok_and(|index| {
                index
                    .accounts
                    .iter()
                    .any(|a| matches!(session::load(&a.id), Ok(Some(_))))
            });
        let result = if wanted {
            crate::android_bridge::start_sync_service()
        } else {
            crate::android_bridge::stop_sync_service()
        };
        if let Err(e) = result {
            tracing::warn!("could not update the background service: {e:#}");
        }
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

/// Android only: ask for the right to show notifications (Android 13+).
pub fn request_notification_permission(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_notification::NotificationExt;
        let app = app.clone();
        // The plugin call waits for the user's answer.
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(e) = app.notification().request_permission() {
                tracing::warn!("could not ask for notification permission: {e}");
            }
        });
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}
