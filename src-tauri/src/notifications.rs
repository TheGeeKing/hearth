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
    Client, EncryptionState, Room, RoomState,
    deserialized_responses::RawAnySyncOrStrippedTimelineEvent,
    ruma::{
        OwnedUserId, RoomId, UserId,
        events::{
            AnyStrippedStateEvent, AnySyncMessageLikeEvent, AnySyncStateEvent,
            AnySyncTimelineEvent, SyncMessageLikeEvent, SyncStateEvent,
            poll::unstable_start::UnstablePollStartEventContent,
            room::{
                member::MembershipState,
                message::{MessageType, Relation},
            },
            rtc::notification::NotificationType,
        },
    },
    sync::Notification,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::{
    auth::AppState, room_names, rooms::ChatState, session, settings, settings::NotificationText,
    tray,
};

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
        let Some(notification) = performed.notification() else {
            return;
        };
        clicked(&handle, performed.action_id(), notification.extra());
    });
    if let Err(e) = listening {
        tracing::warn!("clicks on notifications will do nothing: {e}");
    }
}

/// A click on a pop-up that carried `extra`: remember where it leads and tell
/// the frontend. Only the plain click ("tap") does anything.
pub(crate) fn clicked(app: &AppHandle, action: &str, extra: &HashMap<String, Value>) {
    if action != "tap" {
        return;
    }
    let Some(request) = request_from(extra) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        app.state::<PendingOpen>().put(request, Instant::now());
        tray::show_main_window(&app);
        let _ = app.emit("open-request", ());
    });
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
    let Some(me_id) = client.user_id() else {
        return;
    };
    let me = me_id.to_string();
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

    let alias_of = |user: &UserId| crate::profile::alias_of(&app, &me, user.as_str());
    let Some((mut title, text)) = describe(
        &alias_of,
        me_id,
        &notification,
        &room,
        &client,
        &mutes.users,
    )
    .await
    else {
        return;
    };
    let body = body_text(text, settings.notification_text, &room.encryption_state());
    // With several accounts, say which one it is for.
    if session::load_index().is_ok_and(|i| i.accounts.len() > 1) {
        title = format!("{title} ({me})");
    }
    let mut extra = HashMap::new();
    extra.insert("account".to_owned(), Value::from(account_id));
    extra.insert("room".to_owned(), Value::from(room.room_id().as_str()));
    extra.insert("event".to_owned(), Value::from(event_id_of(&notification)));
    show(
        &app,
        Popup {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            title,
            body,
            extra,
        },
    );
}

/// A pop-up on its way to the screen.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Popup {
    pub id: i32,
    pub title: String,
    pub body: String,
    /// What a click brings back (see [`request_from`]).
    pub extra: HashMap<String, Value>,
}

/// Show a pop-up through the system.
#[cfg(not(feature = "e2e"))]
fn show(app: &AppHandle, popup: Popup) {
    let mut builder = app
        .notification()
        .builder()
        .id(popup.id)
        .title(popup.title)
        .body(popup.body);
    for (key, value) in &popup.extra {
        builder = builder.extra(key, value);
    }
    if let Err(e) = builder.show() {
        tracing::warn!("could not show a notification: {e}");
    }
}

/// A test run has no one to read a toast: keep the pop-up for the test to look at.
#[cfg(feature = "e2e")]
fn show(app: &AppHandle, popup: Popup) {
    app.state::<crate::e2e::Shown>().push(popup);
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

/// What the pop-up says when the text is hidden.
const HIDDEN_TEXT: &str = "New message";

/// The body of the pop-up. Hidden text hides everything of what was sent (the
/// question of a poll, an emoji, a file name), not only message bodies.
fn body_text(text: Text, mode: NotificationText, encryption: &EncryptionState) -> String {
    let shown = match mode {
        NotificationText::Always => true,
        // What is not known to be plain is treated as encrypted.
        NotificationText::NotEncrypted => matches!(encryption, EncryptionState::NotEncrypted),
        NotificationText::Never => false,
    };
    match text {
        Text::Content(_) if !shown => HIDDEN_TEXT.to_owned(),
        Text::Content(text) | Text::Notice(text) => text,
    }
}

/// What a pop-up says about an event.
#[derive(Debug, PartialEq, Eq)]
enum Text {
    /// Part of what someone wrote or sent: a message, a poll question, a reaction.
    Content(String),
    /// What happened, saying nothing of the content: a call, a request to join.
    Notice(String),
}

/// What `event_text` needs to know that the event itself doesn't say.
struct Facts<'a> {
    me: &'a UserId,
    /// A room with one other person.
    direct: bool,
    /// We may let people in, so a request to join is ours to answer.
    can_answer_knocks: bool,
    /// The message a reaction is on is ours.
    reacted_to_own: bool,
}

