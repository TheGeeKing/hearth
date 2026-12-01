//! The pack store: browse the sticker/emoji pack rooms gathered in public
//! spaces, preview them, and add or remove them.
//!
//! There is no central index of packs: the community collects pack rooms in
//! spaces (e.g. `#stickers-and-emojis:pixie.town`). Adding a pack joins its
//! room and enables its packs everywhere, through both the stable
//! `m.image_pack.rooms` and the older `im.ponies.emote_rooms` account data,
//! so other clients see it too.

use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use matrix_sdk::{
    Client,
    ruma::{
        OwnedRoomId, OwnedServerName, RoomAliasId, RoomId, RoomOrAliasId, UInt,
        api::client::{
            space::get_hierarchy,
            state::{get_state_event_for_key, get_state_events},
        },
        events::{GlobalAccountDataEventType, StateEventType, room::MediaSource},
        room::RoomType,
        serde::Raw,
    },
};
use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::{AppHandle, State};

use crate::{auth::AppState, settings};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Spaces browsed by default. (`#stickers-and-emojis:pixie.town`, which
/// joinmatrix.org points to, turned out to be invite-only.)
pub const DEFAULT_SPACES: &[&str] = &["#stickers:squirrel.rocks"];
/// The previous default, replaced when found alone in saved settings.
pub const OLD_DEFAULT_SPACES: &[&str] = &["#stickers-and-emojis:pixie.town"];

/// Directory searches used to find pack rooms when the user hasn't typed
/// anything.
const DIRECTORY_TERMS: &[&str] = &["sticker", "emote", "emoji"];
/// Directories searched besides the user's own homeserver's.
const DIRECTORY_SERVERS: &[&str] = &["matrix.org"];

pub const STABLE_PACK: &str = "m.room.image_pack";
pub const LEGACY_PACK: &str = "im.ponies.room_emotes";
pub const STABLE_ENABLED: &str = "m.image_pack.rooms";
pub const LEGACY_ENABLED: &str = "im.ponies.emote_rooms";

/// Pages of 50 rooms fetched per space, at most.
const MAX_HIERARCHY_PAGES: usize = 20;
/// Images returned by a preview.
const PREVIEW_IMAGES: usize = 60;

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

fn source_json(mxc: &str) -> Option<String> {
    let source: MediaSource = serde_json::from_value(json!({ "url": mxc })).ok()?;
    serde_json::to_string(&source).ok()
}

// ---------------------------------------------------------------------------
// Pack state fetched from the server
// ---------------------------------------------------------------------------
//
// Sync only brings the stable `m.room.image_pack` state, so older packs are
// fetched on demand. A short cache keeps the sticker picker quick.

const CACHE_TTL: Duration = Duration::from_secs(10 * 60);

type Cache = Mutex<HashMap<String, (Instant, Option<Value>)>>;

fn cache() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

pub fn clear_cache() {
    cache().lock().unwrap().clear();
}

/// Content of one state event, read from the server (cached). None if the
/// room has no such event or we can't read it.
pub async fn server_state(
    client: &Client,
    room_id: &RoomId,
    event_type: &str,
    state_key: &str,
) -> Option<Value> {
    let key = format!("{room_id}|{event_type}|{state_key}");
    if let Some((at, value)) = cache().lock().unwrap().get(&key)
        && at.elapsed() < CACHE_TTL
    {
        return value.clone();
    }
    let request = get_state_event_for_key::v3::Request::new(
        room_id.to_owned(),
        StateEventType::from(event_type),
        state_key.to_owned(),
    );
    let value = match client.send(request).await {
        Ok(response) => serde_json::from_str(response.event_or_content.get()).ok(),
        Err(_) => None,
    };
    let mut cache = cache().lock().unwrap();
    // Expired entries are only skipped on read: drop them here so packs
    // browsed once don't stay in memory for the whole session.
    cache.retain(|_, (at, _)| at.elapsed() < CACHE_TTL);
    cache.insert(key, (Instant::now(), value.clone()));
    value
}

/// All pack events (stable and older) of a room: `(type, state_key, content)`.
async fn room_packs(client: &Client, room_id: &RoomId) -> CmdResult<Vec<(String, String, Value)>> {
    let request = get_state_events::v3::Request::new(room_id.to_owned());
    let response = client.send(request).await.map_err(err)?;
    Ok(response
        .room_state
        .iter()
        .filter_map(|raw| raw.deserialize_as_unchecked::<Value>().ok())
        .filter_map(|event| {
            let kind = event["type"].as_str()?;
            if kind != STABLE_PACK && kind != LEGACY_PACK {
                return None;
            }
            let images = event["content"]["images"].as_object()?;
            if images.is_empty() {
                return None;
            }
            Some((
                kind.to_owned(),
                event["state_key"].as_str()?.to_owned(),
                event["content"].clone(),
            ))
        })
        .collect())
}

// ---------------------------------------------------------------------------
// Enabled packs (account data)
// ---------------------------------------------------------------------------

async fn enabled_content(client: &Client, event_type: &str) -> CmdResult<Value> {
    let raw = client
        .account()
        .fetch_account_data(GlobalAccountDataEventType::from(event_type))
        .await
        .map_err(err)?;
    Ok(raw
        .and_then(|r| r.deserialize_as_unchecked::<Value>().ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({})))
}

/// Room IDs enabled in either generation of the account data.
async fn enabled_rooms(client: &Client) -> CmdResult<Vec<String>> {
    let mut rooms = Vec::new();
    for event_type in [STABLE_ENABLED, LEGACY_ENABLED] {
        if let Some(map) = enabled_content(client, event_type).await?["rooms"].as_object() {
            rooms.extend(map.keys().cloned());
        }
    }
    Ok(rooms)
}

async fn update_enabled(
    client: &Client,
    event_type: &str,
    change: impl FnOnce(&mut Map<String, Value>),
) -> CmdResult<()> {
    let mut content = enabled_content(client, event_type).await?;
    if !content["rooms"].is_object() {
        content["rooms"] = json!({});
    }
    change(
        content["rooms"]
            .as_object_mut()
            .expect("rooms is an object"),
    );
    let raw = Raw::new(&content).map_err(err)?.cast_unchecked();
    client
        .account()
        .set_account_data_raw(GlobalAccountDataEventType::from(event_type), raw)
        .await
        .map_err(err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct StorePack {
    room_id: String,
    alias: Option<String>,
    name: String,
    topic: Option<String>,
    avatar: Option<String>,
    members: u64,
    /// Non-members can read it: a preview is possible.
    world_readable: bool,
    /// Servers to join through.
    via: Vec<String>,
    /// A space found in the directory: it can be added as a source.
    is_space: bool,
    joined: bool,
    enabled: bool,
}

#[derive(Serialize)]
pub struct StoreSection {
    space: String,
    name: String,
    error: Option<String>,
    /// The server only lists the space's rooms to its members.
    needs_join: bool,
    packs: Vec<StorePack>,
}

async fn resolve(client: &Client, target: &str) -> CmdResult<(OwnedRoomId, Vec<OwnedServerName>)> {
    if target.starts_with('#') {
        let alias =
            RoomAliasId::parse(target).map_err(|_| format!("“{target}” isn't a valid address"))?;
        let response = client
            .resolve_room_alias(&alias)
            .await
            .map_err(|_| format!("Couldn't find {target}"))?;
        Ok((response.room_id, response.servers))
    } else {
        let room_id =
            RoomId::parse(target).map_err(|_| format!("“{target}” isn't a valid room"))?;
        let via = room_id
            .server_name()
            .map(|s| vec![s.to_owned()])
            .unwrap_or_default();
        Ok((room_id, via))
    }
}

async fn browse_space(client: &Client, space: &str, enabled: &[String]) -> CmdResult<StoreSection> {
    let (space_id, space_via) = resolve(client, space).await?;
    let is_member = client
        .get_room(&space_id)
        .is_some_and(|r| r.state() == matrix_sdk::RoomState::Joined);
    let mut name = space.to_owned();
    let mut packs = Vec::new();
    let mut from = None;

    for _ in 0..MAX_HIERARCHY_PAGES {
        let mut request = get_hierarchy::v1::Request::new(space_id.clone());
        request.from = from.take();
        request.limit = Some(UInt::from(50u32));
        let response = match client.send(request).await {
            Ok(response) => response,
            // Many servers (matrix.org among them) only list a space's rooms
            // to its members.
            Err(_) if !is_member => {
                return Ok(StoreSection {
                    space: space.to_owned(),
                    name,
                    error: None,
                    needs_join: true,
                    packs,
                });
            }
            Err(e) => return Err(format!("Couldn't list {space}: {e}")),
        };

        for chunk in response.rooms {
            let summary = chunk.summary;
            if summary.room_id == space_id {
                name = summary.name.clone().unwrap_or(name);
                continue;
            }
            if summary.room_type == Some(RoomType::Space) {
                continue;
            }
            let room_id = summary.room_id.to_string();
            // The room's own server first, then the space's.
            let mut via: Vec<String> = summary
                .room_id
                .server_name()
                .map(|s| vec![s.to_string()])
                .unwrap_or_default();
            for server in &space_via {
                let server = server.to_string();
                if !via.contains(&server) {
                    via.push(server);
                }
            }
            packs.push(StorePack {
                joined: client
                    .get_room(&summary.room_id)
                    .is_some_and(|r| r.state() == matrix_sdk::RoomState::Joined),
                enabled: enabled.contains(&room_id),
                alias: summary.canonical_alias.map(|a| a.to_string()),
                name: summary.name.clone().unwrap_or_else(|| room_id.clone()),
                topic: summary.topic,
                avatar: summary.avatar_url.and_then(|u| source_json(u.as_str())),
                members: u64::from(summary.num_joined_members),
                world_readable: summary.world_readable,
                is_space: false,
                via,
                room_id,
            });
        }
        match response.next_batch {
            Some(next) => from = Some(next),
            None => break,
        }
    }
    packs.sort_by_key(|p| p.name.to_lowercase());
    Ok(StoreSection {
        space: space.to_owned(),
        name,
        error: None,
        needs_join: false,
        packs,
    })
}

/// List the pack rooms of the saved spaces.
#[tauri::command]
pub async fn browse_pack_store(
    app: AppHandle,
    auth: State<'_, AppState>,
) -> CmdResult<Vec<StoreSection>> {
    let client = current_client(&auth).await?;
    let enabled = enabled_rooms(&client).await?;
    let mut sections = Vec::new();
    for space in settings::load(&app).pack_spaces {
        sections.push(match browse_space(&client, &space, &enabled).await {
            Ok(section) => section,
            Err(e) => StoreSection {
                name: space.clone(),
                space,
                error: Some(e),
                needs_join: false,
                packs: Vec::new(),
            },
        });
    }
    Ok(sections)
}

/// Join a source space, so its server lets us list its rooms. Only the
/// space itself is joined, not its pack rooms.
#[tauri::command]
pub async fn join_pack_space(auth: State<'_, AppState>, space: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let (space_id, via) = resolve(&client, &space).await?;
    let target = <&RoomOrAliasId>::from(space_id.as_ref() as &RoomId);
    client
        .join_room_by_id_or_alias(target, &via)
        .await
        .map_err(|e| {
            let text = e.to_string();
            if text.contains("not invited") || text.contains("M_FORBIDDEN") {
                format!("{space} is invite-only, so it can't be browsed. Remove it under Sources.")
            } else {
                format!("Couldn't join {space}: {text}")
            }
        })?;
    Ok(())
}

/// Search public room directories for pack rooms (and spaces of packs).
/// An empty query searches for the usual words.
#[tauri::command]
pub async fn search_pack_directory(
    auth: State<'_, AppState>,
    query: String,
) -> CmdResult<StoreSection> {
    use matrix_sdk::ruma::{
        api::client::directory::get_public_rooms_filtered, directory::Filter, room::JoinRuleKind,
    };

    let client = current_client(&auth).await?;
    let enabled = enabled_rooms(&client).await?;
    let query = query.trim();
    let terms: Vec<&str> = if query.is_empty() {
        DIRECTORY_TERMS.to_vec()
    } else {
        vec![query]
    };

    let own = client.user_id().map(|u| u.server_name().to_owned());
    let mut servers: Vec<Option<OwnedServerName>> = vec![None];
    for s in DIRECTORY_SERVERS {
        let name: OwnedServerName = (*s).try_into().map_err(err)?;
        if own.as_ref() != Some(&name) {
            servers.push(Some(name));
        }
    }

    let mut packs: Vec<StorePack> = Vec::new();
    let mut failures = Vec::new();
    for server in &servers {
        for term in &terms {
            let mut filter = Filter::new();
            filter.generic_search_term = Some((*term).to_owned());
            let mut request = get_public_rooms_filtered::v3::Request::new();
            request.filter = filter;
            request.limit = Some(UInt::from(50u32));
            request.server = server.clone();
            let response = match client.public_rooms_filtered(request).await {
                Ok(r) => r,
                Err(e) => {
                    failures.push(e.to_string());
                    continue;
                }
            };
            for chunk in response.chunk {
                if chunk.join_rule != JoinRuleKind::Public
                    || packs.iter().any(|p| p.room_id == chunk.room_id.as_str())
                {
                    continue;
                }
                let room_id = chunk.room_id.to_string();
                let mut via: Vec<String> = chunk
                    .room_id
                    .server_name()
                    .map(|s| vec![s.to_string()])
                    .unwrap_or_default();
                let directory = server.as_ref().or(own.as_ref()).map(|s| s.to_string());
                if let Some(s) = directory
                    && !via.contains(&s)
                {
                    via.push(s);
                }
                packs.push(StorePack {
                    joined: client
                        .get_room(&chunk.room_id)
                        .is_some_and(|r| r.state() == matrix_sdk::RoomState::Joined),
                    enabled: enabled.contains(&room_id),
                    alias: chunk.canonical_alias.map(|a| a.to_string()),
                    name: chunk.name.unwrap_or_else(|| room_id.clone()),
                    topic: chunk.topic,
                    avatar: chunk.avatar_url.and_then(|u| source_json(u.as_str())),
                    members: u64::from(chunk.num_joined_members),
                    world_readable: chunk.world_readable,
                    is_space: chunk.room_type == Some(RoomType::Space),
                    via,
                    room_id,
                });
            }
        }
    }
    // Spaces (collections of packs) first, then by popularity.
    packs.sort_by(|a, b| b.is_space.cmp(&a.is_space).then(b.members.cmp(&a.members)));
    Ok(StoreSection {
        space: String::new(),
        name: "Room directory".into(),
        error: (packs.is_empty() && !failures.is_empty())
            .then(|| format!("Couldn't search the directory: {}", failures[0])),
        needs_join: false,
        packs,
    })
}

/// Replace the list of spaces the store browses.
#[tauri::command]
pub fn set_pack_spaces(app: AppHandle, spaces: Vec<String>) -> CmdResult<Vec<String>> {
    let mut settings = settings::load(&app);
    let mut cleaned: Vec<String> = Vec::new();
    for space in spaces.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !space.starts_with('#') && !space.starts_with('!') {
            return Err(format!("“{space}” should look like #name:server"));
        }
        if !cleaned.iter().any(|s| s == space) {
            cleaned.push(space.to_owned());
        }
    }
    settings.pack_spaces = cleaned;
    settings::save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(settings.pack_spaces)
}

#[tauri::command]
pub fn get_pack_spaces(app: AppHandle) -> Vec<String> {
    settings::load(&app).pack_spaces
}

// ---------------------------------------------------------------------------
// Preview, add, remove
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct PreviewImage {
    src: String,
    body: String,
    mime: Option<String>,
}

#[derive(Serialize)]
pub struct PackPreview {
    /// Pack names inside the room.
    packs: Vec<String>,
    total: usize,
    images: Vec<PreviewImage>,
}

/// The pack's images. Only works for rooms that non-members can read, or
/// that we've joined.
#[tauri::command]
pub async fn preview_pack(auth: State<'_, AppState>, room_id: String) -> CmdResult<PackPreview> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let packs = room_packs(&client, &room_id)
        .await
        .map_err(|_| "This pack can't be previewed before adding it".to_owned())?;
    if packs.is_empty() {
        return Err("This room has no sticker or emoji pack".into());
    }
    let mut preview = PackPreview {
        packs: Vec::new(),
        total: 0,
        images: Vec::new(),
    };
    for (_, state_key, content) in &packs {
        preview.packs.push(
            content["pack"]["display_name"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| state_key.clone()),
        );
        let images = content["images"].as_object().into_iter().flatten();
        for (shortcode, image) in images {
            preview.total += 1;
            if preview.images.len() >= PREVIEW_IMAGES {
                continue;
            }
            let Some(src) = image["url"].as_str().and_then(source_json) else {
                continue;
            };
            preview.images.push(PreviewImage {
                src,
                body: image["body"].as_str().unwrap_or(shortcode).to_owned(),
                mime: image["info"]["mimetype"].as_str().map(str::to_owned),
            });
        }
    }
    Ok(preview)
}

/// Join the pack's room and enable its packs in every room.
#[tauri::command]
pub async fn add_pack(
    auth: State<'_, AppState>,
    room_id: String,
    via: Vec<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let via: Vec<OwnedServerName> = via
        .iter()
        .filter_map(|s| s.as_str().try_into().ok())
        .collect();

    let already_joined = client
        .get_room(&room_id)
        .is_some_and(|r| r.state() == matrix_sdk::RoomState::Joined);
    if !already_joined {
        let target = <&RoomOrAliasId>::from(room_id.as_ref() as &RoomId);
        client
            .join_room_by_id_or_alias(target, &via)
            .await
            .map_err(|e| format!("Couldn't join the pack's room: {e}"))?;
    }

    let packs = room_packs(&client, &room_id).await?;
    if packs.is_empty() {
        if !already_joined && let Some(room) = client.get_room(&room_id) {
            let _ = room.leave().await;
        }
        return Err("This room has no sticker or emoji pack".into());
    }

    for (event_type, enabled_type) in [(STABLE_PACK, STABLE_ENABLED), (LEGACY_PACK, LEGACY_ENABLED)]
    {
        let keys: Vec<&str> = packs
            .iter()
            .filter(|(kind, _, _)| kind == event_type)
            .map(|(_, key, _)| key.as_str())
            .collect();
        if keys.is_empty() {
            continue;
        }
        update_enabled(&client, enabled_type, |rooms| {
            let entry = rooms
                .entry(room_id.to_string())
                .or_insert_with(|| json!({}));
            if !entry.is_object() {
                *entry = json!({});
            }
            let entry = entry.as_object_mut().expect("object");
            for key in keys {
                entry.entry(key.to_owned()).or_insert_with(|| json!({}));
            }
        })
        .await?;
    }
    clear_cache();
    Ok(())
}

/// Stop using a pack everywhere, and optionally leave its room.
#[tauri::command]
pub async fn remove_pack(auth: State<'_, AppState>, room_id: String, leave: bool) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    for enabled_type in [STABLE_ENABLED, LEGACY_ENABLED] {
        let content = enabled_content(&client, enabled_type).await?;
        if content["rooms"].get(&room_id).is_some() {
            update_enabled(&client, enabled_type, |rooms| {
                rooms.remove(&room_id);
            })
            .await?;
        }
    }
    if leave {
        let id = RoomId::parse(&room_id).map_err(err)?;
        if let Some(room) = client.get_room(&id) {
            room.leave().await.map_err(err)?;
        }
    }
    clear_cache();
    Ok(())
}
