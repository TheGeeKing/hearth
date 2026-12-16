//! Desktop notifications for new messages and invites.
//!
//! The SDK evaluates the account's push rules for every synced event and hands
//! the ones that should notify to a handler registered on the client. It runs
//! in the backend, so notifications still appear while the window is hidden in
//! the tray. Mentions-only rooms and the like are the user's push rules,
//! honored as-is. Rooms and spaces muted from the app (for a while or for good)
//! are kept in the local settings and checked here.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicI32, Ordering},
    },
    time::{Duration, Instant},
};

use matrix_sdk::{
    Client, Room, RoomState,
    deserialized_responses::RawAnySyncOrStrippedTimelineEvent,
    ruma::{
        RoomId, UserId,
        events::{
            AnyStrippedStateEvent, AnySyncMessageLikeEvent, AnySyncTimelineEvent,
            SyncMessageLikeEvent, room::message::MessageType,
        },
    },
    sync::Notification,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::{auth::AppState, room_names, rooms::ChatState, session, settings, tray};

/// Longest message excerpt shown in a toast.
const MAX_BODY_CHARS: usize = 200;

/// How long a click on a pop-up stays valid while the app has not taken it yet.
const REQUEST_LIFETIME: Duration = Duration::from_secs(2 * 60);

/// Each pop-up gets its own number, so the system never merges two of them.
static NEXT_ID: AtomicI32 = AtomicI32::new(1);

/// A click on a pop-up: where the user wants to go.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct OpenRequest {
    /// The local account ID the pop-up was shown for.
    pub account_id: String,
    pub room_id: String,
    /// The message that raised it (none for an invitation).
    pub event_id: Option<String>,
}

/// The click waiting for the frontend to take it. Only the last one is kept.
#[derive(Default)]
pub struct PendingOpen(Mutex<Option<(OpenRequest, Instant)>>);

impl PendingOpen {
    fn put(&self, request: OpenRequest, now: Instant) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some((request, now));
    }

    /// Hand the request over, once. One older than [`REQUEST_LIFETIME`] is dropped.
    fn take(&self, now: Instant) -> Option<OpenRequest> {
        let (request, since) = self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()?;
        (now.saturating_duration_since(since) <= REQUEST_LIFETIME).then_some(request)
    }
}

/// What a pop-up carries back when it is clicked (see `handle`).
fn request_from(extra: &HashMap<String, Value>) -> Option<OpenRequest> {
    let text = |key: &str| {
        extra
            .get(key)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    };
    Some(OpenRequest {
        account_id: text("account")?,
        room_id: text("room")?,
        event_id: text("event"),
    })
}

/// Listen for clicks on pop-ups, once, at start-up. The plugin runs the handler
/// on a background thread and wants it back quickly, so it only reads what the
/// pop-up carries and leaves the rest to a task.
pub fn on_click(app: &AppHandle) {
    let handle = app.clone();
    let listening = app.notification().on_action(move |performed| {
        if performed.action_id() != "tap" {
            return;
        }
        let Some(request) = performed
            .notification()
            .and_then(|n| request_from(n.extra()))
        else {
            return;
        };
        let app = handle.clone();
        tauri::async_runtime::spawn(async move {
            app.state::<PendingOpen>().put(request, Instant::now());
            tray::show_main_window(&app);
            let _ = app.emit("open-request", ());
        });
    });
    if let Err(e) = listening {
        tracing::warn!("clicks on notifications will do nothing: {e}");
    }
}

/// The click on a pop-up that has not been taken yet, if it is still fresh.
#[tauri::command]
pub fn take_open_request(pending: State<'_, PendingOpen>) -> Option<OpenRequest> {
    pending.take(Instant::now())
}

/// Notify for every event the push rules select. Call once per client;
/// `account_id` is the account the client belongs to.
pub async fn register(client: &Client, app: AppHandle, account_id: String) {
    client
        .register_notification_handler(move |notification, room, client| {
            let app = app.clone();
            let account_id = account_id.clone();
            async move { handle(app, account_id, notification, room, client).await }
        })
        .await;
}