/// Toast title and text for an event, or `None` for kinds we don't announce, our
/// own events, and edits (the message already announced itself).
fn event_text(event: &AnySyncTimelineEvent, facts: &Facts) -> Option<Text> {
    if event.sender() == facts.me {
        return None;
    }
    let content = |text: String| Some(Text::Content(text));
    match event {
        AnySyncTimelineEvent::MessageLike(event) => match event {
            AnySyncMessageLikeEvent::RoomMessage(SyncMessageLikeEvent::Original(e)) => {
                if matches!(e.content.relates_to, Some(Relation::Replacement(_))) {
                    return None;
                }
                content(message_text(&e.content.msgtype))
            }
            AnySyncMessageLikeEvent::RoomEncrypted(SyncMessageLikeEvent::Original(_)) => {
                content("Sent an encrypted message".to_owned())
            }
            AnySyncMessageLikeEvent::Sticker(SyncMessageLikeEvent::Original(_)) => {
                content("Sent a sticker".to_owned())
            }
            AnySyncMessageLikeEvent::PollStart(SyncMessageLikeEvent::Original(e)) => {
                if matches!(e.content.relates_to, Some(Relation::Replacement(_))) {
                    return None;
                }
                let question = e
                    .content
                    .poll
                    .question
                    .text
                    .find_plain()
                    .unwrap_or_default();
                content(poll_text(question))
            }
            AnySyncMessageLikeEvent::UnstablePollStart(SyncMessageLikeEvent::Original(e)) => {
                // A replacement is an edit.
                let UnstablePollStartEventContent::New(new) = &e.content else {
                    return None;
                };
                content(poll_text(&new.poll_start.question.text))
            }
            AnySyncMessageLikeEvent::Reaction(SyncMessageLikeEvent::Original(e)) => {
                facts.reacted_to_own.then(|| {
                    Text::Content(format!(
                        "Reacted with {}",
                        truncate(&e.content.relates_to.key)
                    ))
                })
            }
            AnySyncMessageLikeEvent::CallInvite(SyncMessageLikeEvent::Original(_)) => {
                Some(Text::Notice(call_text(facts.direct)))
            }
            AnySyncMessageLikeEvent::RtcNotification(SyncMessageLikeEvent::Original(e)) => {
                // Only a ring: the other kind is a quiet heads-up.
                (e.content.notification_type == NotificationType::Ring)
                    .then(|| Text::Notice(call_text(facts.direct)))
            }
            _ => None,
        },
        AnySyncTimelineEvent::State(AnySyncStateEvent::RoomMember(SyncStateEvent::Original(e))) => {
            (e.content.membership == MembershipState::Knock && facts.can_answer_knocks)
                .then(|| Text::Notice("Asks to join".to_owned()))
        }
        AnySyncTimelineEvent::State(_) => None,
    }
}

fn call_text(direct: bool) -> String {
    if direct {
        "Is calling you"
    } else {
        "Started a call"
    }
    .to_owned()
}

fn poll_text(question: &str) -> String {
    format!("Started a poll: {}", truncate(question))
}

/// The line of an invitation: a space, a chat with one person, or a room.
fn invite_text(inviter: &str, room: &str, is_space: bool, direct: bool) -> String {
    if direct {
        format!("{inviter} wants to chat with you")
    } else if is_space {
        format!("{inviter} invited you to the space {room}")
    } else {
        format!("{inviter} invited you to {room}")
    }
}

