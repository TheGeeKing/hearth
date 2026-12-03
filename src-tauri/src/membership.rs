//! Joining, leaving and creating rooms; invites and direct messages.

use matrix_sdk::{
    Client, Room, RoomState,
    ruma::{
        Int, OwnedServerName, RoomId, RoomOrAliasId, UInt, UserId,
        api::client::{
            directory::get_public_rooms_filtered,
            room::{Visibility, create_room},
        },
        directory::Filter,
        events::{
            InitialStateEvent, StateEventType,
            ignored_user_list::IgnoredUserListEventContent,
            room::{encryption::RoomEncryptionEventContent, power_levels::UserPowerLevel},
        },
        room::JoinRuleKind,
        serde::Raw,
    },
};
use serde::Serialize;
use tauri::State;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Rooms per page in the public room directory.
const DIRECTORY_PAGE_SIZE: u32 = 30;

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

fn parse_user_id(user_id: &str) -> CmdResult<&UserId> {
    <&UserId>::try_from(user_id.trim())
        .map_err(|_| format!("\"{user_id}\" is not a valid user ID (like @name:server.org)"))
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct InviteInfo {
    inviter_id: Option<String>,
    inviter_name: Option<String>,
    is_dm: bool,
}

/// Who invited us to this room.
#[tauri::command]
pub async fn invite_details(auth: State<'_, AppState>, room_id: String) -> CmdResult<InviteInfo> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let invite = room.invite_details().await.map_err(err)?;
    let is_dm = room.is_direct().await.unwrap_or(false);
    Ok(InviteInfo {
        inviter_id: Some(invite.inviter_id.to_string()),
        inviter_name: invite
            .inviter
            .and_then(|member| member.display_name().map(str::to_owned)),
        is_dm,
    })
}

#[tauri::command]
pub async fn accept_invite(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    get_room(&client, &room_id)?.join().await.map_err(err)
}

#[tauri::command]
pub async fn decline_invite(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    get_room(&client, &room_id)?.leave().await.map_err(err)
}

/// Invite someone to a room we're in.
#[tauri::command]
pub async fn invite_user(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let user_id = parse_user_id(&user_id)?;
    get_room(&client, &room_id)?
        .invite_user_by_id(user_id)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn leave_room(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    get_room(&client, &room_id)?.leave().await.map_err(err)
}

// ---------------------------------------------------------------------------
// Joining
// ---------------------------------------------------------------------------

/// Accepts `#alias:server`, `!roomid:server`, or a `https://matrix.to/#/...`
/// link (whose `?via=` servers help joining rooms by ID).
pub(crate) fn parse_join_target(input: &str) -> CmdResult<(String, Vec<OwnedServerName>)> {
    let input = input.trim();
    let input = input
        .strip_prefix("https://matrix.to/#/")
        .or_else(|| input.strip_prefix("matrix.to/#/"))
        .unwrap_or(input);
    let (target, query) = input.split_once('?').unwrap_or((input, ""));
    // matrix.to links may percent-encode the sigil and colon.
    let target = target
        .replace("%23", "#")
        .replace("%21", "!")
        .replace("%3A", ":");
    let via = query
        .split('&')
        .filter_map(|pair| pair.strip_prefix("via="))
        .filter_map(|server| OwnedServerName::try_from(server).ok())
        .collect();
    Ok((target, via))
}

/// Join a room by address, ID or matrix.to link. Returns its room ID.
#[tauri::command]
pub async fn join_room(auth: State<'_, AppState>, target: String) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    let (target, via) = parse_join_target(&target)?;
    let id = <&RoomOrAliasId>::try_from(target.as_str())
        .map_err(|_| format!("\"{target}\" is not a room address (like #room:server.org)"))?;
    let room = client
        .join_room_by_id_or_alias(id, &via)
        .await
        .map_err(|e| format!("Could not join: {e}"))?;
    Ok(room.room_id().to_string())
}

#[derive(Serialize)]
pub struct PublicRoom {
    room_id: String,
    alias: Option<String>,
    name: Option<String>,
    topic: Option<String>,
    members: u64,
    /// Already joined (or invited).
    joined: bool,
    /// A request to join is already waiting for an answer.
    requested: bool,
    /// public | knock | other: knock rooms are asked to, not joined.
    join_rule: &'static str,
}

#[derive(Serialize)]
pub struct DirectoryPage {
    rooms: Vec<PublicRoom>,
    next_batch: Option<String>,
}

/// Search a server's public room directory (our homeserver by default).
#[tauri::command]
pub async fn search_public_rooms(
    auth: State<'_, AppState>,
    query: String,
    server: Option<String>,
    since: Option<String>,
) -> CmdResult<DirectoryPage> {
    let client = current_client(&auth).await?;

    let mut filter = Filter::new();
    let query = query.trim();
    if !query.is_empty() {
        filter.generic_search_term = Some(query.to_owned());
    }
    let mut request = get_public_rooms_filtered::v3::Request::new();
    request.filter = filter;
    request.limit = Some(UInt::from(DIRECTORY_PAGE_SIZE));
    request.since = since;
    request.server = match server.as_deref().map(str::trim) {
        Some(s) if !s.is_empty() => {
            Some(OwnedServerName::try_from(s).map_err(|_| format!("Invalid server name: {s}"))?)
        }
        _ => None,
    };

    let response = client
        .public_rooms_filtered(request)
        .await
        .map_err(|e| format!("Could not search the directory: {e}"))?;

    let rooms = response
        .chunk
        .into_iter()
        .map(|chunk| {
            let joined = client
                .get_room(&chunk.room_id)
                .is_some_and(|r| matches!(r.state(), RoomState::Joined | RoomState::Invited));
            let requested = client
                .get_room(&chunk.room_id)
                .is_some_and(|r| r.state() == RoomState::Knocked);
            let join_rule = match chunk.join_rule {
                JoinRuleKind::Public => "public",
                JoinRuleKind::Knock | JoinRuleKind::KnockRestricted => "knock",
                _ => "other",
            };
            PublicRoom {
                room_id: chunk.room_id.to_string(),
                alias: chunk.canonical_alias.map(|a| a.to_string()),
                name: chunk.name,
                topic: chunk.topic,
                members: u64::from(chunk.num_joined_members),
                joined,
                requested,
                join_rule,
            }
        })
        .collect();
    Ok(DirectoryPage {
        rooms,
        next_batch: response.next_batch,
    })
}

// ---------------------------------------------------------------------------
// Moderation
// ---------------------------------------------------------------------------

/// Power levels people can be given from the profile card. -1 mutes: with the
/// usual `events_default` of 0, the person can read but not write.
const RANKS: [i32; 4] = [-1, 0, 50, 100];

#[derive(Serialize)]
pub struct UserPermissions {
    /// Their power level; null for a room creator, who is above every number.
    rank: Option<i64>,
    can_kick: bool,
    can_ban: bool,
    /// Levels we may give them: empty when we can't change their rank.
    assignable_ranks: Vec<i32>,
    /// Their messages are hidden from us (account-wide ignore list).
    ignored: bool,
}

fn level_number(level: UserPowerLevel) -> Option<i64> {
    match level {
        UserPowerLevel::Int(n) => Some(i64::from(n)),
        _ => None,
    }
}

/// What we may do about this person in this room.
#[tauri::command]
pub async fn user_permissions(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
) -> CmdResult<UserPermissions> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let target = parse_user_id(&user_id)?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;

    let (mine, theirs) = (
        level_number(levels.for_user(me)),
        level_number(levels.for_user(target)),
    );
    // A creator outranks everyone; otherwise the higher number wins.
    let outranks = match (mine, theirs) {
        (_, None) => false,
        (None, Some(_)) => true,
        (Some(a), Some(b)) => a > b,
    };
    let can_set_rank =
        target != me && outranks && levels.user_can_send_state(me, StateEventType::RoomPowerLevels);
    let assignable_ranks = if can_set_rank {
        RANKS
            .into_iter()
            .filter(|r| mine.is_none_or(|m| i64::from(*r) <= m))
            .collect()
    } else {
        Vec::new()
    };
    let ignored = client
        .account()
        .account_data::<IgnoredUserListEventContent>()
        .await
        .ok()
        .flatten()
        .and_then(|raw| raw.deserialize().ok())
        .is_some_and(|list| list.ignored_users.contains_key(target));
    Ok(UserPermissions {
        rank: theirs,
        can_kick: target != me && levels.user_can_kick_user(me, target),
        can_ban: target != me && levels.user_can_ban_user(me, target),
        assignable_ranks,
        ignored,
    })
}

/// Give someone a power level in the room.
#[tauri::command]
pub async fn set_user_rank(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    rank: i32,
) -> CmdResult<()> {
    if !RANKS.contains(&rank) {
        return Err("Unknown rank".into());
    }
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let target = parse_user_id(&user_id)?;
    room.update_power_levels(vec![(target, Int::from(rank))])
        .await
        .map_err(err)?;
    Ok(())
}

fn clean_reason(reason: Option<String>) -> Option<String> {
    reason
        .map(|r| r.trim().to_owned())
        .filter(|r| !r.is_empty())
}

/// Remove someone from the room; they can join again.
#[tauri::command]
pub async fn kick_user(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    reason: Option<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let target = parse_user_id(&user_id)?;
    room.kick_user(target, clean_reason(reason).as_deref())
        .await
        .map_err(err)
}

/// Remove someone from the room and keep them out.
#[tauri::command]
pub async fn ban_user(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    reason: Option<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let target = parse_user_id(&user_id)?;
    room.ban_user(target, clean_reason(reason).as_deref())
        .await
        .map_err(err)
}

/// Hide (or show again) everything a user sends us, in every room.
#[tauri::command]
pub async fn set_user_ignored(
    auth: State<'_, AppState>,
    user_id: String,
    ignored: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let target = parse_user_id(&user_id)?;
    let account = client.account();
    if ignored {
        account.ignore_user(target).await.map_err(err)
    } else {
        account.unignore_user(target).await.map_err(err)
    }
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

/// Open the existing DM with this user, or create an encrypted one.
/// Returns the room ID.
#[tauri::command]
pub async fn start_dm(auth: State<'_, AppState>, user_id: String) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    let user_id = parse_user_id(&user_id)?;
    if client.user_id() == Some(user_id) {
        return Err("That's you! Pick someone else.".into());
    }
    let existing = client
        .get_dm_rooms(user_id)
        .find(|room| matches!(room.state(), RoomState::Joined | RoomState::Invited));
    if let Some(room) = existing {
        return Ok(room.room_id().to_string());
    }
    let room = client
        .create_dm(user_id)
        .await
        .map_err(|e| format!("Could not start the chat: {e}"))?;
    Ok(room.room_id().to_string())
}

/// Create a room. Public rooms are listed in the directory and joinable by
/// anyone; private ones are invite-only. Returns the room ID.
#[tauri::command]
pub async fn create_room(
    auth: State<'_, AppState>,
    name: String,
    topic: Option<String>,
    public: bool,
    encrypted: bool,
) -> CmdResult<String> {
    let client = current_client(&auth).await?;

    let mut request = create_room::v3::Request::new();
    let name = name.trim();
    if !name.is_empty() {
        request.name = Some(name.to_owned());
    }
    request.topic = topic.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
    if public {
        request.preset = Some(create_room::v3::RoomPreset::PublicChat);
        request.visibility = Visibility::Public;
    } else {
        request.preset = Some(create_room::v3::RoomPreset::PrivateChat);
    }
    if encrypted {
        let event = InitialStateEvent::with_empty_state_key(
            RoomEncryptionEventContent::with_recommended_defaults(),
        );
        request.initial_state = vec![Raw::new(&event).map_err(err)?.cast()];
    }

    let room = client
        .create_room(request)
        .await
        .map_err(|e| format!("Could not create the room: {e}"))?;
    Ok(room.room_id().to_string())
}

#[cfg(test)]
mod tests {
    use super::parse_join_target;

    #[test]
    fn parses_aliases_and_links() {
        let (t, via) = parse_join_target(" #rust:matrix.org ").unwrap();
        assert_eq!(t, "#rust:matrix.org");
        assert!(via.is_empty());

        let (t, via) = parse_join_target(
            "https://matrix.to/#/!abc:example.org?via=example.org&via=matrix.org",
        )
        .unwrap();
        assert_eq!(t, "!abc:example.org");
        assert_eq!(via.len(), 2);

        let (t, _) = parse_join_target("https://matrix.to/#/%23room%3Aserver.org").unwrap();
        assert_eq!(t, "#room:server.org");
    }
}