/// Is the room muted, directly or through a muted space that contains it
/// (sub-spaces included)?
pub(crate) async fn is_muted(client: &Client, room_id: &RoomId, muted: &[String]) -> bool {
    let mut seen = HashSet::new();
    let mut pending: Vec<String> = muted.to_vec();
    while let Some(id) = pending.pop() {
        if id == room_id.as_str() {
            return true;
        }
        if !seen.insert(id.clone()) {
            continue;
        }
        let Ok(id) = RoomId::parse(&id) else { continue };
        let Some(space) = client.get_room(&id).filter(|r| r.is_space()) else {
            continue;
        };
        pending.extend(crate::rooms::space_children(&space).await);
    }
    false
}

async fn handle(
    app: AppHandle,
    account_id: String,
    notification: Notification,
    room: Room,
    client: Client,
) {
    if !notification.actions.iter().any(|a| a.should_notify()) {
        return;
    }
    let settings = settings::load(&app);
    if !settings.notifications {
        return;
    }
    let me = client
        .user_id()
        .map(|id| id.to_string())
        .unwrap_or_default();
    let mutes = settings.mutes_of(&me);
    if is_muted(&client, room.room_id(), &mutes.active_rooms()).await {
        return;
    }
    // Someone looking at the room doesn't need a toast for it.
    // (Only for the account on screen: another account may share the room.)
    if app.state::<AppState>().is_active(&account_id).await
        && window_is_focused(&app)
        && app.state::<ChatState>().is_open(room.room_id()).await
    {
        return;
    }

    let Some((mut title, body)) = describe(&app, &me, &notification, &room, &mutes.users).await
    else {
        return;
    };
    // With several accounts, say which one it is for.
    if session::load_index().is_ok_and(|i| i.accounts.len() > 1) {
        title = format!("{title} ({me})");
    }
    let shown = app
        .notification()
        .builder()
        .id(NEXT_ID.fetch_add(1, Ordering::Relaxed))
        .title(title)
        .body(body)
        .extra("account", &account_id)
        .extra("room", room.room_id().as_str())
        .extra("event", event_id_of(&notification))
        .show();
    if let Err(e) = shown {
        tracing::warn!("could not show a notification: {e}");
    }
}

/// Can the room of a clicked pop-up be shown in the active account? Not once we
/// left it or were banned: its pop-up is then a leftover.
#[tauri::command]
pub async fn room_reachable(auth: State<'_, AppState>, room_id: String) -> Result<bool, String> {
    let client = auth
        .client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())?;
    let room_id = RoomId::parse(&room_id).map_err(|e| e.to_string())?;
    Ok(client
        .get_room(&room_id)
        .is_some_and(|room| is_listed(room.state())))
}

/// The room list shows rooms we are in, are invited to, or knocked on.
fn is_listed(state: RoomState) -> bool {
    matches!(
        state,
        RoomState::Joined | RoomState::Invited | RoomState::Knocked
    )
}

/// The ID of the event that raised a notification (an invitation has none).
fn event_id_of(notification: &Notification) -> Option<String> {
    match &notification.event {
        RawAnySyncOrStrippedTimelineEvent::Sync(raw) => raw.get_field("event_id").ok().flatten(),
        RawAnySyncOrStrippedTimelineEvent::Stripped(_) => None,
    }
}

fn window_is_focused(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false))
}

/// Toast title and text for an event, or `None` for kinds we don't announce.
async fn describe(
    app: &AppHandle,
    me: &str,
    notification: &Notification,
    room: &Room,
    muted_users: &BTreeSet<String>,
) -> Option<(String, String)> {
    match &notification.event {
        RawAnySyncOrStrippedTimelineEvent::Sync(raw) => {
            let AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
                SyncMessageLikeEvent::Original(event),
            )) = raw.deserialize().ok()?
            else {
                return None;
            };
            if muted_users.contains(event.sender.as_str()) {
                return None;
            }
            let sender = display_name(app, me, room, &event.sender).await;
            let title = if room.direct_targets_length() > 0 {
                sender
            } else {
                format!("{sender} in {}", room_name(room).await)
            };
            Some((title, message_text(&event.content.msgtype)))
        }
        RawAnySyncOrStrippedTimelineEvent::Stripped(raw) => {
            // An invite: the stripped member event for us.
            let AnyStrippedStateEvent::RoomMember(event) = raw.deserialize().ok()? else {
                return None;
            };
            let inviter = display_name(app, me, room, &event.sender).await;
            Some((
                "New invitation".to_owned(),
                format!("{inviter} invited you to {}", room_name(room).await),
            ))
        }
    }
}

