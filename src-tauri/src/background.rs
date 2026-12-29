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
    /// Watches the client for revocation.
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
        SyncService::builder(client.clone())
            .with_offline_mode()
            .build()
            .await?,
    );
    service.start().await;
    keep_alive(&service);
    crate::room_state::watch(&client, &service);
    resume_unsent_messages(&client).await;
    drop(switch_send_queue_back_on(&client));
    Ok(service)
}

/// A send that fails for a reason that may pass (a lost reply, a server that is down) makes
/// the SDK switch the room's send queue off, and nothing but us switches it on again: the
/// sync service's offline mode only watches the sync, which can be fine meanwhile. Without
/// this, the messages written after it stay "sending" for good, and when the failed message
/// came back by sync there is no Retry to click. So: once the error is reported, wait until
/// the server answers, then switch the queues on. The wait grows when it keeps failing, so a
/// server that answers but refuses sends is not hit in a tight loop.
fn switch_send_queue_back_on(client: &Client) -> JoinHandle<()> {
    // Only a weak reference lives in the task: it must not keep a signed-out or removed
    // account alive. The errors channel belongs to the client, so it closes with it.
    let weak = client.downgrade();
    let mut errors = client.send_queue().subscribe_errors();
    tauri::async_runtime::spawn(async move {
        let mut wait = SEND_RETRY_FIRST;
        let mut last = None::<tokio::time::Instant>;
        loop {
            match errors.recv().await {
                Ok(error) if !error.is_recoverable => continue,
                Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
            // A new error long after the last attempt starts over.
            if last.is_none_or(|at| at.elapsed() > SEND_RETRY_LAST * 2) {
                wait = SEND_RETRY_FIRST;
            }
            loop {
                tokio::time::sleep(wait).await;
                let Some(client) = weak.get() else { return };
                if client.fetch_server_versions(None).await.is_ok() {
                    // What failed until now is dealt with; a failure after this is a new one.
                    errors = errors.resubscribe();
                    client.send_queue().set_enabled(true).await;
                    break;
                }
                // A server that stays down is asked less and less often.
                wait = (wait * 2).min(SEND_RETRY_LAST);
            }
            last = Some(tokio::time::Instant::now());
            wait = (wait * 2).min(SEND_RETRY_LAST);
        }
    })
}

const SEND_RETRY_FIRST: Duration = Duration::from_secs(1);
const SEND_RETRY_LAST: Duration = Duration::from_secs(60);

/// Send the messages that were still waiting when the app last closed.
///
/// The send queue keeps them on disk, but only starts a room's sending task when
/// that room's queue is first used: without this, an unsent message waits until
/// its room is opened. Safe to call again and again: the queue of a room is made
/// once, so a message is never sent twice. When the queue is disabled this does
/// nothing, and enabling it again (`retry`) resumes the waiting messages itself.
pub(crate) async fn resume_unsent_messages(client: &Client) {
    client
        .send_queue()
        .respawn_tasks_for_rooms_with_unsent_requests()
        .await;
}

/// Restart the service whenever it ends up in a terminal state. It holds only
/// a weak reference, also while it waits, so it ends with the service: a sync of
/// an account that was signed out must not come back and keep its files open.
fn keep_alive(service: &Arc<SyncService>) {
    let weak = Arc::downgrade(service);
    let mut states = service.state();
    tauri::async_runtime::spawn(async move {
        let mut delay = Duration::from_secs(2);
        while let Some(state) = states.next().await {
            match state {
                State::Error(e) => {
                    tracing::warn!("sync stopped ({e}), restarting in {delay:?}");
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(Duration::from_secs(60));
                    let Some(service) = weak.upgrade() else { break };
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
                // This account may have gained a room in a muted space.
                crate::push::sync_filter_soon(&app);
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

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{event_id, events::room::message::RoomMessageEventContent, room_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::JoinedRoomBuilder;

    use super::*;

    #[tokio::test]
    async fn a_failed_sync_is_let_go_when_its_account_goes_away() {
        // Nothing answers the sync requests: the service fails for good.
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let service = Arc::new(SyncService::builder(client).build().await.unwrap());
        let mut states = service.state();
        service.start().await;
        keep_alive(&service);
        tokio::time::timeout(Duration::from_secs(10), async {
            while !matches!(states.next().await, Some(State::Error(_))) {}
        })
        .await
        .expect("the sync should fail");
        // Let `keep_alive` see it and start waiting.
        tokio::time::sleep(Duration::from_millis(200)).await;

        let weak = Arc::downgrade(&service);
        drop(service);
        assert!(weak.upgrade().is_none(), "the restart keeps it alive");
    }

    fn sends(requests: &[wiremock::Request]) -> usize {
        requests
            .iter()
            .filter(|r| r.method.as_str() == "PUT" && r.url.path().contains("/send/"))
            .count()
    }

    /// A message left unsent when the app closed goes out once the account is
    /// opened again, without its room being opened, and goes out only once.
    #[tokio::test]
    async fn a_message_left_unsent_goes_out_once_after_a_restart() {
        let server = MatrixMockServer::new().await;
        let store = std::env::temp_dir().join(format!(
            "hearth-send-queue-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let room_id = room_id!("!r:hs.org");
        let open = || {
            server
                .client_builder()
                .on_builder(|builder| builder.sqlite_store(&store, None))
                .build()
        };

        // The first run: the queue is off (no network), the message is kept.
        {
            let client = open().await;
            client.send_queue().set_enabled(false).await;
            let room = server
                .sync_room(&client, JoinedRoomBuilder::new(room_id))
                .await;
            room.send_queue()
                .send(RoomMessageEventContent::text_plain("hello").into())
                .await
                .unwrap();
        }
        assert_eq!(
            sends(&server.server().received_requests().await.unwrap()),
            0
        );

        // The second run.
        server.mock_room_state_encryption().plain().mount().await;
        server
            .mock_room_send()
            .ok(event_id!("$sent:hs.org"))
            .expect(1)
            .mount()
            .await;
        let client = open().await;
        assert!(client.get_room(room_id).is_some());
        assert_eq!(
            sends(&server.server().received_requests().await.unwrap()),
            0
        );
        resume_unsent_messages(&client).await;
        // Again, as happens with each switch of account.
        resume_unsent_messages(&client).await;
        let sent = async {
            while sends(&server.server().received_requests().await.unwrap()) == 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(10), sent)
            .await
            .expect("the message was not sent");
        assert_eq!(
            sends(&server.server().received_requests().await.unwrap()),
            1
        );
        drop(client);
        let _ = std::fs::remove_dir_all(&store);
    }

    /// With the queue disabled nothing is sent, and nothing breaks.
    #[tokio::test]
    async fn a_disabled_queue_sends_nothing() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        client.send_queue().set_enabled(false).await;
        resume_unsent_messages(&client).await;
        assert!(!client.send_queue().is_enabled());
    }

    /// A send fails for a reason that may pass: the queue switches itself off. Once the server
    /// answers again, the message goes out and so does a later one, with no Retry.
    #[tokio::test]
    async fn the_queue_comes_back_on_by_itself_after_a_recoverable_failure() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_room_state_encryption().plain().mount().await;
        server.mock_versions().ok().mount().await;
        let task = switch_send_queue_back_on(&client);
        let room = server
            .sync_joined_room(&client, room_id!("!a:hs.org"))
            .await;

        {
            let _down = server
                .mock_room_send()
                .respond_with_code_and_json(
                    500,
                    serde_json::json!({ "errcode": "M_UNKNOWN", "error": "down" }),
                )
                .mount_as_scoped()
                .await;
            room.send_queue()
                .send(RoomMessageEventContent::text_plain("first").into())
                .await
                .unwrap();
            for _ in 0..200 {
                if !room.send_queue().is_enabled() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            assert!(!room.send_queue().is_enabled(), "the queue should be off");
        }

        server
            .mock_room_send()
            .ok(event_id!("$sent:hs.org"))
            .mount()
            .await;
        room.send_queue()
            .send(RoomMessageEventContent::text_plain("later").into())
            .await
            .unwrap();
        let ok = async {
            loop {
                let paths: std::collections::HashSet<String> = server
                    .server()
                    .received_requests()
                    .await
                    .unwrap()
                    .iter()
                    .filter(|r| r.method.as_str() == "PUT" && r.url.path().contains("/send/"))
                    .map(|r| r.url.path().to_owned())
                    .collect();
                if paths.len() == 2 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(20), ok)
            .await
            .expect("the messages were not sent after the server was back");
        task.abort();
    }

    /// The task does not keep an account alive: when the client goes, it ends.
    #[tokio::test]
    async fn the_task_ends_with_the_client() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let task = switch_send_queue_back_on(&client);
        drop(client);
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("the task outlived the client")
            .unwrap();
    }
}
