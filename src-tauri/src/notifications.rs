//! Desktop notifications for new messages and invites.
//!
//! The SDK evaluates the account's push rules for every synced event and hands
//! the ones that should notify to a handler registered on the client. It runs
//! in the backend, so notifications still appear while the window is hidden in
//! the tray. Muted rooms, mentions-only rooms and the like are the user's push
//! rules, honored as-is.

use matrix_sdk::{
    Client, Room,
    deserialized_responses::RawAnySyncOrStrippedTimelineEvent,
    ruma::{
        UserId,
        events::{
            AnyStrippedStateEvent, AnySyncMessageLikeEvent, AnySyncTimelineEvent,
            SyncMessageLikeEvent, room::message::MessageType,
        },
    },
    sync::Notification,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::{rooms::ChatState, settings};

/// Longest message excerpt shown in a toast.
const MAX_BODY_CHARS: usize = 200;

/// Notify for every event the push rules select. Call once per client.
pub async fn register(client: &Client, app: AppHandle) {
    client
        .register_notification_handler(move |notification, room, _client| {
            let app = app.clone();
            async move { handle(app, notification, room).await }
        })
        .await;
}

async fn handle(app: AppHandle, notification: Notification, room: Room) {
    if !notification.actions.iter().any(|a| a.should_notify()) {
        return;
    }
    if !settings::load(&app).notifications {
        return;
    }
    // Someone looking at the room doesn't need a toast for it.
    if window_is_focused(&app) && app.state::<ChatState>().is_open(room.room_id()).await {
        return;
    }

    let Some((title, body)) = describe(&notification, &room).await else {
        return;
    };
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        tracing::warn!("could not show a notification: {e}");
    }
}

fn window_is_focused(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false))
}

/// Toast title and text for an event, or `None` for kinds we don't announce.
async fn describe(notification: &Notification, room: &Room) -> Option<(String, String)> {
    match &notification.event {
        RawAnySyncOrStrippedTimelineEvent::Sync(raw) => {
            let AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
                SyncMessageLikeEvent::Original(event),
            )) = raw.deserialize().ok()?
            else {
                return None;
            };
            let sender = display_name(room, &event.sender).await;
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
            let inviter = display_name(room, &event.sender).await;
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

async fn display_name(room: &Room, user_id: &UserId) -> String {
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
