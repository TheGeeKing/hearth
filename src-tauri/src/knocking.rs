//! Asking to join a room that is not open to everyone ("knocking"), and
//! answering such requests as a room admin.

use matrix_sdk::{
    Client, RoomMemberships,
    ruma::{OwnedRoomOrAliasId, RoomId, UserId},
};
use serde::Serialize;
use tauri::State;

use crate::{auth::AppState, membership::parse_join_target};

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

/// Longest message sent with a request.
const MAX_REASON_CHARS: usize = 500;

fn clean_reason(reason: Option<String>) -> Option<String> {
    reason
        .map(|r| r.trim().chars().take(MAX_REASON_CHARS).collect::<String>())
        .filter(|r| !r.is_empty())
}

/// Ask to join a room (by address, ID or matrix.to link), with an optional
/// message for the people who decide. Returns the room ID.
#[tauri::command]
pub async fn knock_room(
    auth: State<'_, AppState>,
    target: String,
    reason: Option<String>,
) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    let (target, via) = parse_join_target(&target)?;
    let id = OwnedRoomOrAliasId::try_from(target.as_str())
        .map_err(|_| format!("\"{target}\" is not a room address (like #room:server.org)"))?;
    let room = client
        .knock(id, clean_reason(reason), via)
        .await
        .map_err(|e| format!("Could not ask to join: {e}"))?;
    Ok(room.room_id().to_string())
}

#[derive(Serialize)]
pub struct KnockView {
    user_id: String,
    display_name: Option<String>,
    /// What they wrote when asking.
    reason: Option<String>,
}

#[derive(Serialize)]
pub struct KnockList {
    requests: Vec<KnockView>,
    /// We may invite, so we may accept; declining needs the right to remove.
    can_answer: bool,
}

/// Who is asking to join a room we are in.
#[tauri::command]
pub async fn knock_requests(auth: State<'_, AppState>, room_id: String) -> CmdResult<KnockList> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    let can_answer = levels.user_can_invite(me);
    if !can_answer {
        // Nothing to show, and no reason to read the member list.
        return Ok(KnockList {
            requests: Vec::new(),
            can_answer,
        });
    }
    let requests = room
        .members_no_sync(RoomMemberships::KNOCK)
        .await
        .map_err(err)?
        .into_iter()
        .map(|m| KnockView {
            user_id: m.user_id().to_string(),
            display_name: m.display_name().map(str::to_owned),
            reason: m.event().reason().map(str::to_owned),
        })
        .collect();
    Ok(KnockList {
        requests,
        can_answer,
    })
}

/// Let someone in (invite them), or turn the request down, optionally banning
/// them so they can't ask again.
#[tauri::command]
pub async fn answer_knock(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    accept: bool,
    ban: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let user = <&UserId>::try_from(user_id.as_str()).map_err(err)?;
    if accept {
        room.invite_user_by_id(user).await.map_err(err)
    } else if ban {
        room.ban_user(user, None).await.map_err(err)
    } else {
        room.kick_user(user, None).await.map_err(err)
    }
}

/// Withdraw a request we made (or leave a room we are knocking on).
#[tauri::command]
pub async fn cancel_knock(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    room.leave().await.map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reasons_are_trimmed_and_capped() {
        assert_eq!(clean_reason(None), None);
        assert_eq!(clean_reason(Some("   ".into())), None);
        assert_eq!(clean_reason(Some(" hi ".into())).as_deref(), Some("hi"));
        let long = clean_reason(Some("x".repeat(900))).unwrap();
        assert_eq!(long.chars().count(), MAX_REASON_CHARS);
    }
}
