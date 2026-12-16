//! Reading and changing a room's name, topic, picture and access rules.

use matrix_sdk::{
    Client, Room,
    ruma::{
        RoomId,
        api::{client::state::get_state_event_for_key, error::ErrorKind},
        events::{
            StateEventType,
            room::{history_visibility::HistoryVisibility, join_rules::JoinRule},
        },
    },
};
use matrix_sdk_base::deserialized_responses::RawAnySyncOrStrippedState;
use mime::Mime;
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{State, ipc::InvokeBody};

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

fn get_room(client: &Client, room_id: &str) -> CmdResult<Room> {
    let room_id = RoomId::parse(room_id).map_err(err)?;
    client
        .get_room(&room_id)
        .ok_or_else(|| "Unknown room".to_owned())
}

/// Largest room picture we upload.
const MAX_AVATAR_BYTES: usize = 10 * 1024 * 1024;

/// The content of a state event as the server has it now, or `None` when the
/// room has no such event. What we keep locally can be older: our own last
/// change only gets there with the next sync.
pub async fn server_state(room: &Room, event: StateEventType) -> CmdResult<Option<Value>> {
    let request =
        get_state_event_for_key::v3::Request::new(room.room_id().to_owned(), event, String::new());
    match room.client().send(request).await {
        Ok(response) => serde_json::from_str(response.event_or_content.get())
            .map(Some)
            .map_err(err),
        Err(e) if e.client_api_error_kind() == Some(&ErrorKind::NotFound) => Ok(None),
        Err(e) => Err(err(e)),
    }
}

/// The same, or what we know locally when the server doesn't answer. To show
/// it, never to base a change on it.
pub async fn known_state(room: &Room, event: StateEventType) -> CmdResult<Option<Value>> {
    match server_state(room, event.clone()).await {
        Ok(content) => Ok(content),
        Err(e) => {
            tracing::debug!("reading {event} from the server: {e}");
            let raw = room.get_state_event(event, "").await.map_err(err)?;
            match raw {
                Some(RawAnySyncOrStrippedState::Sync(raw)) => raw.get_field("content"),
                Some(RawAnySyncOrStrippedState::Stripped(raw)) => raw.get_field("content"),
                None => Ok(None),
            }
            .map_err(err)
        }
    }
}

/// Who can join, as the settings dialog offers it.
fn join_rule_name(rule: Option<&JoinRule>) -> &'static str {
    match rule {
        Some(JoinRule::Public) => "public",
        Some(JoinRule::Invite) => "invite",
        // Knock, restricted to a space, and anything newer: shown, not editable.
        _ => "other",
    }
}

fn history_name(visibility: Option<&HistoryVisibility>) -> &'static str {
    match visibility {
        Some(HistoryVisibility::Shared) => "shared",
        Some(HistoryVisibility::Invited) => "invited",
        Some(HistoryVisibility::Joined) => "joined",
        Some(HistoryVisibility::WorldReadable) => "world_readable",
        _ => "other",
    }
}

/// The room's settings and which of them we may change.
#[derive(Serialize)]
pub struct RoomSettings {
    name: String,
    topic: String,
    /// JSON-encoded `MediaSource` of the picture, for `media://`.
    avatar: Option<String>,
    /// public | invite | other
    join_rule: &'static str,
    /// shared | invited | joined | world_readable | other
    history: &'static str,
    can_edit_name: bool,
    can_edit_topic: bool,
    can_edit_avatar: bool,
    can_edit_join_rule: bool,
    can_edit_history: bool,
}

#[tauri::command]
pub async fn room_settings(auth: State<'_, AppState>, room_id: String) -> CmdResult<RoomSettings> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    let can = |event: StateEventType| levels.user_can_send_state(me, event);
    Ok(RoomSettings {
        name: room.name().unwrap_or_default(),
        topic: room.topic().unwrap_or_default(),
        avatar: room.avatar_url().and_then(|url| {
            serde_json::to_string(&matrix_sdk::ruma::events::room::MediaSource::Plain(url)).ok()
        }),
        join_rule: join_rule_name(room.join_rule().as_ref()),
        history: history_name(room.history_visibility().as_ref()),
        can_edit_name: can(StateEventType::RoomName),
        can_edit_topic: can(StateEventType::RoomTopic),
        can_edit_avatar: can(StateEventType::RoomAvatar),
        can_edit_join_rule: can(StateEventType::RoomJoinRules),
        can_edit_history: can(StateEventType::RoomHistoryVisibility),
    })
}

