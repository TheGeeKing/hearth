//! Spaces: the page of rooms a space lists (also those we are not in), joining
//! and asking to join from it, creating spaces and rooms in them, and leaving a
//! space together with some of its rooms.
//!
//! What other servers say about a room (its name, topic, picture, counts) is
//! untrusted: it is cleaned before it goes to the frontend, which shows it as
//! plain text.

use std::{collections::HashMap, sync::Arc};

use matrix_sdk::{
    Client, Room, RoomState,
    ruma::{
        OwnedRoomId, OwnedRoomOrAliasId, RoomId,
        api::client::room::{
            Visibility,
            create_room::{self, v3::CreationContent},
        },
        events::{
            AnyInitialStateEvent, InitialStateEvent, StateEventType,
            room::encryption::RoomEncryptionEventContent,
            space::{child::SpaceChildEventContent, parent::SpaceParentEventContent},
        },
        room::{JoinRuleSummary, RoomType},
        serde::Raw,
    },
};
use matrix_sdk_ui::spaces::{
    SpaceService,
    room::SpaceRoom,
    room_list::{SpaceRoomList, SpaceRoomListPaginationState},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;
use tokio::sync::Mutex;

use crate::{auth::AppState, room_menu::lists, room_names::UNNAMED_ROOM, room_state};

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

/// Said when a page arrives for a list that is not the current one any more.
/// The frontend leaves such an answer alone.
pub const REPLACED: &str = "This list was replaced. Open the space again.";

/// Longest name and topic taken from another server's word, in characters.
const MAX_NAME_CHARS: usize = 200;
const MAX_TOPIC_CHARS: usize = 500;
/// Longest message sent with a request to join.
const MAX_REASON_CHARS: usize = 500;

// ---------------------------------------------------------------------------
// The home of a space
// ---------------------------------------------------------------------------

/// One opened space home: the SDK's list, and a gate so that two pages are never
/// asked for at once (the SDK would answer the second with the first's state).
struct Home {
    list: SpaceRoomList,
    gate: Mutex<()>,
    /// The account it belongs to.
    owner: String,
}

/// The space homes opened so far, one per space. Belongs to the active account:
/// it is cleared with `ChatState` on sign-out and on a switch of account.
#[derive(Default)]
pub struct SpaceHomes(Mutex<HashMap<OwnedRoomId, Arc<Home>>>);

impl SpaceHomes {
    /// Drop every list. A page still on its way is then refused, wherever it ends.
    pub async fn clear(&self) {
        self.0.lock().await.clear();
    }

    async fn current(&self, space_id: &RoomId) -> Option<Arc<Home>> {
        self.0.lock().await.get(space_id).cloned()
    }

    /// The list of this space, as long as it is the one that was asked for and
    /// belongs to this account.
    async fn same(&self, client: &Client, space_id: &RoomId, home: &Arc<Home>) -> bool {
        home.owner == owner(client)
            && self
                .current(space_id)
                .await
                .is_some_and(|now| Arc::ptr_eq(&now, home))
    }
}

fn owner(client: &Client) -> String {
    format!(
        "{}|{}",
        client.user_id().map(|u| u.as_str()).unwrap_or_default(),
        client.device_id().map(|d| d.as_str()).unwrap_or_default()
    )
}

/// Text another server sent: no control characters or direction overrides, on
/// one line, and not too long.
fn clean(text: &str, max: usize) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .filter(|c| {
            !matches!(
                c,
                '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
            )
        })
        .take(max)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// Whether we may come in by ourselves, must ask, or need an invitation.
#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Open,
    Ask,
    Closed,
}

/// `member_of` says whether we are in a room: for a restricted room, in one of
/// the spaces it allows.
fn access_of(rule: Option<&JoinRuleSummary>, member_of: impl Fn(&RoomId) -> bool) -> Access {
    let allowed = |summary: &matrix_sdk::ruma::room::RestrictedSummary| {
        summary.allowed_room_ids.iter().any(|id| member_of(id))
    };
    match rule {
        Some(JoinRuleSummary::Public) => Access::Open,
        Some(JoinRuleSummary::Knock) => Access::Ask,
        Some(JoinRuleSummary::KnockRestricted(summary)) if allowed(summary) => Access::Open,
        Some(JoinRuleSummary::KnockRestricted(_)) => Access::Ask,
        Some(JoinRuleSummary::Restricted(summary)) if allowed(summary) => Access::Open,
        _ => Access::Closed,
    }
}

#[derive(Serialize, Debug)]
pub struct SpaceChildView {
    room_id: String,
    name: String,
    topic: Option<String>,
    /// JSON-encoded `MediaSource`, for `media://`.
    avatar: Option<String>,
    members: u64,
    is_space: bool,
    children_count: u64,
    suggested: bool,
    /// What we are to it: `joined`, `invited`, `knocked`, or nothing.
    state: Option<&'static str>,
    access: Access,
}

#[derive(Serialize, Debug)]
pub struct SpaceHomeView {
    rooms: Vec<SpaceChildView>,
    /// The server has no more pages.
    end_reached: bool,
}

fn child_view(client: &Client, room: &SpaceRoom) -> SpaceChildView {
    let member_of = |id: &RoomId| {
        client
            .get_room(id)
            .is_some_and(|r| r.state() == RoomState::Joined)
    };
    let name = room
        .name
        .as_deref()
        .map(|n| clean(n, MAX_NAME_CHARS))
        .filter(|n| !n.is_empty())
        .or_else(|| room.canonical_alias.as_ref().map(|a| a.to_string()))
        .or_else(|| Some(clean(&room.display_name, MAX_NAME_CHARS)).filter(|n| !n.is_empty()))
        .unwrap_or_else(|| UNNAMED_ROOM.to_owned());
    let state = match room.state {
        Some(RoomState::Joined) => Some("joined"),
        Some(RoomState::Invited) => Some("invited"),
        Some(RoomState::Knocked) => Some("knocked"),
        _ => None,
    };
    let banned = room.state == Some(RoomState::Banned);
    SpaceChildView {
        room_id: room.room_id.to_string(),
        name,
        topic: room
            .topic
            .as_deref()
            .map(|t| clean(t, MAX_TOPIC_CHARS))
            .filter(|t| !t.is_empty()),
        avatar: room
            .avatar_url
            .clone()
            .and_then(|url| crate::media::plain_source(&url)),
        members: room.num_joined_members,
        is_space: room.room_type == Some(RoomType::Space),
        children_count: room.children_count,
        suggested: room.suggested,
        state,
        access: if banned {
            Access::Closed
        } else {
            access_of(room.join_rule.as_ref(), member_of)
        },
    }
}

