//! Desktop notifications for new messages and invites.
//!
//! The SDK evaluates the account's push rules for every synced event and hands
//! the ones that should notify to a handler registered on the client. It runs
//! in the backend, so notifications still appear while the window is hidden in
//! the tray. Mentions-only rooms and the like are the user's push rules,
//! honored as-is. Rooms and spaces muted from the app (for a while or for good)
//! are kept in the local settings and checked here.

use std::collections::{BTreeSet, HashSet};

use matrix_sdk::{
    Client, Room,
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
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::{auth::AppState, rooms::ChatState, session, settings};

/// Longest message excerpt shown in a toast.
const MAX_BODY_CHARS: usize = 200;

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
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        tracing::warn!("could not show a notification: {e}");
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
                format!("{sender} in {}", room_name(room))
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
                format!("{inviter} invited you to {}", room_name(room)),
            ))
        }
    }
}

fn room_name(room: &Room) -> String {
    room.cached_display_name()
        .map(|n| n.to_string())
        .or_else(|| room.name())
        .unwrap_or_else(|| "a room".to_owned())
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

    #[test]
    fn long_text_is_cut_on_a_char_boundary() {
        assert_eq!(truncate("hello"), "hello");
        let long = "é".repeat(MAX_BODY_CHARS + 10);
        let cut = truncate(&long);
        assert_eq!(cut.chars().count(), MAX_BODY_CHARS + 1);
        assert!(cut.ends_with('…'));
    }
}