/// Toast title and text for a notification, or `None` when it should stay quiet.
/// `alias_of` is the private alias we gave a person, if any.
async fn describe(
    alias_of: &(dyn Fn(&UserId) -> Option<String> + Sync),
    me: &UserId,
    notification: &Notification,
    room: &Room,
    client: &Client,
    muted_users: &BTreeSet<String>,
) -> Option<(String, Text)> {
    match &notification.event {
        RawAnySyncOrStrippedTimelineEvent::Sync(raw) => {
            let event = raw.deserialize().ok()?;
            let sender = event.sender();
            if is_silenced(sender, me, muted_users) || client.is_user_ignored(sender).await {
                return None;
            }
            let facts = Facts {
                me,
                direct: room.direct_targets_length() > 0,
                can_answer_knocks: can_answer_knocks(&event, room, me).await,
                reacted_to_own: reacted_to_own(&event, room, me).await,
            };
            let text = event_text(&event, &facts)?;
            let name = display_name(alias_of, room, sender).await;
            let title = if facts.direct {
                name
            } else {
                format!("{name} in {}", room_name(room).await)
            };
            Some((title, text))
        }
        RawAnySyncOrStrippedTimelineEvent::Stripped(raw) => {
            // An invite: the stripped member event for us.
            let AnyStrippedStateEvent::RoomMember(event) = raw.deserialize().ok()? else {
                return None;
            };
            if event.state_key != me || event.content.membership != MembershipState::Invite {
                return None;
            }
            if is_silenced(&event.sender, me, muted_users)
                || client.is_user_ignored(&event.sender).await
            {
                return None;
            }
            let inviter = display_name(alias_of, room, &event.sender).await;
            let direct =
                event.content.is_direct == Some(true) || room.is_direct().await.unwrap_or(false);
            let text = invite_text(&inviter, &room_name(room).await, room.is_space(), direct);
            Some(("New invitation".to_owned(), Text::Notice(text)))
        }
    }
}

/// We never notify for ourselves, nor for people muted from the app.
fn is_silenced(sender: &UserId, me: &UserId, muted_users: &BTreeSet<String>) -> bool {
    sender == me || muted_users.contains(sender.as_str())
}

/// A request to join a room where we may let people in.
async fn can_answer_knocks(event: &AnySyncTimelineEvent, room: &Room, me: &UserId) -> bool {
    let AnySyncTimelineEvent::State(AnySyncStateEvent::RoomMember(SyncStateEvent::Original(e))) =
        event
    else {
        return false;
    };
    if e.content.membership != MembershipState::Knock {
        return false;
    }
    room.power_levels()
        .await
        .is_ok_and(|levels| levels.user_can_invite(me))
}

/// Is this a reaction to a message of ours? Looks the message up, but not for long.
async fn reacted_to_own(event: &AnySyncTimelineEvent, room: &Room, me: &UserId) -> bool {
    let AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::Reaction(
        SyncMessageLikeEvent::Original(e),
    )) = event
    else {
        return false;
    };
    let lookup = room.load_or_fetch_event(&e.content.relates_to.event_id, None);
    match tokio::time::timeout(Duration::from_secs(3), lookup).await {
        Ok(Ok(target)) => target
            .raw()
            .get_field::<OwnedUserId>("sender")
            .ok()
            .flatten()
            .is_some_and(|sender| sender == me),
        _ => false,
    }
}

async fn room_name(room: &Room) -> String {
    room_names::room_label(room)
        .await
        .map_or_else(|| "a room".to_owned(), |l| l.name)
}