/// Load the first page of a space (`more: false`, dropping what was stored) or
/// the next one. Only what the list holds after the page is sent.
async fn load_home(
    client: &Client,
    homes: &SpaceHomes,
    space_id: &RoomId,
    more: bool,
) -> CmdResult<SpaceHomeView> {
    let home = if more {
        let home = homes.current(space_id).await.ok_or(REPLACED)?;
        if home.owner != owner(client) {
            return Err(REPLACED.to_owned());
        }
        home
    } else {
        let home = Arc::new(Home {
            list: SpaceRoomList::new(client.clone(), space_id.to_owned()).await,
            gate: Mutex::new(()),
            owner: owner(client),
        });
        homes
            .0
            .lock()
            .await
            .insert(space_id.to_owned(), home.clone());
        home
    };
    let _turn = home.gate.lock().await;
    if !homes.same(client, space_id, &home).await {
        return Err(REPLACED.to_owned());
    }
    home.list.paginate().await.map_err(err)?;
    let rooms = home.list.rooms().await;
    let end_reached = matches!(
        home.list.pagination_state(),
        SpaceRoomListPaginationState::Idle { end_reached: true }
    );
    // The space was opened again, or the account changed, while the page came.
    if !homes.same(client, space_id, &home).await {
        return Err(REPLACED.to_owned());
    }
    Ok(SpaceHomeView {
        rooms: rooms.iter().map(|r| child_view(client, r)).collect(),
        end_reached,
    })
}

/// The rooms a space lists, a page at a time. `more: false` starts again;
/// `more: true` adds the next page, and sends everything loaded so far.
#[tauri::command]
pub async fn space_home(
    auth: State<'_, AppState>,
    homes: State<'_, SpaceHomes>,
    space_id: String,
    more: bool,
) -> CmdResult<SpaceHomeView> {
    let client = current_client(&auth).await?;
    let space_id = RoomId::parse(&space_id).map_err(err)?;
    load_home(&client, &homes, &space_id, more).await
}

/// A room of the stored list, and the account it was loaded for. Rooms the
/// list doesn't hold are refused: the frontend only knows what it was shown.
async fn child_of(
    client: &Client,
    homes: &SpaceHomes,
    space_id: &RoomId,
    room_id: &RoomId,
) -> CmdResult<SpaceRoom> {
    let home = homes.current(space_id).await.ok_or(REPLACED)?;
    if home.owner != owner(client) {
        return Err(REPLACED.to_owned());
    }
    home.list
        .rooms()
        .await
        .into_iter()
        .find(|r| r.room_id == room_id)
        .ok_or_else(|| "That room is not in this space".to_owned())
}

async fn join_child(
    client: &Client,
    homes: &SpaceHomes,
    space_id: &RoomId,
    room_id: &RoomId,
) -> CmdResult<String> {
    let child = child_of(client, homes, space_id, room_id).await?;
    let target = OwnedRoomOrAliasId::from(room_id.to_owned());
    let room = client
        .join_room_by_id_or_alias(&target, &child.via)
        .await
        .map_err(|e| format!("Could not join: {e}"))?;
    Ok(room.room_id().to_string())
}

/// Join a room the space lists, through the servers the space gives for it.
#[tauri::command]
pub async fn join_space_child(
    auth: State<'_, AppState>,
    homes: State<'_, SpaceHomes>,
    space_id: String,
    room_id: String,
) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    let (space_id, room_id) = (
        RoomId::parse(&space_id).map_err(err)?,
        RoomId::parse(&room_id).map_err(err)?,
    );
    join_child(&client, &homes, &space_id, &room_id).await
}

async fn knock_child(
    client: &Client,
    homes: &SpaceHomes,
    space_id: &RoomId,
    room_id: &RoomId,
    reason: Option<String>,
) -> CmdResult<String> {
    let child = child_of(client, homes, space_id, room_id).await?;
    let reason = reason
        .map(|r| r.trim().chars().take(MAX_REASON_CHARS).collect::<String>())
        .filter(|r| !r.is_empty());
    let room = client
        .knock(room_id.to_owned().into(), reason, child.via)
        .await
        .map_err(|e| format!("Could not ask to join: {e}"))?;
    Ok(room.room_id().to_string())
}

/// Ask to join a room the space lists, with an optional message.
#[tauri::command]
pub async fn knock_space_child(
    auth: State<'_, AppState>,
    homes: State<'_, SpaceHomes>,
    space_id: String,
    room_id: String,
    reason: Option<String>,
) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    let (space_id, room_id) = (
        RoomId::parse(&space_id).map_err(err)?,
        RoomId::parse(&room_id).map_err(err)?,
    );
    knock_child(&client, &homes, &space_id, &room_id, reason).await
}

/// Take a room off a space's list, whether we are in it or not. The room
/// itself stays as it is.
#[tauri::command]
pub async fn remove_space_child(
    auth: State<'_, AppState>,
    space_id: String,
    room_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let space = get_room(&client, &space_id)?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    remove_child_in(&client, &space, room_id).await
}

