//! Joining, leaving and creating rooms; invites and direct messages.

use std::time::Duration;

use matrix_sdk::{
    Client, Room, RoomMemberships, RoomState,
    room::Invite,
    ruma::{
        OwnedEventId, OwnedServerName, RoomId, RoomOrAliasId, UInt, UserId,
        api::{
            client::{directory::get_public_rooms_filtered, state::get_state_event_for_key},
            error::{ErrorKind, RetryAfter},
        },
        directory::Filter,
        events::{
            StateEventType,
            ignored_user_list::IgnoredUserListEventContent,
            room::{
                member::MembershipState,
                power_levels::{RoomPowerLevels, UserPowerLevel},
            },
        },
        room::JoinRuleKind,
    },
};
use matrix_sdk_ui::timeline::{MsgLikeKind, Timeline};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::State;

use crate::{
    auth::AppState,
    room_permissions::change_levels,
    rooms::{ChatState, timeline_for},
};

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

/// How long to wait for an invitation that is still being saved.
const INVITE_WAIT: Duration = Duration::from_secs(5);

/// The invitation to this room. The SDK lists a room as soon as it reads the
/// sync, before it saves our own member event, so an invitation opened right
/// away may lack it: wait for it, at most `wait`.
async fn invite_of(room: &Room, wait: Duration) -> matrix_sdk::Result<Invite> {
    // The room info is set once the sync is saved. Subscribe before looking, so
    // that a save in between is not missed.
    let mut updates = room.subscribe_info();
    let saved = async {
        while room.state() == RoomState::Invited
            && matches!(room.get_member_no_sync(room.own_user_id()).await, Ok(None))
            && updates.next().await.is_some()
        {}
    };
    // Too late or not, the SDK's answer is the one to give.
    let _ = tokio::time::timeout(wait, saved).await;
    room.invite_details().await
}

/// Who invited us to this room.
#[tauri::command]
pub async fn invite_details(auth: State<'_, AppState>, room_id: String) -> CmdResult<InviteInfo> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let invite = invite_of(&room, INVITE_WAIT).await.map_err(err)?;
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

/// The most messages "Remove recent messages" takes in one go.
const MOST_MESSAGES: usize = 100;

/// How often a message is tried again after the server asked us to slow down.
const RATE_LIMIT_RETRIES: usize = 5;

/// Longest we wait for one such answer.
const LONGEST_WAIT: Duration = Duration::from_secs(60);

#[derive(Serialize, Debug, PartialEq)]
pub struct UserPermissions {
    /// Their power level; null for a room creator, who is above every number.
    rank: Option<i64>,
    can_kick: bool,
    can_ban: bool,
    /// They are banned and we may lift it: needs the ban and the kick level.
    can_unban: bool,
    /// We may remove other people's messages in this room.
    can_remove_messages: bool,
    /// Levels we may give them: empty when we can't change their rank.
    assignable_ranks: Vec<i32>,
    /// Their messages are hidden from us (account-wide ignore list).
    ignored: bool,
    /// Where they stand in the room, as we know it: joined, invited, banned,
    /// left or knocked. Null when we know nothing about them.
    membership: Option<&'static str>,
}

fn level_number(level: UserPowerLevel) -> Option<i64> {
    match level {
        UserPowerLevel::Int(n) => Some(i64::from(n)),
        _ => None,
    }
}

/// Whether we may change this person's rank: never our own, and never one of
/// our own rank or above. A creator outranks everyone.
fn can_set_rank(levels: &RoomPowerLevels, me: &UserId, target: &UserId) -> bool {
    target != me
        && levels.for_user(me) > levels.for_user(target)
        && levels.user_can_send_state(me, StateEventType::RoomPowerLevels)
}

/// The ranks we may give them: none above our own.
fn assignable_ranks(levels: &RoomPowerLevels, me: &UserId, target: &UserId) -> Vec<i32> {
    if !can_set_rank(levels, me, target) {
        return Vec::new();
    }
    let mine = level_number(levels.for_user(me));
    RANKS
        .into_iter()
        .filter(|r| mine.is_none_or(|m| i64::from(*r) <= m))
        .collect()
}

fn membership_name(state: &MembershipState) -> &'static str {
    match state {
        MembershipState::Join => "joined",
        MembershipState::Invite => "invited",
        MembershipState::Ban => "banned",
        MembershipState::Knock => "knocked",
        _ => "left",
    }
}