/// The private alias if one is set, else the room display name, else the localpart.
async fn display_name(
    alias_of: &(dyn Fn(&UserId) -> Option<String> + Sync),
    room: &Room,
    user_id: &UserId,
) -> String {
    if let Some(alias) = alias_of(user_id) {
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

    const ME: &str = "@me:hs.org";
    const MAYA: &str = "@maya:hs.org";

    fn sync_event(kind: &str, sender: &str, content: Value) -> Value {
        serde_json::json!({
            "type": kind,
            "event_id": "$e1",
            "sender": sender,
            "origin_server_ts": 1_000,
            "content": content,
        })
    }

    fn member_event(sender: &str, membership: &str) -> Value {
        let mut event = sync_event(
            "m.room.member",
            sender,
            serde_json::json!({ "membership": membership }),
        );
        event["state_key"] = sender.into();
        event
    }

    fn parse(event: &Value) -> AnySyncTimelineEvent {
        serde_json::from_value(event.clone()).unwrap()
    }

    fn text(event: &Value, change: impl FnOnce(&mut Facts)) -> Option<Text> {
        let me = UserId::parse(ME).unwrap();
        let mut facts = Facts {
            me: &me,
            direct: false,
            can_answer_knocks: false,
            reacted_to_own: false,
        };
        change(&mut facts);
        event_text(&parse(event), &facts)
    }

    fn said(event: &Value) -> Option<Text> {
        text(event, |_| {})
    }

    fn content(s: &str) -> Option<Text> {
        Some(Text::Content(s.to_owned()))
    }

    fn notice(s: &str) -> Option<Text> {
        Some(Text::Notice(s.to_owned()))
    }

    fn message(body: Value) -> Value {
        sync_event("m.room.message", MAYA, body)
    }

    fn sticker(sender: &str) -> Value {
        let body = serde_json::json!({ "body": "x", "url": "mxc://x/y", "info": {} });
        sync_event("m.sticker", sender, body)
    }

    fn reaction() -> Value {
        sync_event(
            "m.reaction",
            MAYA,
            serde_json::json!({
                "m.relates_to": { "rel_type": "m.annotation", "event_id": "$mine", "key": "👍" }
            }),
        )
    }

    #[test]
    fn a_message_reads_as_it_always_did() {
        let plain = message(serde_json::json!({ "msgtype": "m.text", "body": "hello" }));
        assert_eq!(said(&plain), content("hello"));
        let image = message(
            serde_json::json!({ "msgtype": "m.image", "body": "a.png", "url": "mxc://x/y" }),
        );
        assert_eq!(said(&image), content("Sent an image"));
        let file = message(
            serde_json::json!({ "msgtype": "m.file", "body": "plan.pdf", "url": "mxc://x/y" }),
        );
        assert_eq!(said(&file), content("Sent a file: plan.pdf"));
    }

    #[test]
    fn a_reply_or_a_mention_reads_as_the_message() {
        let reply = message(serde_json::json!({
            "msgtype": "m.text",
            "body": "> <@me:hs.org> hi\n\nyes",
            "m.relates_to": { "m.in_reply_to": { "event_id": "$mine" } },
            "m.mentions": { "user_ids": [ME] },
        }));
        assert!(said(&reply).is_some());
    }

    #[test]
    fn an_edit_does_not_notify_again() {
        let edit = message(serde_json::json!({
            "msgtype": "m.text",
            "body": "* fixed",
            "m.new_content": { "msgtype": "m.text", "body": "fixed" },
            "m.relates_to": { "rel_type": "m.replace", "event_id": "$old" },
        }));
        assert_eq!(said(&edit), None);
    }

    #[test]
    fn what_cannot_be_decrypted_says_so() {
        let encrypted = sync_event(
            "m.room.encrypted",
            MAYA,
            serde_json::json!({
                "algorithm": "m.megolm.v1.aes-sha2",
                "ciphertext": "abc",
                "sender_key": "k",
                "device_id": "D",
                "session_id": "s",
            }),
        );
        assert_eq!(said(&encrypted), content("Sent an encrypted message"));
    }

    #[test]
    fn a_sticker_says_so() {
        assert_eq!(said(&sticker(MAYA)), content("Sent a sticker"));
    }

    #[test]
    fn a_poll_gives_its_question_stable_or_not() {
        let stable = sync_event(
            "m.poll.start",
            MAYA,
            serde_json::json!({
                "m.poll": {
                    "question": { "m.text": [{ "mimetype": "text/plain", "body": "Lunch?" }] },
                    "kind": "m.disclosed",
                    "max_selections": 1,
                    "answers": [
                        { "m.id": "a", "m.text": [{ "mimetype": "text/plain", "body": "Soup" }] },
                    ],
                },
                "m.text": [{ "mimetype": "text/plain", "body": "Lunch?" }],
            }),
        );
        assert_eq!(said(&stable), content("Started a poll: Lunch?"));
        let unstable = sync_event(
            "org.matrix.msc3381.poll.start",
            MAYA,
            serde_json::json!({
                "org.matrix.msc3381.poll.start": {
                    "question": { "org.matrix.msc1767.text": "Tea?" },
                    "kind": "org.matrix.msc3381.poll.disclosed",
                    "max_selections": 1,
                    "answers": [
                        { "id": "a", "org.matrix.msc1767.text": "Green" },
                    ],
                },
                "org.matrix.msc1767.text": "Tea?",
            }),
        );
        assert_eq!(said(&unstable), content("Started a poll: Tea?"));
    }

    #[test]
    fn a_reaction_notifies_only_on_our_own_message() {
        let own = text(&reaction(), |f| f.reacted_to_own = true);
        assert_eq!(own, content("Reacted with 👍"));
        assert_eq!(said(&reaction()), None);
    }

    #[test]
    fn a_call_is_told_apart_in_a_chat_with_one_person() {
        let invite = sync_event(
            "m.call.invite",
            MAYA,
            serde_json::json!({
                "call_id": "c",
                "lifetime": 60_000,
                "version": "1",
                "offer": { "type": "offer", "sdp": "" },
            }),
        );
        assert_eq!(text(&invite, |f| f.direct = true), notice("Is calling you"));
        assert_eq!(said(&invite), notice("Started a call"));
        let ring = |kind: &str| {
            sync_event(
                "m.rtc.notification",
                MAYA,
                serde_json::json!({
                    "sender_ts": 1_000,
                    "lifetime": 30_000,
                    "notification_type": kind,
                }),
            )
        };
        assert_eq!(
            text(&ring("ring"), |f| f.direct = true),
            notice("Is calling you")
        );
        assert_eq!(said(&ring("ring")), notice("Started a call"));
        // A quiet heads-up is not a ring.
        assert_eq!(said(&ring("notification")), None);
    }

    #[test]
    fn a_request_to_join_notifies_only_those_who_may_answer() {
        let knock = member_event(MAYA, "knock");
        assert_eq!(
            text(&knock, |f| f.can_answer_knocks = true),
            notice("Asks to join")
        );
        assert_eq!(said(&knock), None);
        // Other changes of membership are not announced.
        for membership in ["join", "leave", "invite"] {
            let event = member_event(MAYA, membership);
            assert_eq!(text(&event, |f| f.can_answer_knocks = true), None);
        }
    }

    #[test]
    fn our_own_events_never_notify() {
        let own = sync_event(
            "m.room.message",
            ME,
            serde_json::json!({ "msgtype": "m.text", "body": "me" }),
        );
        assert_eq!(said(&own), None);
        assert_eq!(said(&sticker(ME)), None);
        let own_knock = member_event(ME, "knock");
        assert_eq!(text(&own_knock, |f| f.can_answer_knocks = true), None);
    }

    /// Every kind of content, as it would show, with the text on and off.
    fn every_content() -> Vec<Text> {
        [
            "hello",
            "Sent an image",
            "Sent a file: salaries.xlsx",
            "Sent an encrypted message",
            "Sent a sticker",
            "Started a poll: Who stays late?",
            "Reacted with 🎉",
        ]
        .map(|t| Text::Content(t.to_owned()))
        .into()
    }

    #[test]
    fn hidden_text_shows_nothing_of_what_was_sent() {
        for mode in [NotificationText::Never, NotificationText::NotEncrypted] {
            for text in every_content() {
                let body = body_text(text, mode, &EncryptionState::Encrypted);
                assert_eq!(body, "New message");
            }
        }
        // A request to join or a call says nothing of the content: it stays.
        let call = Text::Notice("Is calling you".to_owned());
        let body = body_text(call, NotificationText::Never, &EncryptionState::Encrypted);
        assert_eq!(body, "Is calling you");
    }

    #[test]
    fn text_is_shown_when_the_setting_allows_it() {
        let say =
            |mode, encryption| body_text(Text::Content("hello".to_owned()), mode, &encryption);
        assert_eq!(
            say(NotificationText::Always, EncryptionState::Encrypted),
            "hello"
        );
        assert_eq!(
            say(NotificationText::Always, EncryptionState::Unknown),
            "hello"
        );
        assert_eq!(
            say(
                NotificationText::NotEncrypted,
                EncryptionState::NotEncrypted
            ),
            "hello"
        );
        assert_eq!(
            say(NotificationText::NotEncrypted, EncryptionState::Encrypted),
            "New message"
        );
        // Not knowing is not good enough to show it.
        assert_eq!(
            say(NotificationText::NotEncrypted, EncryptionState::Unknown),
            "New message"
        );
        assert_eq!(
            say(NotificationText::Never, EncryptionState::NotEncrypted),
            "New message"
        );
    }

    #[test]
    fn our_own_and_muted_people_are_silenced() {
        let me = UserId::parse(ME).unwrap();
        let maya = UserId::parse(MAYA).unwrap();
        let muted = BTreeSet::from([MAYA.to_owned()]);
        assert!(is_silenced(&me, &me, &BTreeSet::new()));
        assert!(is_silenced(&maya, &me, &muted));
        assert!(!is_silenced(&maya, &me, &BTreeSet::new()));
    }

    #[test]
    fn a_redacted_event_is_not_announced() {
        let mut redacted = sync_event("m.room.message", MAYA, serde_json::json!({}));
        redacted["unsigned"] = serde_json::json!({
            "redacted_because": {
                "type": "m.room.redaction",
                "event_id": "$r",
                "sender": MAYA,
                "origin_server_ts": 2_000,
                "content": {},
                "redacts": "$e1",
            },
        });
        assert_eq!(said(&redacted), None);
    }

    #[test]
    fn an_invitation_names_what_we_are_invited_to() {
        assert_eq!(
            invite_text("Maya", "Garden", false, false),
            "Maya invited you to Garden"
        );
        assert_eq!(
            invite_text("Maya", "Garden Club", true, false),
            "Maya invited you to the space Garden Club"
        );
        assert_eq!(
            invite_text("Maya", "Maya", false, true),
            "Maya wants to chat with you"
        );
    }

    /// With the server's default rules, only some kinds reach the handler at
    /// all: `should_notify` is the SDK's call, not ours.
    #[tokio::test]
    async fn only_some_kinds_reach_the_handler_with_the_default_rules() {
        use matrix_sdk::ruma::{
            push::{PushConditionRoomCtx, Ruleset},
            room_id,
            serde::Raw,
            uint,
        };
        let me = UserId::parse(ME).unwrap();
        let rules = Ruleset::server_default(&me);
        let context = PushConditionRoomCtx::new(
            room_id!("!r:hs.org").to_owned(),
            uint!(3),
            me.clone(),
            "me".to_owned(),
        );
        let reaches = async |event: Value| {
            let raw: Raw<AnySyncTimelineEvent> = serde_json::from_value(event).unwrap();
            let actions = rules.get_actions(&raw, &context).await;
            actions.iter().any(|a| a.should_notify())
        };
        let encrypted = sync_event(
            "m.room.encrypted",
            MAYA,
            serde_json::json!({ "algorithm": "m.megolm.v1.aes-sha2" }),
        );
        assert!(reaches(encrypted).await);
        let hello = message(serde_json::json!({ "msgtype": "m.text", "body": "hi" }));
        assert!(reaches(hello).await);
        let call = sync_event("m.call.invite", MAYA, serde_json::json!({}));
        assert!(reaches(call).await);
        // Off by default (the reaction rule is one the settings page turns on).
        assert!(!reaches(reaction()).await);
        // No default rule asks for these: only rules added elsewhere can.
        assert!(!reaches(member_event(MAYA, "knock")).await);
        assert!(!reaches(sticker(MAYA)).await);
    }

    #[test]
    fn long_text_is_cut_on_a_char_boundary() {
        assert_eq!(truncate("hello"), "hello");
        let long = "é".repeat(MAX_BODY_CHARS + 10);
        let cut = truncate(&long);
        assert_eq!(cut.chars().count(), MAX_BODY_CHARS + 1);
        assert!(cut.ends_with('…'));
    }

    /// A joined room called "Garden" with Maya (who has a display name) and
    /// spam in it, for an account that ignores the spammer.
    async fn garden() -> (
        matrix_sdk::test_utils::mocks::MatrixMockServer,
        Client,
        Room,
    ) {
        use matrix_sdk::test_utils::mocks::MatrixMockServer;
        use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let id = matrix_sdk::ruma::room_id!("!garden:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.member(&me))
                    .add_state_event(
                        f.member(UserId::parse(MAYA).unwrap())
                            .sender(UserId::parse(MAYA).unwrap())
                            .display_name("Maya Lopez"),
                    )
                    .add_state_event(f.room_name("Garden")),
            )
            .await;
        server
            .mock_sync()
            .ok_and_run(&client, |sync| {
                sync.add_custom_global_account_data(serde_json::json!({
                    "type": "m.ignored_user_list",
                    "content": { "ignored_users": { "@spam:hs.org": {} } },
                }));
            })
            .await;
        (server, client, room)
    }

    fn sync_notification(event: Value) -> Notification {
        Notification {
            actions: Vec::new(),
            event: RawAnySyncOrStrippedTimelineEvent::Sync(serde_json::from_value(event).unwrap()),
        }
    }

    fn invitation(sender: &str, for_whom: &str, membership: &str) -> Notification {
        Notification {
            actions: Vec::new(),
            event: RawAnySyncOrStrippedTimelineEvent::Stripped(
                serde_json::from_value(serde_json::json!({
                    "type": "m.room.member",
                    "state_key": for_whom,
                    "sender": sender,
                    "content": { "membership": membership },
                }))
                .unwrap(),
            ),
        }
    }

    fn text_message(sender: &str) -> Notification {
        sync_notification(sync_event(
            "m.room.message",
            sender,
            serde_json::json!({ "msgtype": "m.text", "body": "hello" }),
        ))
    }

    #[tokio::test]
    async fn a_message_is_announced_with_who_it_is_from_and_where() {
        let (_server, client, room) = garden().await;
        let me = client.user_id().unwrap().to_owned();
        let none = |_: &UserId| None;
        let muted = BTreeSet::new();

        let (title, text) = describe(&none, &me, &text_message(MAYA), &room, &client, &muted)
            .await
            .unwrap();
        assert_eq!(title, "Maya Lopez in Garden");
        assert_eq!(text, Text::Content("hello".into()));

        // Our own name for the person wins.
        let alias = |user: &UserId| (user.as_str() == MAYA).then(|| "Mum".to_owned());
        let (title, _) = describe(&alias, &me, &text_message(MAYA), &room, &client, &muted)
            .await
            .unwrap();
        assert_eq!(title, "Mum in Garden");
    }

    #[tokio::test]
    async fn nothing_is_announced_from_ourselves_muted_or_ignored_people() {
        let (_server, client, room) = garden().await;
        let me = client.user_id().unwrap().to_owned();
        let none = |_: &UserId| None;
        let describe_for = async |who: &str, muted: &[&str]| {
            let muted = muted.iter().map(|m| m.to_string()).collect();
            describe(&none, &me, &text_message(who), &room, &client, &muted).await
        };
        assert!(describe_for(MAYA, &[]).await.is_some());
        assert!(describe_for(MAYA, &[MAYA]).await.is_none());
        assert!(describe_for("@spam:hs.org", &[]).await.is_none());
        assert!(describe_for(me.as_str(), &[]).await.is_none());
    }

    #[tokio::test]
    async fn an_invitation_is_announced_only_when_it_is_for_us_and_from_someone_heard() {
        let (_server, client, room) = garden().await;
        let me = client.user_id().unwrap().to_owned();
        let none = |_: &UserId| None;
        let muted = BTreeSet::new();
        let ask = async |note: Notification, alias: &(dyn Fn(&UserId) -> Option<String> + Sync)| {
            describe(alias, &me, &note, &room, &client, &muted).await
        };

        let (title, text) = ask(invitation(MAYA, me.as_str(), "invite"), &none)
            .await
            .unwrap();
        assert_eq!(title, "New invitation");
        assert_eq!(
            text,
            Text::Notice("Maya Lopez invited you to Garden".into())
        );

        let alias = |_: &UserId| Some("Mum".to_owned());
        let (_, text) = ask(invitation(MAYA, me.as_str(), "invite"), &alias)
            .await
            .unwrap();
        assert_eq!(text, Text::Notice("Mum invited you to Garden".into()));

        // For someone else, or not an invitation, or from someone we ignore.
        assert!(
            ask(invitation(MAYA, "@sam:hs.org", "invite"), &none)
                .await
                .is_none()
        );
        assert!(
            ask(invitation(MAYA, me.as_str(), "join"), &none)
                .await
                .is_none()
        );
        assert!(
            ask(invitation("@spam:hs.org", me.as_str(), "invite"), &none)
                .await
                .is_none()
        );
        let muted_maya: BTreeSet<String> = [MAYA.to_owned()].into();
        let muted = describe(
            &none,
            &me,
            &invitation(MAYA, me.as_str(), "invite"),
            &room,
            &client,
            &muted_maya,
        )
        .await;
        assert!(muted.is_none());
    }
}