/// Empty the space's `m.space.child` for this room, and nothing else (the room
/// is not left). Nothing is sent for a room the space doesn't list.
async fn remove_child_in(client: &Client, space: &Room, room_id: OwnedRoomId) -> CmdResult<()> {
    if !lists(space, &room_id).await {
        return Ok(());
    }
    let service = SpaceService::new(client.clone()).await;
    match service
        .remove_child_from_space(room_id, space.room_id().to_owned())
        .await
    {
        // The space no longer lists it. The room still naming the space is a detail.
        Err(matrix_sdk_ui::spaces::Error::UpdateInverseRelationship(e)) => {
            tracing::warn!("could not remove the parent space of a room: {e}");
            Ok(())
        }
        other => other.map_err(err),
    }
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

#[derive(Serialize, Debug)]
pub struct CreatedRoom {
    pub room_id: String,
    /// It was created, but something after that failed.
    pub warning: Option<String>,
}

/// A space: nothing is said in it, so only admins send events; never encrypted.
fn space_request(
    name: &str,
    topic: Option<String>,
    public: bool,
) -> CmdResult<create_room::v3::Request> {
    let name = name.trim();
    if name.is_empty() {
        return Err("A space needs a name".into());
    }
    let mut request = create_room::v3::Request::new();
    request.name = Some(name.to_owned());
    request.topic = topic.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
    let mut creation = CreationContent::new();
    creation.room_type = Some(RoomType::Space);
    request.creation_content = Some(Raw::new(&creation).map_err(err)?);
    // Only the one field: the server fills the rest, the creator's own rank among it.
    request.power_level_content_override = Some(raw(&json!({ "events_default": 100 }))?);
    if public {
        request.preset = Some(create_room::v3::RoomPreset::PublicChat);
        request.visibility = Visibility::Public;
    } else {
        request.preset = Some(create_room::v3::RoomPreset::PrivateChat);
    }
    Ok(request)
}

/// A space whose list of rooms we may change, to put something new in.
async fn space_to_change(client: &Client, id: &str) -> CmdResult<Room> {
    let space = get_room(client, id).map_err(|_| "That space is not in your list")?;
    let me = client.user_id().ok_or("Not signed in")?;
    if !space
        .power_levels_or_default()
        .await
        .user_can_send_state(me, StateEventType::SpaceChild)
    {
        return Err("You can't add rooms to that space".into());
    }
    Ok(space)
}

/// Put what was just created in its space; failing is a warning, not an error:
/// it exists, and creating it again would make two.
async fn list_created(
    client: &Client,
    parent: Option<Room>,
    room: &Room,
    what: &str,
) -> CreatedRoom {
    let mut created = CreatedRoom {
        room_id: room.room_id().to_string(),
        warning: None,
    };
    if let Some(parent) = parent
        && let Err(e) = list_new_room(client, &parent, room).await
    {
        tracing::warn!("could not add the new {what} to its space: {e}");
        created.warning = Some(format!(
            "The {what} was created, but it could not be added to the space: {e}"
        ));
    }
    created
}

/// Create a space, inside another one if `parent_id` is given. Its picture is
/// set after, like a room's.
#[tauri::command]
pub async fn create_space(
    auth: State<'_, AppState>,
    name: String,
    topic: Option<String>,
    public: bool,
    parent_id: Option<String>,
) -> CmdResult<CreatedRoom> {
    let client = current_client(&auth).await?;
    let request = space_request(&name, topic, public)?;
    let parent = match parent_id.as_deref().filter(|s| !s.is_empty()) {
        Some(id) => Some(space_to_change(&client, id).await?),
        None => None,
    };
    let room = client
        .create_room(request)
        .await
        .map_err(|e| format!("Could not create the space: {e}"))?;
    Ok(list_created(&client, parent, &room, "space").await)
}

/// Who may join a new room.
#[derive(Debug, PartialEq, Clone, Copy)]
enum Who {
    /// Members of the space it is in.
    Space,
    Invited,
    Public,
}

impl Who {
    fn parse(access: Option<&str>, public: bool) -> CmdResult<Self> {
        match access {
            Some("space") => Ok(Self::Space),
            Some("invite") => Ok(Self::Invited),
            Some("public") => Ok(Self::Public),
            Some(other) => Err(format!("Unknown access \"{other}\"")),
            None if public => Ok(Self::Public),
            None => Ok(Self::Invited),
        }
    }
}

/// The part of an alias before the colon: lowercase, nothing that would break it.
fn address_part(address: &str) -> CmdResult<String> {
    let local = address.trim().trim_start_matches('#').to_lowercase();
    let local = local.split(':').next().unwrap_or_default();
    if local.is_empty()
        || local
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "#:/\\".contains(c))
    {
        return Err("The address can't be empty or contain spaces, # or :".into());
    }
    Ok(local.to_owned())
}

/// Any JSON as the type a request wants, which it checks no further.
fn raw<T>(value: &serde_json::Value) -> CmdResult<Raw<T>> {
    serde_json::value::to_raw_value(value)
        .map(Raw::from_json)
        .map_err(err)
}

fn join_rules_event(rule: &str, space: Option<&RoomId>) -> CmdResult<Raw<AnyInitialStateEvent>> {
    let mut content = json!({ "join_rule": rule });
    if let Some(space) = space {
        content["allow"] = json!([{ "type": "m.room_membership", "room_id": space }]);
    }
    let event = json!({ "type": "m.room.join_rules", "state_key": "", "content": content });
    raw(&event)
}

/// The request for a room, from what the window asked for.
fn room_request(
    name: &str,
    topic: Option<String>,
    who: Who,
    space: Option<&RoomId>,
    address: Option<&str>,
    ask_to_join: bool,
    encrypted: bool,
) -> CmdResult<create_room::v3::Request> {
    let mut request = create_room::v3::Request::new();
    let name = name.trim();
    if !name.is_empty() {
        request.name = Some(name.to_owned());
    }
    request.topic = topic.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
    let mut state: Vec<Raw<AnyInitialStateEvent>> = Vec::new();
    match who {
        Who::Public => {
            request.preset = Some(create_room::v3::RoomPreset::PublicChat);
            request.visibility = Visibility::Public;
            request.room_alias_name = address
                .filter(|a| !a.trim().is_empty())
                .map(address_part)
                .transpose()?;
        }
        Who::Invited => {
            request.preset = Some(create_room::v3::RoomPreset::PrivateChat);
            if ask_to_join {
                state.push(join_rules_event("knock", None)?);
            }
        }
        Who::Space => {
            let space = space.ok_or("Choose the space whose members can join")?;
            request.preset = Some(create_room::v3::RoomPreset::PrivateChat);
            let rule = if ask_to_join {
                "knock_restricted"
            } else {
                "restricted"
            };
            state.push(join_rules_event(rule, Some(space))?);
        }
    }
    if encrypted {
        let event = InitialStateEvent::with_empty_state_key(
            RoomEncryptionEventContent::with_recommended_defaults(),
        );
        state.push(raw(&json!(event))?);
    }
    request.initial_state = state;
    Ok(request)
}

/// Element's power levels for events, which an override of `events` replaces
/// whole.
const DEFAULT_EVENT_LEVELS: [(&str, i64); 8] = [
    ("m.room.avatar", 50),
    ("m.room.canonical_alias", 50),
    ("m.room.encryption", 100),
    ("m.room.history_visibility", 100),
    ("m.room.name", 50),
    ("m.room.power_levels", 100),
    ("m.room.server_acl", 100),
    ("m.room.tombstone", 100),
];

/// Make the request a video room as Element makes them: the MSC3417 type,
/// everyone may join the call (send their call membership), only admins change
/// widgets.
fn make_video_room(request: &mut create_room::v3::Request) -> CmdResult<()> {
    let mut creation = CreationContent::new();
    creation.room_type = Some(RoomType::Call);
    request.creation_content = Some(Raw::new(&creation).map_err(err)?);
    let mut events: serde_json::Map<String, serde_json::Value> = DEFAULT_EVENT_LEVELS
        .iter()
        .map(|(kind, level)| ((*kind).to_owned(), json!(level)))
        .collect();
    events.insert("org.matrix.msc3401.call.member".into(), json!(0));
    events.insert("im.vector.modular.widgets".into(), json!(100));
    request.power_level_content_override = Some(raw(&json!({ "events": events }))?);
    Ok(())
}

/// Where a new room goes and who may join it. Missing fields keep what a room
/// was before spaces: not public means for invited people, and in no space.
#[derive(Deserialize, Default, Debug)]
pub struct Placement {
    /// The space to put it in.
    pub space_id: Option<String>,
    /// `space` (its members), `invite` or `public`.
    pub access: Option<String>,
    /// For a public room: the part of its address before the colon.
    pub address: Option<String>,
    /// People may ask to join: with `space` or `invite`.
    #[serde(default)]
    pub ask_to_join: bool,
}

pub struct NewRoom {
    pub name: String,
    pub topic: Option<String>,
    pub public: bool,
    pub encrypted: bool,
    pub placement: Placement,
    /// A video room: see [`make_video_room`].
    pub video: bool,
}