fn permissions_in(
    levels: &RoomPowerLevels,
    me: &UserId,
    target: &UserId,
    ignored: bool,
    membership: Option<&'static str>,
) -> UserPermissions {
    let other = target != me;
    UserPermissions {
        rank: level_number(levels.for_user(target)),
        can_kick: other && levels.user_can_kick_user(me, target),
        can_ban: other && levels.user_can_ban_user(me, target),
        can_unban: other && levels.user_can_unban_user(me, target),
        can_remove_messages: other && levels.user_can_redact_event_of_other(me),
        assignable_ranks: assignable_ranks(levels, me, target),
        ignored,
        membership,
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
    let ignored = client
        .account()
        .account_data::<IgnoredUserListEventContent>()
        .await
        .ok()
        .flatten()
        .and_then(|raw| raw.deserialize().ok())
        .is_some_and(|list| list.ignored_users.contains_key(target));
    let membership = room
        .get_member_no_sync(target)
        .await
        .ok()
        .flatten()
        .map(|m| membership_name(m.membership()));
    Ok(permissions_in(&levels, me, target, ignored, membership))
}

/// Give someone a power level in the room. The change is made on the
/// permissions the server has now, and checked against them: nobody gets a
/// rank above ours, and nobody of our rank or above is changed.
async fn give_user_rank(room: &Room, target: &UserId, rank: i32) -> CmdResult<()> {
    if !RANKS.contains(&rank) {
        return Err("Unknown rank".into());
    }
    change_levels(room, |content, levels| {
        if !assignable_ranks(levels, room.own_user_id(), target).contains(&rank) {
            return Err("You can't give this person that rank".into());
        }
        if i64::from(rank) == i64::from(levels.users_default) {
            if let Some(users) = content.get_mut("users").and_then(Value::as_object_mut) {
                users.remove(target.as_str());
            }
        } else {
            content["users"][target.as_str()] = json!(rank);
        }
        Ok(())
    })
    .await
    .map(drop)
}

#[tauri::command]
pub async fn set_user_rank(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    rank: i32,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    give_user_rank(&room, parse_user_id(&user_id)?, rank).await
}

fn clean_reason(reason: Option<String>) -> Option<String> {
    reason
        .map(|r| r.trim().to_owned())
        .filter(|r| !r.is_empty())
}

/// What the server says this person's membership is right now (`join`,
/// `invite`, `ban`, `leave`...), or `None` when they never had one. Our own
/// copy can be behind, and these actions must not hit someone else.
pub(crate) async fn server_membership(room: &Room, user: &UserId) -> CmdResult<Option<String>> {
    let request = get_state_event_for_key::v3::Request::new(
        room.room_id().to_owned(),
        StateEventType::RoomMember,
        user.to_string(),
    );
    match room.client().send(request).await {
        Ok(response) => {
            let content: Value =
                serde_json::from_str(response.event_or_content.get()).map_err(err)?;
            Ok(content
                .get("membership")
                .and_then(Value::as_str)
                .map(str::to_owned))
        }
        Err(e) if e.client_api_error_kind() == Some(&ErrorKind::NotFound) => Ok(None),
        Err(e) => Err(err(e)),
    }
}

async fn levels_for_action(room: &Room, target: &UserId) -> CmdResult<RoomPowerLevels> {
    if target == room.own_user_id() {
        return Err("That's you".into());
    }
    room.power_levels().await.map_err(err)
}

/// Remove someone from the room; they can join again.
async fn kick_in(room: &Room, target: &UserId, reason: Option<String>) -> CmdResult<()> {
    let levels = levels_for_action(room, target).await?;
    if !levels.user_can_kick_user(room.own_user_id(), target) {
        return Err("You aren't allowed to remove this person from the room".into());
    }
    room.kick_user(target, clean_reason(reason).as_deref())
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn kick_user(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    reason: Option<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    kick_in(&room, parse_user_id(&user_id)?, reason).await
}

/// Take back an invitation. Only for a person who is invited right now: the
/// server is asked, so this can never remove someone who has joined since.
async fn cancel_invitation_in(room: &Room, target: &UserId, reason: Option<&str>) -> CmdResult<()> {
    let levels = levels_for_action(room, target).await?;
    if !levels.user_can_kick_user(room.own_user_id(), target) {
        return Err("You aren't allowed to cancel this invitation".into());
    }
    match server_membership(room, target).await?.as_deref() {
        Some("invite") => room.kick_user(target, reason).await.map_err(err),
        _ => Err("This person isn't invited any more".into()),
    }
}

#[tauri::command]
pub async fn cancel_invitation(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    cancel_invitation_in(&room, parse_user_id(&user_id)?, None).await
}

/// Remove someone from the room and keep them out.
async fn ban_in(room: &Room, target: &UserId, reason: Option<String>) -> CmdResult<()> {
    let levels = levels_for_action(room, target).await?;
    if !levels.user_can_ban_user(room.own_user_id(), target) {
        return Err("You aren't allowed to ban this person".into());
    }
    room.ban_user(target, clean_reason(reason).as_deref())
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn ban_user(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    reason: Option<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    ban_in(&room, parse_user_id(&user_id)?, reason).await
}

/// Let a banned person join again. Sent to someone who isn't banned, the
/// server's unban would remove them from the room, so it is checked first.
async fn unban_in(room: &Room, target: &UserId) -> CmdResult<()> {
    let levels = levels_for_action(room, target).await?;
    if !levels.user_can_unban_user(room.own_user_id(), target) {
        return Err("You aren't allowed to unban this person".into());
    }
    match server_membership(room, target).await?.as_deref() {
        Some("ban") => room.unban_user(target, None).await.map_err(err),
        _ => Err("This person isn't banned".into()),
    }
}

#[tauri::command]
pub async fn unban_user(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    unban_in(&room, parse_user_id(&user_id)?).await
}

#[derive(Serialize, Debug, PartialEq)]
pub struct BannedPerson {
    user_id: String,
    display_name: Option<String>,
    /// JSON-encoded `MediaSource`, for `media://`.
    avatar: Option<String>,
    reason: Option<String>,
    /// Who banned them.
    banned_by: Option<String>,
    /// The name that person has in the room, when we know it.
    banned_by_name: Option<String>,
}

async fn banned_in(room: &Room) -> CmdResult<Vec<BannedPerson>> {
    let members = room.members(RoomMemberships::BAN).await.map_err(err)?;
    let mut people = Vec::new();
    for m in &members {
        let banner = m.event().sender();
        let banned_by_name = match room.get_member_no_sync(banner).await {
            Ok(Some(banner)) => banner.display_name().map(str::to_owned),
            _ => None,
        };
        people.push(BannedPerson {
            user_id: m.user_id().to_string(),
            display_name: m.display_name().map(str::to_owned),
            avatar: m.avatar_url().and_then(crate::media::plain_source),
            reason: m
                .event()
                .reason()
                .map(str::trim)
                .filter(|r| !r.is_empty())
                .map(str::to_owned),
            banned_by: Some(banner.to_string()),
            banned_by_name,
        });
    }
    Ok(people)
}

/// The people banned from a room, with why and by whom.
#[tauri::command]
pub async fn list_banned(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<Vec<BannedPerson>> {
    let client = current_client(&auth).await?;
    banned_in(&get_room(&client, &room_id)?).await
}

#[derive(Serialize, Debug, PartialEq)]
pub struct RemovedMessages {
    removed: usize,
    failed: usize,
}

/// The newest messages this person sent that the timeline holds and that are
/// not removed yet, newest first. Messages of anybody else are never in it.
fn recent_messages(
    timeline_items: &[std::sync::Arc<matrix_sdk_ui::timeline::TimelineItem>],
    user: &UserId,
    limit: usize,
) -> Vec<OwnedEventId> {
    timeline_items
        .iter()
        .rev()
        .filter_map(|item| item.as_event())
        .filter(|event| event.sender() == user)
        .filter(|event| {
            event.content().as_msglike().is_some_and(|m| {
                matches!(
                    m.kind,
                    MsgLikeKind::Message(_)
                        | MsgLikeKind::Sticker(_)
                        | MsgLikeKind::Poll(_)
                        | MsgLikeKind::UnableToDecrypt(_)
                )
            })
        })
        .filter_map(|event| event.event_id().map(ToOwned::to_owned))
        .take(limit)
        .collect()
}

/// How long to wait when the server says "too many requests".
fn wait_for(kind: Option<&ErrorKind>) -> Option<Duration> {
    let ErrorKind::LimitExceeded(limit) = kind? else {
        return None;
    };
    let wait = match &limit.retry_after {
        Some(RetryAfter::Delay(delay)) => *delay,
        Some(RetryAfter::DateTime(at)) => at
            .duration_since(std::time::SystemTime::now())
            .unwrap_or_default(),
        None => Duration::from_secs(2),
    };
    Some(wait.min(LONGEST_WAIT))
}

/// Remove one message, waiting when the server asks us to slow down.
async fn redact_waiting(room: &Room, event_id: &OwnedEventId) -> Result<(), matrix_sdk::HttpError> {
    let mut tries = 0;
    loop {
        match room.redact(event_id, None, None).await {
            Ok(_) => return Ok(()),
            Err(e) => match wait_for(e.client_api_error_kind()) {
                Some(wait) if tries < RATE_LIMIT_RETRIES => {
                    tries += 1;
                    tokio::time::sleep(wait).await;
                }
                _ => return Err(e),
            },
        }
    }
}

/// Remove what `recent_messages` finds, one by one: one that fails doesn't
/// stop the others.
async fn remove_recent_in(
    room: &Room,
    timeline: &Timeline,
    user: &UserId,
    limit: usize,
) -> CmdResult<RemovedMessages> {
    let levels = levels_for_action(room, user).await?;
    if !levels.user_can_redact_event_of_other(room.own_user_id()) {
        return Err("You aren't allowed to remove other people's messages here".into());
    }
    // The whole list is chosen before the first one goes.
    let items = timeline.items().await;
    let items: Vec<_> = items.iter().cloned().collect();
    let chosen = recent_messages(&items, user, limit.min(MOST_MESSAGES));
    let mut done = RemovedMessages {
        removed: 0,
        failed: 0,
    };
    for event_id in &chosen {
        match redact_waiting(room, event_id).await {
            Ok(()) => done.removed += 1,
            Err(e) => {
                tracing::debug!("removing {event_id}: {e}");
                done.failed += 1;
            }
        }
    }
    Ok(done)
}

/// Remove the latest messages of one person among those loaded in the open
/// room, newest first, at most `limit` (never more than 100).
#[tauri::command]
pub async fn remove_recent_messages(
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
    room_id: String,
    user_id: String,
    limit: usize,
) -> CmdResult<RemovedMessages> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let user = parse_user_id(&user_id)?;
    let timeline = timeline_for(&chat, &room_id).await?;
    remove_recent_in(&room, &timeline, user, limit).await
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
    crate::account::change_ignored(&client, target, ignored)
        .await
        .map(drop)
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

/// The chat we have with this person: one we are in, else one they invited us
/// to. The SDK looks at joined rooms only, so an invitation to a chat we have
/// not accepted would be missed and a second room made.
async fn existing_dm(client: &Client, user_id: &UserId) -> Option<Room> {
    if let Some(room) = client.get_dm_rooms(user_id).next() {
        return Some(room);
    }
    for room in client.invited_rooms() {
        let is_direct = room.is_direct().await.unwrap_or(false);
        if is_direct
            && room
                .invite_details()
                .await
                .is_ok_and(|invite| invite.inviter_id == user_id)
        {
            return Some(room);
        }
    }
    None
}

/// Open the existing DM with this user, or create an encrypted one.
/// Returns the room ID.
async fn start_dm_in(client: &Client, user_id: &UserId) -> CmdResult<String> {
    if client.user_id() == Some(user_id) {
        return Err("That's you! Pick someone else.".into());
    }
    if let Some(room) = existing_dm(client, user_id).await {
        return Ok(room.room_id().to_string());
    }
    let room = client
        .create_dm(user_id)
        .await
        .map_err(|e| format!("Could not start the chat: {e}"))?;
    Ok(room.room_id().to_string())
}

#[tauri::command]
pub async fn start_dm(auth: State<'_, AppState>, user_id: String) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    start_dm_in(&client, parse_user_id(&user_id)?).await
}

/// Create a room, in a space if `placement` names one. The room is created
/// before it is added to its space: when only the adding fails, the answer
/// still holds the room, with a warning.
#[tauri::command]
pub async fn create_room(
    auth: State<'_, AppState>,
    name: String,
    topic: Option<String>,
    public: bool,
    encrypted: bool,
    placement: Option<crate::spaces::Placement>,
    video: Option<bool>,
) -> CmdResult<crate::spaces::CreatedRoom> {
    let client = current_client(&auth).await?;
    crate::spaces::create_in(
        &client,
        crate::spaces::NewRoom {
            name,
            topic,
            public,
            encrypted,
            placement: placement.unwrap_or_default(),
            video: video.unwrap_or(false),
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use matrix_sdk::{
        ruma::{
            RoomVersionId, event_id,
            events::AnyStrippedStateEvent,
            events::{
                room::message::RedactedRoomMessageEventContent,
                room::{
                    message::RoomMessageEventContent, power_levels::RoomPowerLevelsEventContent,
                },
            },
            int, room_id,
            room_version_rules::AuthorizationRules,
            serde::Raw,
            user_id,
        },
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{InvitedRoomBuilder, JoinedRoomBuilder, event_factory::EventFactory};
    use matrix_sdk_ui::timeline::RoomExt;
    use wiremock::{
        Mock, Request, Respond, ResponseTemplate,
        matchers::{method, path_regex},
    };

    use super::*;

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

    const ME: &str = "@me:hs.org";

    fn levels_with(build: impl FnOnce(&mut RoomPowerLevelsEventContent)) -> RoomPowerLevels {
        let mut content = RoomPowerLevelsEventContent::new(&AuthorizationRules::V1);
        build(&mut content);
        RoomPowerLevels::new(
            matrix_sdk::ruma::events::room::power_levels::RoomPowerLevelsSource::from(content),
            &AuthorizationRules::V1,
            Vec::new(),
        )
    }

    /// Each flag follows its own level, and unbanning needs the ban level and
    /// the kick level both.
    #[test]
    fn each_permission_follows_its_own_level() {
        let me = UserId::parse(ME).unwrap();
        let (admin, ann) = (user_id!("@admin:hs.org"), user_id!("@ann:hs.org"));
        let levels = |mine: i64| {
            levels_with(|c| {
                c.ban = int!(50);
                c.kick = int!(100);
                c.redact = int!(50);
                c.state_default = int!(50);
                c.users
                    .insert(me.clone(), matrix_sdk::ruma::Int::try_from(mine).unwrap());
                c.users.insert(admin.to_owned(), int!(100));
            })
        };

        // A moderator: may ban and remove messages, but not kick (so no unban).
        let p = permissions_in(&levels(50), &me, ann, false, Some("joined"));
        assert!(p.can_ban && p.can_remove_messages);
        assert!(!p.can_kick && !p.can_unban);
        assert_eq!(p.assignable_ranks, [-1, 0, 50]);
        assert_eq!(p.membership, Some("joined"));
        // Nothing against someone above, or against ourselves.
        for target in [admin, &me] {
            let p = permissions_in(&levels(50), &me, target, false, None);
            assert!(!p.can_ban && !p.can_kick && !p.can_unban);
            assert!(p.assignable_ranks.is_empty());
        }
        assert!(!permissions_in(&levels(50), &me, &me, false, None).can_remove_messages);

        // Someone who may not remove other people's messages.
        let p = permissions_in(&levels(0), &me, ann, false, None);
        assert!(!p.can_remove_messages && !p.can_ban);

        // An admin may do all, but gives no rank above or equal to ... theirs.
        let p = permissions_in(&levels(100), &me, ann, true, Some("banned"));
        assert!(p.can_ban && p.can_kick && p.can_unban && p.can_remove_messages && p.ignored);
        assert_eq!(p.assignable_ranks, [-1, 0, 50, 100]);
        assert!(
            permissions_in(&levels(100), &me, admin, false, None)
                .assignable_ranks
                .is_empty()
        );
    }

    async fn synced(server: &MatrixMockServer, client: &Client, room: JoinedRoomBuilder) -> Room {
        server.sync_room(client, room).await
    }

    fn admin_levels(me: &UserId) -> RoomPowerLevelsEventContent {
        let mut content = RoomPowerLevelsEventContent::new(&AuthorizationRules::V1);
        content.users.insert(me.to_owned(), int!(100));
        content
    }

    /// Answers a state event with what the server has, and keeps what is put
    /// there: the server's copy moves, ours waits for the next sync.
    struct Server {
        state: Arc<Mutex<Value>>,
    }

    impl Respond for Server {
        fn respond(&self, request: &Request) -> ResponseTemplate {
            let mut state = self.state.lock().unwrap();
            if request.method.as_str() == "PUT" {
                *state = serde_json::from_slice(&request.body).unwrap();
                ResponseTemplate::new(200).set_body_json(json!({ "event_id": "$set" }))
            } else {
                ResponseTemplate::new(200).set_body_json(state.clone())
            }
        }
    }

    async fn serve_levels(server: &MatrixMockServer, levels: Value) -> Arc<Mutex<Value>> {
        let state = Arc::new(Mutex::new(levels));
        for verb in ["GET", "PUT"] {
            Mock::given(method(verb))
                .and(path_regex(r"/state/m\.room\.power_levels"))
                .respond_with(Server {
                    state: state.clone(),
                })
                .mount(server.server())
                .await;
        }
        state
    }

    /// Two changes in a row, with no sync between: the second one starts from
    /// what the first one left. (The SDK's own helper starts from its copy,
    /// which is out of date, and the first change is lost.)
    #[tokio::test]
    async fn two_rank_changes_in_a_row_keep_both() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let (ann, bob) = (user_id!("@ann:hs.org"), user_id!("@bob:hs.org"));
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let room = synced(
            &server,
            &client,
            JoinedRoomBuilder::new(id)
                .add_state_event(f.create(&me, RoomVersionId::V10))
                .add_state_event(f.event(admin_levels(&me)).state_key("")),
        )
        .await;
        let state = serve_levels(&server, json!({ "users": { me.as_str(): 100 } })).await;

        give_user_rank(&room, ann, 50).await.unwrap();
        give_user_rank(&room, bob, -1).await.unwrap();
        let users = state.lock().unwrap()["users"].clone();
        assert_eq!(
            users,
            json!({ me.as_str(): 100, ann.as_str(): 50, bob.as_str(): -1 })
        );

        // Back to the everyone's rank: no entry is left.
        give_user_rank(&room, ann, 0).await.unwrap();
        assert!(state.lock().unwrap()["users"].get(ann.as_str()).is_none());
    }

    /// Nobody gets a rank above ours, nobody of our rank or above is changed,
    /// and we never change ourselves: judged on what the server has.
    #[tokio::test]
    async fn ranks_go_only_to_those_below_and_never_above_ours() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let (boss, peer, ann) = (
            user_id!("@boss:hs.org"),
            user_id!("@peer:hs.org"),
            user_id!("@ann:hs.org"),
        );
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        // Our copy says we are an admin; the server knows we are a moderator now.
        let room = synced(
            &server,
            &client,
            JoinedRoomBuilder::new(id)
                .add_state_event(f.create(&me, RoomVersionId::V10))
                .add_state_event(f.event(admin_levels(&me)).state_key("")),
        )
        .await;
        let state = serve_levels(
            &server,
            json!({
                "state_default": 50,
                "users": { me.as_str(): 50, boss.as_str(): 100, peer.as_str(): 50 },
            }),
        )
        .await;
        let before = state.lock().unwrap().clone();

        assert!(give_user_rank(&room, ann, 100).await.is_err(), "above ours");
        assert!(give_user_rank(&room, boss, 0).await.is_err(), "above us");
        assert!(
            give_user_rank(&room, peer, 0).await.is_err(),
            "same as ours"
        );
        assert!(give_user_rank(&room, &me, 0).await.is_err(), "ourselves");
        assert!(give_user_rank(&room, ann, 7).await.is_err(), "unknown rank");
        assert_eq!(*state.lock().unwrap(), before);

        give_user_rank(&room, ann, 50).await.unwrap();
        assert_eq!(state.lock().unwrap()["users"][ann.as_str()], 50);
    }

    /// A room where we may do everything, and where the server says what
    /// `their_membership` is while our own copy says they are invited.
    async fn room_with_invited(
        server: &MatrixMockServer,
        client: &Client,
        their_membership: &str,
    ) -> Room {
        let me = client.user_id().unwrap().to_owned();
        let sam = user_id!("@sam:hs.org");
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let room = synced(
            server,
            client,
            JoinedRoomBuilder::new(id)
                .add_state_event(f.create(&me, RoomVersionId::V10))
                .add_state_event(f.event(admin_levels(&me)).state_key(""))
                .add_state_event(f.member(sam).invited(sam)),
        )
        .await;
        server
            .mock_get_room_state_event(&StateEventType::RoomMember, sam.as_str())
            .ok_json(json!({ "membership": their_membership }))
            .mount()
            .await;
        room
    }

    /// An invitation is cancelled only while the server says the person is
    /// invited, whatever our own copy says: never a member who joined meanwhile.
    #[tokio::test]
    async fn cancelling_an_invitation_never_removes_a_member() {
        let sam = user_id!("@sam:hs.org");

        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_invited(&server, &client, "join").await;
        server.mock_kick_user().ok().never().mount().await;
        let refused = cancel_invitation_in(&room, sam, None).await.unwrap_err();
        assert_eq!(refused, "This person isn't invited any more");

        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_invited(&server, &client, "invite").await;
        server.mock_kick_user().ok().mock_once().mount().await;
        cancel_invitation_in(&room, sam, None).await.unwrap();

        // A person the server doesn't know at all.
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_invited(&server, &client, "invite").await;
        server.mock_kick_user().ok().never().mount().await;
        assert!(
            cancel_invitation_in(&room, user_id!("@nobody:hs.org"), None)
                .await
                .is_err()
        );
        // Ourselves, neither.
        assert!(
            cancel_invitation_in(&room, room.own_user_id(), None)
                .await
                .is_err()
        );
    }

    /// The server's unban would remove a member from the room: it is only sent
    /// for somebody the server says is banned.
    #[tokio::test]
    async fn unbanning_is_for_banned_people_only() {
        let sam = user_id!("@sam:hs.org");
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_invited(&server, &client, "join").await;
        server.mock_unban_user().ok().never().mount().await;
        assert_eq!(
            unban_in(&room, sam).await.unwrap_err(),
            "This person isn't banned"
        );

        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_invited(&server, &client, "ban").await;
        server.mock_unban_user().ok().mock_once().mount().await;
        unban_in(&room, sam).await.unwrap();
    }

    #[tokio::test]
    async fn the_banned_come_with_their_reason_and_who_banned_them() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let (maya, sam) = (user_id!("@maya:hs.org"), user_id!("@sam:hs.org"));
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let modo = EventFactory::new().room(id).sender(maya);
        server
            .mock_get_members()
            .ok(vec![
                f.member(&me).display_name("Me").into_raw(),
                f.member(sam)
                    .banned(sam)
                    .reason("spam")
                    .display_name("Sam")
                    .into_raw(),
                modo.member(maya).into_raw(),
                f.member(user_id!("@lou:hs.org"))
                    .banned(user_id!("@lou:hs.org"))
                    .into_raw(),
            ])
            .mount()
            .await;
        let room = synced(
            &server,
            &client,
            JoinedRoomBuilder::new(id).add_state_event(f.create(&me, RoomVersionId::V10)),
        )
        .await;
        let mut banned = banned_in(&room).await.unwrap();
        banned.sort_by(|a, b| a.user_id.cmp(&b.user_id));
        let seen: Vec<_> = banned
            .iter()
            .map(|b| {
                (
                    b.user_id.as_str(),
                    b.display_name.as_deref(),
                    b.reason.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            seen,
            [
                ("@lou:hs.org", None, None),
                ("@sam:hs.org", Some("Sam"), Some("spam"))
            ]
        );
        assert_eq!(banned[1].banned_by.as_deref(), Some(me.as_str()));
        assert_eq!(banned[1].banned_by_name.as_deref(), Some("Me"));
    }

    /// Maya's messages, a stranger's, ours, and one of Maya's already removed.
    async fn busy_room(server: &MatrixMockServer, client: &Client) -> (Room, Arc<Timeline>) {
        let me = client.user_id().unwrap().to_owned();
        let (maya, sam) = (user_id!("@maya:hs.org"), user_id!("@sam:hs.org"));
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id);
        let own = EventFactory::new().room(id).sender(&me);
        server.mock_room_state_encryption().plain().mount().await;
        let room = synced(
            server,
            client,
            JoinedRoomBuilder::new(id)
                .add_state_event(own.create(&me, RoomVersionId::V10))
                .add_state_event(own.event(admin_levels(&me)).state_key(""))
                .add_timeline_event(f.text_msg("m1").sender(maya).event_id(event_id!("$m1")))
                .add_timeline_event(f.text_msg("s1").sender(sam).event_id(event_id!("$s1")))
                .add_timeline_event(f.text_msg("m2").sender(maya).event_id(event_id!("$m2")))
                .add_timeline_event(
                    f.redacted(maya, RedactedRoomMessageEventContent::new())
                        .sender(maya)
                        .event_id(event_id!("$gone")),
                )
                .add_timeline_event(f.text_msg("me").sender(&me).event_id(event_id!("$me")))
                .add_timeline_event(f.text_msg("m3").sender(maya).event_id(event_id!("$m3"))),
        )
        .await;
        let timeline = Arc::new(room.timeline().await.unwrap());
        for _ in 0..100 {
            if timeline.items().await.len() >= 6 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        (room, timeline)
    }

    async fn redacted_ids(server: &MatrixMockServer) -> Vec<String> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .iter()
            .filter_map(|r| r.url.path().split_once("/redact/").map(|(_, rest)| rest))
            .filter_map(|rest| rest.split('/').next().map(str::to_owned))
            .map(|id| id.replace("%24", "$"))
            .collect()
    }

    #[tokio::test]
    async fn only_their_newest_messages_go_one_failure_does_not_stop_the_rest() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (room, timeline) = busy_room(&server, &client).await;
        let maya = user_id!("@maya:hs.org");

        let items: Vec<_> = timeline.items().await.iter().cloned().collect();
        let chosen = recent_messages(&items, maya, 100);
        assert_eq!(
            chosen,
            [event_id!("$m3"), event_id!("$m2"), event_id!("$m1")]
        );
        assert_eq!(
            recent_messages(&items, maya, 2),
            [event_id!("$m3"), event_id!("$m2")]
        );

        // The newest is refused; the other two still go.
        server
            .mock_room_redact()
            .match_event_id(event_id!("$m3"))
            .respond_with_code_and_json(403, json!({ "errcode": "M_FORBIDDEN", "error": "no" }))
            .mount()
            .await;
        server.mock_room_redact().ok(event_id!("$r")).mount().await;

        let done = remove_recent_in(&room, &timeline, maya, 100).await.unwrap();
        assert_eq!(
            done,
            RemovedMessages {
                removed: 2,
                failed: 1
            }
        );
        assert_eq!(redacted_ids(&server).await, ["$m3", "$m2", "$m1"]);
    }

    #[tokio::test]
    async fn the_limit_counts_only_messages_still_there() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (room, timeline) = busy_room(&server, &client).await;
        server.mock_room_redact().ok(event_id!("$r")).mount().await;
        let done = remove_recent_in(&room, &timeline, user_id!("@maya:hs.org"), 2)
            .await
            .unwrap();
        assert_eq!(
            done,
            RemovedMessages {
                removed: 2,
                failed: 0
            }
        );
        // Not the already removed one, nobody else's, nothing of ours.
        assert_eq!(redacted_ids(&server).await, ["$m3", "$m2"]);
    }

    #[tokio::test]
    async fn removing_messages_waits_when_the_server_says_slow_down() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (room, timeline) = busy_room(&server, &client).await;
        server
            .mock_room_redact()
            .respond_with_code_and_json(
                429,
                json!({ "errcode": "M_LIMIT_EXCEEDED", "error": "slow", "retry_after_ms": 150 }),
            )
            .up_to_n_times(1)
            .with_priority(1)
            .mount()
            .await;
        server.mock_room_redact().ok(event_id!("$r")).mount().await;
        let started = std::time::Instant::now();
        let done = remove_recent_in(&room, &timeline, user_id!("@maya:hs.org"), 1)
            .await
            .unwrap();
        assert_eq!(
            done,
            RemovedMessages {
                removed: 1,
                failed: 0
            }
        );
        assert!(started.elapsed() >= Duration::from_millis(150));
        // Tried again, not given up.
        assert_eq!(redacted_ids(&server).await, ["$m3", "$m3"]);
    }

    #[tokio::test]
    async fn someone_who_may_not_remove_messages_removes_none() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        server.mock_room_state_encryption().plain().mount().await;
        let mut levels = admin_levels(&me);
        levels.users.insert(me.clone(), int!(0));
        levels.redact = int!(50);
        let room = synced(
            &server,
            &client,
            JoinedRoomBuilder::new(id)
                .add_state_event(f.create(&me, RoomVersionId::V10))
                .add_state_event(f.event(levels).state_key(""))
                .add_timeline_event(
                    f.text_msg("hi")
                        .sender(user_id!("@maya:hs.org"))
                        .event_id(event_id!("$m")),
                ),
        )
        .await;
        let timeline = room.timeline().await.unwrap();
        server
            .mock_room_redact()
            .ok(event_id!("$r"))
            .never()
            .mount()
            .await;
        assert!(
            remove_recent_in(&room, &timeline, user_id!("@maya:hs.org"), 10)
                .await
                .is_err()
        );
        assert!(
            remove_recent_in(&room, &timeline, room.own_user_id(), 10)
                .await
                .is_err()
        );
        let _ = RoomMessageEventContent::text_plain("unused");
    }

    /// Bodies of the requests sent to the endpoint whose path ends with `tail`.
    async fn sent_to(server: &MatrixMockServer, tail: &str) -> Vec<Value> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .iter()
            .filter(|r| r.url.path().ends_with(tail))
            .map(|r| serde_json::from_slice(&r.body).unwrap_or(Value::Null))
            .collect()
    }

    /// A room where we are rank 50, `kick` and `ban` are what they ask, and
    /// `boss`, `peer` and `low` have rank 100, 50 and 0.
    async fn room_ranked(server: &MatrixMockServer, client: &Client, kick: i64, ban: i64) -> Room {
        let me = client.user_id().unwrap().to_owned();
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let levels: RoomPowerLevelsEventContent = serde_json::from_value(json!({
            "kick": kick,
            "ban": ban,
            "users": {
                me.as_str(): 50, "@boss:hs.org": 100, "@peer:hs.org": 50, "@low:hs.org": 0,
            },
        }))
        .unwrap();
        synced(
            server,
            client,
            JoinedRoomBuilder::new(id)
                .add_state_event(f.create(&me, RoomVersionId::V10))
                .add_state_event(f.event(levels).state_key("")),
        )
        .await
    }

    /// Nobody equal to us or above us is removed or banned, nor are we: the
    /// request is not even sent.
    #[tokio::test]
    async fn nobody_above_us_is_removed_or_banned() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_ranked(&server, &client, 50, 50).await;
        server.mock_kick_user().ok().never().mount().await;
        server.mock_ban_user().ok().never().mount().await;
        for who in [user_id!("@boss:hs.org"), user_id!("@peer:hs.org")] {
            assert_eq!(
                kick_in(&room, who, None).await.unwrap_err(),
                "You aren't allowed to remove this person from the room"
            );
            assert_eq!(
                ban_in(&room, who, None).await.unwrap_err(),
                "You aren't allowed to ban this person"
            );
        }
        assert_eq!(
            kick_in(&room, room.own_user_id(), None).await.unwrap_err(),
            "That's you"
        );
        assert_eq!(
            ban_in(&room, room.own_user_id(), None).await.unwrap_err(),
            "That's you"
        );
    }

    /// One request, for that person, with the reason trimmed; none when blank.
    #[tokio::test]
    async fn removing_someone_sends_one_request_with_a_clean_reason() {
        let low = user_id!("@low:hs.org");
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_ranked(&server, &client, 50, 50).await;
        server.mock_kick_user().ok().mount().await;
        server.mock_ban_user().ok().mount().await;

        kick_in(&room, low, Some("  spam  ".into())).await.unwrap();
        kick_in(&room, low, Some("   ".into())).await.unwrap();
        ban_in(&room, low, Some(" bye ".into())).await.unwrap();
        ban_in(&room, low, None).await.unwrap();

        assert_eq!(
            sent_to(&server, "/kick").await,
            [
                json!({ "user_id": "@low:hs.org", "reason": "spam" }),
                json!({ "user_id": "@low:hs.org" }),
            ]
        );
        assert_eq!(
            sent_to(&server, "/ban").await,
            [
                json!({ "user_id": "@low:hs.org", "reason": "bye" }),
                json!({ "user_id": "@low:hs.org" }),
            ]
        );
    }

    /// Banning and removing ask for their own rank.
    #[tokio::test]
    async fn banning_and_removing_follow_their_own_level() {
        let low = user_id!("@low:hs.org");
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_ranked(&server, &client, 0, 100).await;
        server.mock_kick_user().ok().mock_once().mount().await;
        server.mock_ban_user().ok().never().mount().await;
        assert!(ban_in(&room, low, None).await.is_err());
        kick_in(&room, low, None).await.unwrap();
    }

    /// A joined room with `members`, and the `m.direct` entries for it.
    async fn client_with_rooms(
        server: &MatrixMockServer,
        client: &Client,
        rooms: &[(&RoomId, &[&UserId])],
    ) {
        let me = client.user_id().unwrap().to_owned();
        let mut direct = serde_json::Map::new();
        for &(id, members) in rooms {
            let f = EventFactory::new().room(id);
            let mut room = JoinedRoomBuilder::new(id).add_state_event(f.member(&me));
            for &member in members {
                room = room.add_state_event(f.member(member));
                direct
                    .entry(member.to_string())
                    .or_insert_with(|| json!([]))
                    .as_array_mut()
                    .unwrap()
                    .push(json!(id));
            }
            synced(server, client, room).await;
        }
        server
            .mock_sync()
            .ok_and_run(client, |sync| {
                sync.add_custom_global_account_data(json!({
                    "type": "m.direct", "content": direct,
                }));
            })
            .await;
    }

    #[tokio::test]
    async fn an_existing_chat_is_opened_not_created_again() {
        let maya = user_id!("@maya:hs.org");
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        client_with_rooms(&server, &client, &[(room_id!("!dm:hs.org"), &[maya])]).await;
        server.mock_create_room().ok().never().mount().await;
        assert_eq!(start_dm_in(&client, maya).await.unwrap(), "!dm:hs.org");
    }

    /// A room that `m.direct` gives to two people is nobody's one-to-one chat.
    #[tokio::test]
    async fn a_chat_with_a_second_person_is_not_the_one_to_one_chat() {
        let (maya, sam) = (user_id!("@maya:hs.org"), user_id!("@sam:hs.org"));
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        client_with_rooms(&server, &client, &[(room_id!("!duo:hs.org"), &[maya, sam])]).await;
        server.mock_create_room().ok().mock_once().mount().await;
        assert_eq!(
            start_dm_in(&client, maya).await.unwrap(),
            "!room:example.org"
        );
    }

    /// With none, one encrypted direct room is made, inviting only that person.
    #[tokio::test]
    async fn a_new_chat_is_one_direct_encrypted_room_for_that_person() {
        let maya = user_id!("@maya:hs.org");
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_create_room().ok().mock_once().mount().await;
        start_dm_in(&client, maya).await.unwrap();
        let created = sent_to(&server, "/createRoom").await;
        assert_eq!(created.len(), 1);
        assert_eq!(created[0]["is_direct"], true);
        assert_eq!(created[0]["invite"], json!(["@maya:hs.org"]));
        let states = created[0]["initial_state"].as_array().unwrap();
        assert_eq!(states.len(), 1);
        assert_eq!(states[0]["type"], "m.room.encryption");
    }

    /// An invitation opened before its member event is saved shows once it is.
    #[tokio::test]
    async fn an_invitation_opened_too_early_waits_for_its_event() {
        let maya = user_id!("@maya:hs.org");
        let id = room_id!("!club:hs.org");
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let room = server.sync_room(&client, InvitedRoomBuilder::new(id)).await;
        assert_eq!(room.state(), RoomState::Invited);
        assert!(room.invite_details().await.is_err(), "no event yet");

        let member = serde_json::from_value::<Raw<AnyStrippedStateEvent>>(json!({
            "type": "m.room.member",
            "state_key": me,
            "sender": maya,
            "content": { "membership": "invite" },
        }))
        .unwrap();
        let (invite, _) = tokio::join!(invite_of(&room, Duration::from_secs(30)), async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let invited = InvitedRoomBuilder::new(id).add_state_event(member);
            server.sync_room(&client, invited).await
        });
        assert_eq!(invite.unwrap().inviter_id, maya);
    }

    #[tokio::test]
    async fn an_invitation_whose_event_never_comes_fails_in_the_end() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let invited = InvitedRoomBuilder::new(room_id!("!club:hs.org"));
        let room = server.sync_room(&client, invited).await;
        let answer = invite_of(&room, Duration::from_millis(50));
        let answer = tokio::time::timeout(Duration::from_secs(10), answer).await;
        assert!(answer.expect("the wait is bounded").is_err());
    }

    #[tokio::test]
    async fn nobody_starts_a_chat_with_themselves() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_create_room().ok().never().mount().await;
        let me = client.user_id().unwrap().to_owned();
        assert_eq!(
            start_dm_in(&client, &me).await.unwrap_err(),
            "That's you! Pick someone else."
        );
    }

    /// A chat someone started with us and we have not accepted yet is the
    /// chat with them: no second room is made.
    #[tokio::test]
    async fn a_chat_we_are_invited_to_is_opened_not_created_again() {
        let (maya, sam) = (user_id!("@maya:hs.org"), user_id!("@sam:hs.org"));
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let invited = |id: &RoomId, direct: bool, by: &UserId| {
            InvitedRoomBuilder::new(id).add_state_event(
                serde_json::from_value::<Raw<AnyStrippedStateEvent>>(json!({
                    "type": "m.room.member",
                    "state_key": me,
                    "sender": by,
                    "content": { "membership": "invite", "is_direct": direct },
                }))
                .unwrap(),
            )
        };
        // Another invitation from maya, to a room that is no chat, and one from sam.
        server
            .sync_room(&client, invited(room_id!("!club:hs.org"), false, maya))
            .await;
        server
            .sync_room(&client, invited(room_id!("!hi:hs.org"), true, sam))
            .await;
        server
            .sync_room(&client, invited(room_id!("!dm:hs.org"), true, maya))
            .await;
        server.mock_create_room().ok().never().mount().await;
        assert_eq!(start_dm_in(&client, maya).await.unwrap(), "!dm:hs.org");
    }
}