async fn room_name(room: &Room) -> String {
    room_names::room_label(room)
        .await
        .map_or_else(|| "a room".to_owned(), |l| l.name)
}

/// The private alias if one is set, else the room display name, else the localpart.
async fn display_name(app: &AppHandle, me: &str, room: &Room, user_id: &UserId) -> String {
    if let Some(alias) = crate::profile::alias_of(app, me, user_id.as_str()) {
        return alias;
    }
    if let Ok(Some(member)) = room.get_member_no_sync(user_id).await
        && let Some(name) = member.display_name()
    {
        return name.to_owned();
    }
    user_id.localpart().to_owned()
}

fn message_text(msgtype: &MessageType) -> String {
    match msgtype {
        MessageType::Image(_) => "Sent an image".to_owned(),
        MessageType::Video(_) => "Sent a video".to_owned(),
        MessageType::Audio(_) => "Sent an audio message".to_owned(),
        MessageType::File(f) => format!("Sent a file: {}", f.body),
        MessageType::Location(_) => "Shared a location".to_owned(),
        MessageType::VerificationRequest(_) => "Sent a verification request".to_owned(),
        other => truncate(other.body()),
    }
}

fn truncate(text: &str) -> String {
    match text.char_indices().nth(MAX_BODY_CHARS) {
        Some((end, _)) => format!("{}…", text[..end].trim_end()),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(room: &str) -> OpenRequest {
        OpenRequest {
            account_id: "a1".into(),
            room_id: room.into(),
            event_id: Some("$e".into()),
        }
    }

    fn extra(pairs: &[(&str, Value)]) -> HashMap<String, Value> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.clone()))
            .collect()
    }

    #[test]
    fn a_click_is_read_from_what_the_pop_up_carried() {
        let clicked = extra(&[
            ("account", "a1".into()),
            ("room", "!r:x".into()),
            ("event", "$e".into()),
        ]);
        assert_eq!(request_from(&clicked), Some(request("!r:x")));
        // An invitation has no event.
        let invite = extra(&[
            ("account", "a1".into()),
            ("room", "!r:x".into()),
            ("event", Value::Null),
        ]);
        assert_eq!(request_from(&invite).map(|r| r.event_id), Some(None));
        // Without an account or a room there is nowhere to go.
        assert_eq!(request_from(&extra(&[("room", "!r:x".into())])), None);
        let no_room = extra(&[("account", "a1".into()), ("room", "".into())]);
        assert_eq!(request_from(&no_room), None);
        assert_eq!(request_from(&HashMap::new()), None);
    }

    #[test]
    fn a_request_is_handed_over_once_and_the_last_one_wins() {
        let pending = PendingOpen::default();
        let now = Instant::now();
        assert_eq!(pending.take(now), None);
        pending.put(request("!first:x"), now);
        pending.put(request("!second:x"), now);
        assert_eq!(pending.take(now), Some(request("!second:x")));
        assert_eq!(pending.take(now), None);
    }

    #[test]
    fn a_request_older_than_two_minutes_is_dropped() {
        let pending = PendingOpen::default();
        let now = Instant::now();
        pending.put(request("!r:x"), now);
        let late = now + REQUEST_LIFETIME + Duration::from_secs(1);
        assert_eq!(pending.take(late), None);
        pending.put(request("!r:x"), now);
        assert_eq!(pending.take(now + REQUEST_LIFETIME), Some(request("!r:x")));
    }

    #[test]
    fn only_rooms_in_the_list_can_be_opened_from_a_pop_up() {
        assert!(is_listed(RoomState::Joined));
        assert!(is_listed(RoomState::Invited));
        assert!(is_listed(RoomState::Knocked));
        assert!(!is_listed(RoomState::Left));
        assert!(!is_listed(RoomState::Banned));
    }

    #[test]
    fn long_text_is_cut_on_a_char_boundary() {
        assert_eq!(truncate("hello"), "hello");
        let long = "é".repeat(MAX_BODY_CHARS + 10);
        let cut = truncate(&long);
        assert_eq!(cut.chars().count(), MAX_BODY_CHARS + 1);
        assert!(cut.ends_with('…'));
    }
}