/// List a room we just created in its space. The room's own state may not have
/// reached us yet, so nothing is read from it: we are its creator.
async fn list_new_room(client: &Client, space: &Room, room: &Room) -> CmdResult<()> {
    let home = client
        .user_id()
        .ok_or("Not signed in")?
        .server_name()
        .to_owned();
    let via = |id: &RoomId| {
        vec![
            id.server_name()
                .map_or_else(|| home.clone(), ToOwned::to_owned),
        ]
    };
    space
        .send_state_event_for_key(
            room.room_id(),
            SpaceChildEventContent::new(via(room.room_id())),
        )
        .await
        .map_err(err)?;
    // The room naming its space is a convenience: the space lists it as asked.
    if let Err(e) = room
        .send_state_event_for_key(
            space.room_id(),
            SpaceParentEventContent::new(via(space.room_id())),
        )
        .await
    {
        tracing::warn!("could not set the parent space of the new room: {e}");
    }
    Ok(())
}

pub async fn create_in(client: &Client, new: NewRoom) -> CmdResult<CreatedRoom> {
    let Placement {
        space_id,
        access,
        address,
        ask_to_join,
    } = new.placement;
    let who = Who::parse(access.as_deref(), new.public)?;
    let space = match space_id.as_deref().filter(|s| !s.is_empty()) {
        Some(id) => Some(space_to_change(client, id).await?),
        None => None,
    };
    let mut request = room_request(
        &new.name,
        new.topic,
        who,
        space.as_ref().map(|s| s.room_id()),
        address.as_deref(),
        ask_to_join,
        new.encrypted,
    )?;
    if new.video {
        make_video_room(&mut request)?;
    }
    let room = client
        .create_room(request)
        .await
        .map_err(|e| format!("Could not create the room: {e}"))?;
    Ok(list_created(client, space, &room, "room").await)
}

// ---------------------------------------------------------------------------
// Leaving
// ---------------------------------------------------------------------------

#[derive(Serialize, Debug)]
pub struct LeaveRoomView {
    room_id: String,
    name: String,
    avatar: Option<String>,
    is_space: bool,
    is_dm: bool,
    /// We are the only one left who could give ranks.
    last_owner: bool,
}

#[derive(Serialize, Debug)]
pub struct LeavePreview {
    /// Everything inside the space we are in, the deepest first. Not the space.
    rooms: Vec<LeaveRoomView>,
    space_last_owner: bool,
}

async fn preview(client: &Client, space_id: &RoomId) -> CmdResult<LeavePreview> {
    // The rooms are read from the space's state. Without it the space would seem to have none.
    if let Some(space) = client.get_room(space_id) {
        room_state::complete(client, &space)
            .await
            .map_err(|e| format!("Could not load the rooms of the space: {e}"))?;
    }
    let handle = SpaceService::new(client.clone())
        .await
        .leave_space(space_id)
        .await
        .map_err(err)?;
    let mut preview = LeavePreview {
        rooms: Vec::new(),
        space_last_owner: false,
    };
    for entry in handle.rooms() {
        let room = &entry.space_room;
        if room.room_id == space_id {
            preview.space_last_owner = entry.is_last_owner;
            continue;
        }
        let view = child_view(client, room);
        preview.rooms.push(LeaveRoomView {
            room_id: view.room_id,
            name: view.name,
            avatar: view.avatar,
            is_space: view.is_space,
            is_dm: room.is_dm == Some(true) || room.is_direct == Some(true),
            last_owner: entry.is_last_owner,
        });
    }
    Ok(preview)
}

/// What leaving this space would involve: its rooms, and where we are the last admin.
#[tauri::command]
pub async fn leave_space_preview(
    auth: State<'_, AppState>,
    space_id: String,
) -> CmdResult<LeavePreview> {
    let client = current_client(&auth).await?;
    preview(&client, &RoomId::parse(&space_id).map_err(err)?).await
}

/// A room we could not leave, or the space itself.
#[derive(Serialize, Debug, PartialEq)]
pub struct LeaveFailure {
    room_id: String,
    error: String,
}

async fn leave_in(client: &Client, room_id: &RoomId) -> Result<(), String> {
    client
        .get_room(room_id)
        .ok_or_else(|| "Unknown room".to_owned())?
        .leave()
        .await
        .map_err(err)
}

async fn leave_chosen(
    client: &Client,
    space_id: &RoomId,
    room_ids: &[OwnedRoomId],
) -> CmdResult<Vec<LeaveFailure>> {
    let handle = SpaceService::new(client.clone())
        .await
        .leave_space(space_id)
        .await
        .map_err(err)?;
    let mut failures = Vec::new();
    let inside: Vec<&RoomId> = handle
        .rooms()
        .iter()
        .map(|r| r.space_room.room_id.as_ref())
        .filter(|id| *id != space_id)
        .collect();
    // What was not shown in this space is never left, whatever was asked.
    for id in room_ids {
        if id != space_id && !inside.contains(&id.as_ref()) {
            failures.push(LeaveFailure {
                room_id: id.to_string(),
                error: "That room is not in this space".into(),
            });
        }
    }
    // One by one, deepest first (the handle's order). One that fails doesn't stop the rest.
    for id in inside
        .into_iter()
        .filter(|id| room_ids.iter().any(|r| r == id))
    {
        if let Err(error) = leave_in(client, id).await {
            failures.push(LeaveFailure {
                room_id: id.to_string(),
                error,
            });
        }
    }
    // The space goes last, and goes even when a room did not.
    if let Err(error) = leave_in(client, space_id).await {
        failures.push(LeaveFailure {
            room_id: space_id.to_string(),
            error,
        });
    }
    Ok(failures)
}

/// Leave the chosen rooms of a space, then the space. Rooms that could not be
/// left are reported; so is the space, when it is the one that failed.
#[tauri::command]
pub async fn leave_space(
    auth: State<'_, AppState>,
    space_id: String,
    room_ids: Vec<String>,
) -> CmdResult<Vec<LeaveFailure>> {
    let client = current_client(&auth).await?;
    let space_id = RoomId::parse(&space_id).map_err(err)?;
    leave_chosen(&client, &space_id, &room_id_list(room_ids)?).await
}