/// Fields left out are left alone.
#[derive(Deserialize)]
pub struct RoomSettingsChange {
    name: Option<String>,
    topic: Option<String>,
    join_rule: Option<String>,
    history: Option<String>,
}

fn parse_join_rule(name: &str) -> CmdResult<JoinRule> {
    match name {
        "public" => Ok(JoinRule::Public),
        "invite" => Ok(JoinRule::Invite),
        other => Err(format!("Unknown join rule \"{other}\"")),
    }
}

fn parse_history(name: &str) -> CmdResult<HistoryVisibility> {
    match name {
        "shared" => Ok(HistoryVisibility::Shared),
        "invited" => Ok(HistoryVisibility::Invited),
        "joined" => Ok(HistoryVisibility::Joined),
        "world_readable" => Ok(HistoryVisibility::WorldReadable),
        other => Err(format!("Unknown history setting \"{other}\"")),
    }
}

/// Apply the changes one by one; the first failure stops the rest and is
/// reported, with what was already applied staying applied.
#[tauri::command]
pub async fn update_room_settings(
    auth: State<'_, AppState>,
    room_id: String,
    change: RoomSettingsChange,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    // Validate everything before sending anything.
    let join_rule = change
        .join_rule
        .as_deref()
        .map(parse_join_rule)
        .transpose()?;
    let history = change.history.as_deref().map(parse_history).transpose()?;

    if let Some(name) = change.name {
        room.set_name(name.trim().to_owned()).await.map_err(err)?;
    }
    if let Some(topic) = change.topic {
        room.set_room_topic(topic.trim()).await.map_err(err)?;
    }
    if let Some(rule) = join_rule {
        room.privacy_settings()
            .update_join_rule(rule)
            .await
            .map_err(err)?;
    }
    if let Some(visibility) = history {
        room.privacy_settings()
            .update_room_history_visibility(visibility)
            .await
            .map_err(err)?;
    }
    Ok(())
}

/// Set the room picture. The body is the image; headers carry the
/// percent-encoded `x-room-id` and `x-mime`.
#[tauri::command]
pub async fn set_room_avatar(
    auth: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CmdResult<()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the picture's bytes".into());
    };
    if bytes.len() > MAX_AVATAR_BYTES {
        return Err("That picture is too large (10 MB at most)".into());
    }
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|v| percent_decode_str(v).decode_utf8_lossy().into_owned())
    };
    let room_id = header("x-room-id").ok_or("Missing room")?;
    let mime: Mime = header("x-mime")
        .and_then(|m| m.parse().ok())
        .ok_or("Missing picture type")?;
    if mime.type_() != mime::IMAGE {
        return Err("The room picture must be an image".into());
    }
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    room.upload_avatar(&mime, bytes.clone(), None)
        .await
        .map_err(err)?;
    Ok(())
}

#[tauri::command]
pub async fn remove_room_avatar(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    get_room(&client, &room_id)?
        .remove_avatar()
        .await
        .map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_rules_round_trip() {
        assert_eq!(join_rule_name(Some(&JoinRule::Public)), "public");
        assert_eq!(join_rule_name(Some(&JoinRule::Invite)), "invite");
        assert_eq!(join_rule_name(Some(&JoinRule::Knock)), "other");
        assert!(matches!(parse_join_rule("invite"), Ok(JoinRule::Invite)));
        assert!(parse_join_rule("other").is_err());
    }

    #[test]
    fn history_round_trip() {
        for name in ["shared", "invited", "joined", "world_readable"] {
            let parsed = parse_history(name).unwrap();
            assert_eq!(history_name(Some(&parsed)), name);
        }
        assert!(parse_history("nonsense").is_err());
    }
}