/// The rooms asked for, each once. One that is not a room ID fails the lot,
/// before anything is left.
fn room_id_list(room_ids: Vec<String>) -> CmdResult<Vec<OwnedRoomId>> {
    let mut ids: Vec<OwnedRoomId> = Vec::new();
    for id in room_ids {
        let id = RoomId::parse(&id).map_err(err)?;
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{
            Int, OwnedServerName, RoomVersionId, event_id,
            events::space::child::SpaceChildEventContent, room::RestrictedSummary, room_id,
            user_id,
        },
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};
    use serde_json::{Value, json};

    use super::*;

    fn ids(ids: &[&RoomId]) -> RestrictedSummary {
        RestrictedSummary::new(ids.iter().map(|id| (*id).to_owned()).collect())
    }

    #[test]
    fn each_join_rule_says_how_to_come_in() {
        let ours = room_id!("!ours:hs.org");
        let theirs = room_id!("!theirs:hs.org");
        let member = |id: &RoomId| id == ours;
        let access = |rule: JoinRuleSummary| access_of(Some(&rule), member);
        assert_eq!(access(JoinRuleSummary::Public), Access::Open);
        assert_eq!(access(JoinRuleSummary::Knock), Access::Ask);
        assert_eq!(access(JoinRuleSummary::Invite), Access::Closed);
        assert_eq!(access(JoinRuleSummary::Private), Access::Closed);
        // Restricted: open from an allowed space, else closed.
        let restricted = |spaces: &[&RoomId]| JoinRuleSummary::Restricted(ids(spaces));
        assert_eq!(access(restricted(&[theirs, ours])), Access::Open);
        assert_eq!(access(restricted(&[theirs])), Access::Closed);
        assert_eq!(access(restricted(&[])), Access::Closed);
        // Knock and restricted: open from an allowed space, else ask.
        let knock_restricted = |spaces: &[&RoomId]| JoinRuleSummary::KnockRestricted(ids(spaces));
        assert_eq!(access(knock_restricted(&[ours])), Access::Open);
        assert_eq!(access(knock_restricted(&[theirs])), Access::Ask);
        // Nothing known about the rule is a closed door.
        assert_eq!(access_of(None, member), Access::Closed);
    }

    #[test]
    fn what_a_server_says_about_a_room_is_cleaned() {
        assert_eq!(clean("  Garden\u{202e}\nClub\t\u{0}  ", 50), "Garden Club");
        assert_eq!(clean("abcdef", 3), "abc");
        assert_eq!(clean("\u{202e}\u{2066}", 10), "");
    }

    const SPACE: &str = "!space:hs.org";

    fn hierarchy_room(id: &str, name: &str, rule: &str, extra: Value) -> Value {
        let mut room = json!({
            "room_id": id,
            "name": name,
            "topic": format!("About {name}\u{202e}"),
            "num_joined_members": 7,
            "world_readable": false,
            "guest_can_join": false,
            "join_rule": rule,
            "children_state": [],
        });
        room.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        room
    }

    fn child_state(id: &str, suggested: bool) -> Value {
        json!({
            "type": "m.space.child",
            "state_key": id,
            "sender": "@admin:hs.org",
            "origin_server_ts": 1,
            "content": { "via": ["other.org"], "suggested": suggested },
        })
    }

    async fn known_space(server: &MatrixMockServer, client: &Client) {
        let me = client.user_id().unwrap();
        let space = room_id!("!space:hs.org");
        let f = EventFactory::new().room(space).sender(me);
        server
            .sync_room(
                client,
                JoinedRoomBuilder::new(space)
                    .add_state_event(f.create(me, RoomVersionId::V11).with_space_type())
                    .add_state_event(f.member(me)),
            )
            .await;
    }

    /// A space with three rooms over two pages.
    async fn paged_space(server: &MatrixMockServer) {
        let first = json!({
            "rooms": [
                hierarchy_room(SPACE, "Garden", "public", json!({
                    "room_type": "m.space",
                    "children_state": [
                        child_state("!a:other.org", true),
                        child_state("!b:other.org", false),
                        child_state("!c:other.org", false),
                    ],
                })),
                hierarchy_room("!a:other.org", "Allotments", "public", json!({})),
                hierarchy_room("!b:other.org", "Bees\u{0}", "knock", json!({})),
            ],
            "next_batch": "page2",
        });
        let second = json!({
            "rooms": [hierarchy_room("!c:other.org", "Compost", "invite", json!({}))],
        });
        server
            .mock_get_hierarchy()
            .ok_json(first)
            .up_to_n_times(1)
            .mount()
            .await;
        server.mock_get_hierarchy().ok_json(second).mount().await;
    }

    #[tokio::test]
    async fn a_paged_hierarchy_comes_a_page_at_a_time_and_is_cleaned() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        known_space(&server, &client).await;
        paged_space(&server).await;
        let homes = SpaceHomes::default();
        let space = room_id!("!space:hs.org");

        let page = load_home(&client, &homes, space, false).await.unwrap();
        assert!(!page.end_reached);
        let names: Vec<_> = page.rooms.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, ["Allotments", "Bees"]);
        assert_eq!(page.rooms[0].topic.as_deref(), Some("About Allotments"));
        assert_eq!(page.rooms[0].members, 7);
        assert!(page.rooms[0].suggested && !page.rooms[1].suggested);
        assert_eq!(page.rooms[0].access, Access::Open);
        assert_eq!(page.rooms[1].access, Access::Ask);
        assert_eq!(page.rooms[0].state, None);

        let all = load_home(&client, &homes, space, true).await.unwrap();
        assert!(all.end_reached);
        let names: Vec<_> = all.rooms.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, ["Allotments", "Bees", "Compost"]);
        assert_eq!(all.rooms[2].access, Access::Closed);
    }

    #[tokio::test]
    async fn a_page_for_a_list_that_was_replaced_never_arrives() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        known_space(&server, &client).await;
        paged_space(&server).await;
        let homes = SpaceHomes::default();
        let space = room_id!("!space:hs.org");

        // Nothing opened yet, or cleared by a sign-out or a change of account.
        assert_eq!(
            load_home(&client, &homes, space, true).await.unwrap_err(),
            REPLACED
        );
        load_home(&client, &homes, space, false).await.unwrap();
        homes.clear().await;
        assert_eq!(
            load_home(&client, &homes, space, true).await.unwrap_err(),
            REPLACED
        );

        // A page that was under way when the space was opened again.
        load_home(&client, &homes, space, false).await.unwrap();
        let old = homes.current(space).await.unwrap();
        load_home(&client, &homes, space, false).await.unwrap();
        assert!(!homes.same(&client, space, &old).await);
        homes.clear().await;
        assert!(homes.current(space).await.is_none());
        assert!(!homes.same(&client, space, &old).await);
    }

    #[tokio::test]
    async fn only_a_room_the_space_lists_can_be_joined_or_asked_for() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        known_space(&server, &client).await;
        paged_space(&server).await;
        let homes = SpaceHomes::default();
        let space = room_id!("!space:hs.org");
        load_home(&client, &homes, space, false).await.unwrap();

        // No request at all for a room the space doesn't list.
        let stranger = room_id!("!stranger:evil.org");
        let refused = join_child(&client, &homes, space, stranger)
            .await
            .unwrap_err();
        assert_eq!(refused, "That room is not in this space");
        let refused = knock_child(&client, &homes, space, stranger, None)
            .await
            .unwrap_err();
        assert_eq!(refused, "That room is not in this space");
        let sent = server.server().received_requests().await.unwrap();
        assert!(
            sent.iter()
                .all(|r| !r.url.path().contains("join") && !r.url.path().contains("knock"))
        );

        // A listed one goes through the servers the space gave for it.
        let listed = room_id!("!a:other.org");
        server
            .mock_room_join_by_id_or_alias(<&matrix_sdk::ruma::RoomOrAliasId>::from(listed))
            .ok(listed)
            .mount()
            .await;
        assert_eq!(
            join_child(&client, &homes, space, listed).await.unwrap(),
            "!a:other.org"
        );
        let join = server
            .server()
            .received_requests()
            .await
            .unwrap()
            .into_iter()
            .find(|r| r.url.path().contains("/join/"))
            .unwrap();
        assert!(
            join.url
                .query()
                .unwrap_or_default()
                .contains("via=other.org")
        );

        // Another account's list is not ours.
        let other = server
            .client_builder()
            .logged_in_with_token(
                "other".to_owned(),
                user_id!("@other:hs.org").to_owned(),
                "OTHER".into(),
            )
            .build()
            .await;
        assert_eq!(
            join_child(&other, &homes, space, listed).await.unwrap_err(),
            REPLACED
        );
    }

    #[tokio::test]
    async fn asking_to_join_sends_the_reason_and_the_servers() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        known_space(&server, &client).await;
        paged_space(&server).await;
        let homes = SpaceHomes::default();
        let space = room_id!("!space:hs.org");
        load_home(&client, &homes, space, false).await.unwrap();
        let listed = room_id!("!b:other.org");
        server
            .mock_room_knock(<&matrix_sdk::ruma::RoomOrAliasId>::from(listed))
            .ok(listed)
            .mount()
            .await;
        let id = knock_child(&client, &homes, space, listed, Some("  Hi there ".into()))
            .await
            .unwrap();
        assert_eq!(id, "!b:other.org");
        let knock = server
            .server()
            .received_requests()
            .await
            .unwrap()
            .into_iter()
            .find(|r| r.url.path().contains("/knock/"))
            .unwrap();
        let body: Value = serde_json::from_slice(&knock.body).unwrap();
        assert_eq!(body["reason"], "Hi there");
        assert!(
            knock
                .url
                .query()
                .unwrap_or_default()
                .contains("via=other.org")
        );
    }

    /// The body of the one room created.
    async fn created_body(server: &MatrixMockServer) -> Value {
        let request = server
            .server()
            .received_requests()
            .await
            .unwrap()
            .into_iter()
            .find(|r| r.url.path().ends_with("/createRoom"))
            .unwrap();
        serde_json::from_slice(&request.body).unwrap()
    }

    fn join_rule_of(body: &Value) -> Option<&Value> {
        body["initial_state"]
            .as_array()?
            .iter()
            .find(|e| e["type"] == "m.room.join_rules")
            .map(|e| &e["content"])
    }

    fn new_room(over: impl FnOnce(&mut Placement)) -> NewRoom {
        let mut placement = Placement::default();
        over(&mut placement);
        NewRoom {
            name: "Seeds".into(),
            topic: None,
            public: false,
            encrypted: false,
            placement,
            video: false,
        }
    }

    #[tokio::test]
    async fn a_video_room_has_the_call_type_and_everyone_may_join_its_call() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_create_room().ok().mount().await;
        server.mock_room_state_encryption().plain().mount().await;
        create_in(
            &client,
            NewRoom {
                video: true,
                ..new_room(|_| {})
            },
        )
        .await
        .unwrap();
        let body = created_body(&server).await;
        assert_eq!(body["creation_content"]["type"], "org.matrix.msc3417.call");
        let events = &body["power_level_content_override"]["events"];
        assert_eq!(events["org.matrix.msc3401.call.member"], 0);
        assert_eq!(events["im.vector.modular.widgets"], 100);
        assert_eq!(events["m.room.power_levels"], 100);
        assert_eq!(events["m.room.name"], 50);
    }

    #[tokio::test]
    async fn an_ordinary_room_keeps_the_servers_type_and_power_levels() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_create_room().ok().mount().await;
        server.mock_room_state_encryption().plain().mount().await;
        create_in(&client, new_room(|_| {})).await.unwrap();
        let body = created_body(&server).await;
        assert!(body["creation_content"]["type"].is_null());
        assert!(body["power_level_content_override"].is_null());
    }

    #[tokio::test]
    async fn a_room_made_in_a_space_is_restricted_to_it_and_listed_in_it() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let space = room_id!("!space:hs.org");
        let f = EventFactory::new().room(space).sender(&me);
        server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(space)
                    .add_state_event(f.create(&me, RoomVersionId::V11).with_space_type())
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(me.clone(), Int::from(100))])),
            )
            .await;
        server.mock_create_room().ok().mount().await;
        server.mock_room_state_encryption().plain().mount().await;
        server
            .mock_set_space_child()
            .ok(event_id!("$1").to_owned())
            .expect(1)
            .mount()
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$2"))
            .mount()
            .await;

        let created = create_in(
            &client,
            NewRoom {
                encrypted: true,
                ..new_room(|n| {
                    n.space_id = Some(SPACE.into());
                    n.access = Some("space".into());
                    n.ask_to_join = true;
                })
            },
        )
        .await
        .unwrap();
        assert_eq!(created.room_id, "!room:example.org");
        assert_eq!(created.warning, None);
        let body = created_body(&server).await;
        let rule = join_rule_of(&body).unwrap();
        assert_eq!(rule["join_rule"], "knock_restricted");
        assert_eq!(rule["allow"][0]["room_id"], SPACE);
        assert_eq!(body["preset"], "private_chat");
        assert!(
            body["initial_state"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["type"] == "m.room.encryption")
        );
        // The space lists the new room (the one `m.space.child` request, as expected above).
        assert!(
            server
                .server()
                .received_requests()
                .await
                .unwrap()
                .iter()
                .any(|r| r.url.path().contains("m.space.child")
                    && r.url.path().contains("example.org"))
        );
    }

    #[test]
    fn each_kind_of_access_makes_its_own_request() {
        let space = room_id!("!space:hs.org");
        let make = |who, space: Option<&RoomId>, address: Option<&str>, ask| {
            room_request("Seeds", Some(" ".into()), who, space, address, ask, false).unwrap()
        };
        let state = |r: &create_room::v3::Request| {
            serde_json::to_value(r.initial_state.iter().map(|e| e.json()).collect::<Vec<_>>())
                .unwrap()
        };

        let restricted = make(Who::Space, Some(space), None, false);
        assert_eq!(state(&restricted)[0]["content"]["join_rule"], "restricted");
        assert_eq!(restricted.topic, None);
        assert!(room_request("S", None, Who::Space, None, None, false, false).is_err());

        let knock = make(Who::Invited, None, None, true);
        assert_eq!(state(&knock)[0]["content"]["join_rule"], "knock");
        assert!(
            state(&make(Who::Invited, None, None, false))
                .as_array()
                .unwrap()
                .is_empty()
        );

        let public = make(Who::Public, None, Some(" #Seed-Swap:hs.org "), true);
        assert_eq!(public.room_alias_name.as_deref(), Some("seed-swap"));
        assert_eq!(public.visibility, Visibility::Public);
        // Anyone may come in: nothing to ask.
        assert!(state(&public).as_array().unwrap().is_empty());
        assert!(room_request("S", None, Who::Public, None, Some("a b"), false, false).is_err());

        assert_eq!(Who::parse(None, true).unwrap(), Who::Public);
        assert_eq!(Who::parse(None, false).unwrap(), Who::Invited);
        assert!(Who::parse(Some("nonsense"), false).is_err());
    }

    #[tokio::test]
    async fn a_room_that_could_not_be_added_is_still_reported_as_created() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let space = room_id!("!space:hs.org");
        let f = EventFactory::new().room(space).sender(&me);
        server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(space)
                    .add_state_event(f.create(&me, RoomVersionId::V11).with_space_type())
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(me.clone(), Int::from(100))])),
            )
            .await;
        server.mock_create_room().ok().expect(1).mount().await;
        server.mock_room_state_encryption().plain().mount().await;
        server.mock_set_space_child().error500().mount().await;

        let created = create_in(
            &client,
            new_room(|n| {
                n.space_id = Some(SPACE.into());
                n.access = Some("invite".into());
            }),
        )
        .await
        .unwrap();
        assert_eq!(created.room_id, "!room:example.org");
        assert!(created.warning.unwrap().starts_with("The room was created"));
    }

    #[tokio::test]
    async fn nothing_is_created_in_a_space_we_may_not_change() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let space = room_id!("!space:hs.org");
        let f = EventFactory::new().room(space).sender(&me);
        server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(space)
                    .add_state_event(
                        f.create(user_id!("@boss:hs.org"), RoomVersionId::V11)
                            .with_space_type(),
                    )
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(me.clone(), Int::from(0))])),
            )
            .await;
        server.mock_create_room().ok().expect(0).mount().await;
        let refused = create_in(&client, new_room(|n| n.space_id = Some(SPACE.into())))
            .await
            .unwrap_err();
        assert_eq!(refused, "You can't add rooms to that space");
        let unknown = create_in(
            &client,
            new_room(|n| n.space_id = Some("!nowhere:hs.org".into())),
        )
        .await
        .unwrap_err();
        assert_eq!(unknown, "That space is not in your list");
    }

    #[tokio::test]
    async fn a_space_is_made_with_its_type_and_only_admins_may_write() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_create_room().ok().mount().await;
        let request = space_request(" Garden ", Some("Plants".into()), false).unwrap();
        assert_eq!(request.name.as_deref(), Some("Garden"));
        client.create_room(request).await.unwrap();
        let body = created_body(&server).await;
        assert_eq!(body["creation_content"]["type"], "m.space");
        assert_eq!(
            body["power_level_content_override"],
            json!({ "events_default": 100 })
        );
        assert_eq!(body["preset"], "private_chat");
        assert!(
            body.get("initial_state")
                .is_none_or(|s| s.as_array().unwrap().is_empty())
        );
        assert!(space_request("  ", None, true).is_err());
        let public = space_request("Open", None, true).unwrap();
        assert_eq!(public.visibility, Visibility::Public);
    }

    /// A space listing two rooms and a conversation, where we are the last admin
    /// of one room and the conversation is not to be touched.
    async fn leavable(server: &MatrixMockServer, client: &Client) {
        let me = client.user_id().unwrap().to_owned();
        let other = user_id!("@maya:hs.org").to_owned();
        for (id, last_owner) in [("!one:hs.org", false), ("!two:hs.org", true)] {
            let id = RoomId::parse(id).unwrap();
            let f = EventFactory::new().room(&id).sender(&me);
            let ranks = if last_owner {
                vec![(me.clone(), Int::from(100))]
            } else {
                vec![
                    (me.clone(), Int::from(100)),
                    (other.clone(), Int::from(100)),
                ]
            };
            server
                .sync_room(
                    client,
                    JoinedRoomBuilder::new(&id)
                        .add_state_event(f.create(&me, RoomVersionId::V10))
                        .add_state_event(f.member(&me))
                        .add_state_event(f.member(&other))
                        .add_state_event(f.power_levels().set_users(ranks))
                        .set_joined_members_count(2),
                )
                .await;
        }
        let space = room_id!("!space:hs.org");
        let f = EventFactory::new().room(space).sender(&me);
        let mut builder = JoinedRoomBuilder::new(space)
            .add_state_event(f.create(&me, RoomVersionId::V10).with_space_type())
            .add_state_event(f.member(&me))
            .add_state_event(f.power_levels().set_users([(me.clone(), Int::from(100))]));
        for child in ["!one:hs.org", "!two:hs.org"] {
            let mut event = SpaceChildEventContent::new(Vec::new());
            event.via = vec![OwnedServerName::try_from("hs.org").unwrap()];
            builder = builder.add_state_event(f.event(event).state_key(child));
        }
        server.sync_room(client, builder).await;
    }

    #[tokio::test]
    async fn leaving_a_space_shows_its_rooms_and_where_we_are_the_last_admin() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        leavable(&server, &client).await;
        let shown = preview(&client, room_id!("!space:hs.org")).await.unwrap();
        let rooms: Vec<_> = shown
            .rooms
            .iter()
            .map(|r| (r.room_id.as_str(), r.last_owner, r.is_dm, r.is_space))
            .collect();
        assert_eq!(
            rooms,
            [
                ("!one:hs.org", false, false, false),
                ("!two:hs.org", true, false, false)
            ]
        );
        assert!(shown.space_last_owner);
        assert!(preview(&client, room_id!("!nowhere:hs.org")).await.is_err());
    }

    /// Sync can leave the state of a joined space out: its rooms are asked for, not said to be none.
    #[tokio::test]
    async fn leaving_a_space_that_sync_sent_without_its_state_shows_its_rooms() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        leavable(&server, &client).await;
        let space = room_state::tests::joined_without_state(&server, &client).await;
        server
            .mock_sliding_sync()
            .respond_with(room_state::tests::everything(&client))
            .mount()
            .await;
        let shown = preview(&client, space.room_id()).await.unwrap();
        let rooms: Vec<_> = shown.rooms.iter().map(|r| r.room_id.as_str()).collect();
        assert_eq!(rooms, ["!one:hs.org"]);
    }

    #[tokio::test]
    async fn leaving_goes_on_after_a_failure_and_only_touches_what_was_shown() {
        use wiremock::{
            Mock, ResponseTemplate,
            matchers::{method, path_regex},
        };
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        leavable(&server, &client).await;
        // The room "one" refuses; every other leave works.
        Mock::given(method("POST"))
            .and(path_regex(r"/rooms/[^/]*one[^/]*/leave$"))
            .respond_with(ResponseTemplate::new(500))
            .mount(server.server())
            .await;
        server
            .mock_room_leave()
            .ok(room_id!("!any:hs.org"))
            .mount()
            .await;
        let space = room_id!("!space:hs.org");
        let outsider = RoomId::parse("!outsider:hs.org").unwrap();
        let chosen = [
            RoomId::parse("!two:hs.org").unwrap(),
            RoomId::parse("!one:hs.org").unwrap(),
            outsider.clone(),
        ];
        let failures = leave_chosen(&client, space, &chosen).await.unwrap();
        let failed: Vec<_> = failures
            .iter()
            .map(|f| (f.room_id.as_str(), f.error.as_str()))
            .collect();
        assert_eq!(failed.len(), 2);
        assert!(failed.contains(&("!outsider:hs.org", "That room is not in this space")));
        assert!(failed.iter().any(|(id, _)| *id == "!one:hs.org"));
        let leaves: Vec<String> = server
            .server()
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| r.url.path().ends_with("/leave"))
            .map(|r| r.url.path().to_owned())
            .collect();
        // Both rooms were tried, then the space, which is left although one room failed.
        assert_eq!(leaves.len(), 3);
        assert!(leaves[2].contains("space"));
        assert!(leaves.iter().all(|p| !p.contains("outsider")));
    }

    /// A space of ours (we are admin) listing `!kid:hs.org`, and maybe the kid.
    async fn space_with_child(
        server: &MatrixMockServer,
        client: &Client,
        child_joined: bool,
    ) -> (Room, OwnedRoomId) {
        let me = client.user_id().unwrap().to_owned();
        let space = room_id!("!space:hs.org");
        let kid = room_id!("!kid:hs.org");
        let f = EventFactory::new().room(space).sender(&me);
        let mut listed = SpaceChildEventContent::new(Vec::new());
        listed.via = vec![OwnedServerName::try_from("hs.org").unwrap()];
        let space = server
            .sync_room(
                client,
                JoinedRoomBuilder::new(space)
                    .add_state_event(f.create(&me, RoomVersionId::V10).with_space_type())
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(me.clone(), Int::from(100))]))
                    .add_state_event(f.event(listed).state_key(kid))
                    // Removed before: the event stays, with no `via`.
                    .add_state_event(
                        f.event(SpaceChildEventContent::new(Vec::new()))
                            .state_key(room_id!("!gone:hs.org")),
                    ),
            )
            .await;
        if child_joined {
            let f = EventFactory::new().room(kid).sender(&me);
            server
                .sync_room(
                    client,
                    JoinedRoomBuilder::new(kid)
                        .add_state_event(f.create(&me, RoomVersionId::V10))
                        .add_state_event(f.member(&me))
                        .add_state_event(
                            f.power_levels().set_users([(me.clone(), Int::from(100))]),
                        ),
                )
                .await;
        }
        (space, kid.to_owned())
    }

    async fn requests_to(server: &MatrixMockServer, what: &str) -> Vec<(String, Value)> {
        server
            .server()
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| r.url.path().contains(what))
            .map(|r| {
                (
                    format!("{} {}", r.method, r.url.path()),
                    serde_json::from_slice(&r.body).unwrap_or(Value::Null),
                )
            })
            .collect()
    }

    #[tokio::test]
    async fn removing_a_child_empties_its_space_child_event_and_leaves_nothing() {
        for joined in [true, false] {
            let server = MatrixMockServer::new().await;
            let client = server.client_builder().build().await;
            let (space, kid) = space_with_child(&server, &client, joined).await;
            server
                .mock_room_send_state()
                .ok(event_id!("$1"))
                .mount()
                .await;
            remove_child_in(&client, &space, kid).await.unwrap();

            let sent = requests_to(&server, "/state/").await;
            assert_eq!(sent.len(), 1, "joined: {joined}, {sent:?}");
            assert!(sent[0].0.contains("m.space.child"), "{sent:?}");
            assert!(sent[0].0.contains("kid"), "only that room: {sent:?}");
            assert_eq!(sent[0].1, json!({}));
            assert!(requests_to(&server, "/leave").await.is_empty());
        }
    }

    #[tokio::test]
    async fn removing_a_room_the_space_does_not_list_sends_nothing() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (space, _) = space_with_child(&server, &client, false).await;
        for id in [room_id!("!stranger:hs.org"), room_id!("!gone:hs.org")] {
            remove_child_in(&client, &space, id.to_owned())
                .await
                .unwrap();
        }
        assert!(requests_to(&server, "/state/").await.is_empty());
    }

    #[tokio::test]
    async fn a_removal_the_server_refuses_is_an_error() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (space, kid) = space_with_child(&server, &client, false).await;
        server.mock_room_send_state().error500().mount().await;
        assert!(remove_child_in(&client, &space, kid).await.is_err());
    }

    /// The space lists the room with the room's server in `via`; the room naming
    /// its space is a convenience that may be refused.
    #[tokio::test]
    async fn adding_a_room_names_its_server_and_a_refused_parent_is_fine() {
        use wiremock::{
            Mock, ResponseTemplate,
            matchers::{method, path_regex},
        };
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (space, _) = space_with_child(&server, &client, false).await;
        let me = client.user_id().unwrap().to_owned();
        let new = room_id!("!new:other.org");
        let f = EventFactory::new().room(new).sender(&me);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(new)
                    .add_state_event(f.create(&me, RoomVersionId::V10))
                    .add_state_event(f.member(&me)),
            )
            .await;
        // The parent event (on the new room) is refused; the child event works.
        Mock::given(method("PUT"))
            .and(path_regex(r"/rooms/[^/]*new[^/]*/state/m.space.parent/"))
            .respond_with(
                ResponseTemplate::new(403)
                    .set_body_json(json!({ "errcode": "M_FORBIDDEN", "error": "no" })),
            )
            .mount(server.server())
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$1"))
            .mount()
            .await;

        list_new_room(&client, &space, &room).await.unwrap();
        let child = requests_to(&server, "m.space.child").await;
        assert_eq!(child.len(), 1, "{child:?}");
        assert!(child[0].0.contains("new"), "{child:?}");
        assert_eq!(child[0].1["via"], json!(["other.org"]));
    }

    #[test]
    fn leave_ids_are_each_taken_once_and_a_bad_one_fails_the_lot() {
        let list = |ids: &[&str]| room_id_list(ids.iter().map(|s| s.to_string()).collect());
        let ok = list(&["!a:hs.org", "!b:hs.org", "!a:hs.org"]).unwrap();
        assert_eq!(ok, [room_id!("!a:hs.org"), room_id!("!b:hs.org")]);
        assert!(list(&["!a:hs.org", "not a room id"]).is_err());
        assert!(list(&[]).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_duplicate_is_left_once() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        leavable(&server, &client).await;
        server
            .mock_room_leave()
            .ok(room_id!("!any:hs.org"))
            .mount()
            .await;
        let ids = room_id_list(vec!["!one:hs.org".into(), "!one:hs.org".into()]).unwrap();
        let failures = leave_chosen(&client, room_id!("!space:hs.org"), &ids)
            .await
            .unwrap();
        assert!(failures.is_empty(), "{failures:?}");
        // The room once, then the space.
        assert_eq!(requests_to(&server, "/leave").await.len(), 2);
    }
}
