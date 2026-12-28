//! Sticker packs ("image packs") and sending stickers.
//!
//! Packs come from, in this order:
//! 1. the user's own pack (`m.image_pack` account data, or the older
//!    `im.ponies.user_emotes`);
//! 2. what `matrix_sdk_ui::image_packs` finds: packs enabled everywhere, the
//!    room's packs and its spaces' packs (`m.room.image_pack` state);
//! 3. the same from the older, still widespread MSC2545 event types
//!    (`im.ponies.emote_rooms` and `im.ponies.room_emotes`).
//!
//! Both generations share the same content shape.

use matrix_sdk::{
    Client, Room, RoomState,
    ruma::{
        OwnedMxcUri, RoomId,
        events::{
            GlobalAccountDataEventType,
            room::{
                MediaSource,
                image_pack::{ImagePackImage, PackUsage, RoomImagePackEventContent},
            },
            sticker::StickerEventContent,
        },
    },
};
use matrix_sdk_ui::{image_packs::available_image_packs, spaces::SpaceService};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::{
    auth::AppState,
    pack_store,
    rooms::{ChatState, timeline_in},
};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const LEGACY_ROOM_PACK: &str = pack_store::LEGACY_PACK;
const LEGACY_ENABLED_ROOMS: &str = pack_store::LEGACY_ENABLED;
const USER_PACK: &str = "m.image_pack";
const LEGACY_USER_PACK: &str = "im.ponies.user_emotes";

struct Pack {
    id: String,
    name: String,
    avatar: Option<OwnedMxcUri>,
    content: RoomImagePackEventContent,
}

impl Pack {
    fn has_stickers(&self) -> bool {
        let usage = &self.content.pack.usage;
        !self.content.images.is_empty() && (usage.is_empty() || usage.contains(&PackUsage::Sticker))
    }
}

#[derive(Serialize)]
pub struct StickerView {
    shortcode: String,
    body: String,
    /// JSON `MediaSource`, for the `media://` protocol.
    src: String,
    mime: Option<String>,
    width: Option<u64>,
    height: Option<u64>,
}

#[derive(Serialize)]
pub struct PackView {
    id: String,
    name: String,
    avatar: Option<String>,
    stickers: Vec<StickerView>,
}

fn source_json(url: &OwnedMxcUri) -> String {
    serde_json::to_string(&MediaSource::Plain(url.clone())).unwrap_or_default()
}

fn pack_view(pack: &Pack) -> PackView {
    let stickers = pack
        .content
        .images
        .iter()
        .map(|(shortcode, image)| {
            let info = image.info.as_ref();
            StickerView {
                shortcode: shortcode.clone(),
                body: image.body.clone().unwrap_or_else(|| shortcode.clone()),
                src: source_json(&image.url),
                mime: info.and_then(|i| i.mimetype.clone()),
                width: info.and_then(|i| i.width).map(u64::from),
                height: info.and_then(|i| i.height).map(u64::from),
            }
        })
        .collect();
    PackView {
        id: pack.id.clone(),
        name: pack.name.clone(),
        avatar: pack.avatar.as_ref().map(source_json),
        stickers,
    }
}

fn parse_content(content: Value) -> Option<RoomImagePackEventContent> {
    serde_json::from_value(content).ok()
}

/// A pack from a room's state, with the room's name and avatar as fallbacks.
fn room_pack(room: &Room, state_key: &str, content: RoomImagePackEventContent) -> Pack {
    let fallback = room.name().unwrap_or_else(|| room.room_id().to_string());
    let name = match (content.pack.display_name.clone(), state_key) {
        (Some(name), _) => name,
        (None, "") => fallback,
        (None, key) => format!("{fallback} ({key})"),
    };
    Pack {
        id: format!("{}|{state_key}", room.room_id()),
        name,
        avatar: content
            .pack
            .avatar_url
            .clone()
            .or_else(|| room.avatar_url()),
        content,
    }
}

/// Older-format packs of a room, with these state keys. Sync doesn't bring
/// this state, so it is read from the server (cached for a few minutes).
async fn legacy_room_packs(client: &Client, room: &Room, state_keys: &[String]) -> Vec<Pack> {
    let mut packs = Vec::new();
    for state_key in state_keys {
        let content =
            pack_store::server_state(client, room.room_id(), LEGACY_ROOM_PACK, state_key).await;
        if let Some(content) = content.and_then(parse_content) {
            packs.push(room_pack(room, state_key, content));
        }
    }
    packs
}

async fn account_content(client: &Client, event_type: &str) -> Option<Value> {
    let raw = client
        .account()
        .account_data_raw(GlobalAccountDataEventType::from(event_type))
        .await
        .ok()??;
    raw.deserialize_as_unchecked::<Value>().ok()
}

async fn all_packs(client: &Client, room: &Room) -> Vec<Pack> {
    let mut packs = Vec::new();

    // 1. The user's own pack.
    for (event_type, label) in [(USER_PACK, "user"), (LEGACY_USER_PACK, "user-legacy")] {
        if let Some(content) = account_content(client, event_type)
            .await
            .and_then(parse_content)
        {
            packs.push(Pack {
                id: label.into(),
                name: content
                    .pack
                    .display_name
                    .clone()
                    .unwrap_or_else(|| "My stickers".into()),
                avatar: content.pack.avatar_url.clone(),
                content,
            });
            break;
        }
    }

    // 2. Stable packs, as the SDK finds them.
    let spaces = SpaceService::new(client.clone()).await;
    match available_image_packs(room, &spaces).await {
        Ok(found) => packs.extend(found.into_iter().map(|pack| {
            let name = pack
                .content
                .pack
                .display_name
                .clone()
                .unwrap_or_else(|| pack.state_key.clone());
            Pack {
                id: format!("{}|{}", pack.room_id, pack.state_key),
                name,
                avatar: pack.content.pack.avatar_url.clone(),
                content: pack.content,
            }
        })),
        Err(e) => tracing::warn!("could not read image packs: {e}"),
    }

    // 3. Older MSC2545 packs: enabled everywhere, then this room's.
    if let Some(enabled) = account_content(client, LEGACY_ENABLED_ROOMS).await
        && let Some(rooms) = enabled["rooms"].as_object()
    {
        for (room_id, keys) in rooms {
            let Some(pack_room) = RoomId::parse(room_id)
                .ok()
                .and_then(|id| client.get_room(&id))
                .filter(|r| r.state() == RoomState::Joined)
            else {
                continue;
            };
            let mut keys: Vec<String> = keys
                .as_object()
                .map(|o| o.keys().cloned().collect())
                .unwrap_or_default();
            keys.sort();
            packs.extend(legacy_room_packs(client, &pack_room, &keys).await);
        }
    }
    // Only the usual empty state key: listing all of a big room's state would
    // be too heavy.
    packs.extend(legacy_room_packs(client, room, &[String::new()]).await);

    // The same pack can come from several places: keep the first one.
    let mut seen = std::collections::HashSet::new();
    packs.retain(|p| p.has_stickers() && seen.insert(p.id.clone()));
    packs
}

async fn client_and_room(auth: &AppState, room_id: &str) -> CmdResult<(Client, Room)> {
    let client = auth.client.lock().await.clone().ok_or("Not signed in")?;
    let room_id = RoomId::parse(room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    Ok((client, room))
}

/// Sticker packs usable in this room.
#[tauri::command]
pub async fn sticker_packs(auth: State<'_, AppState>, room_id: String) -> CmdResult<Vec<PackView>> {
    let (client, room) = client_and_room(&auth, &room_id).await?;
    Ok(all_packs(&client, &room)
        .await
        .iter()
        .map(pack_view)
        .collect())
}

#[derive(Deserialize)]
pub struct StickerRef {
    pack_id: String,
    shortcode: String,
}

/// Send a sticker, looked up again in the room's packs so its full metadata
/// is sent.
#[tauri::command]
pub async fn send_sticker(
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
    room_id: String,
    sticker: StickerRef,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let (client, room) = client_and_room(&auth, &room_id).await?;
    let packs = all_packs(&client, &room).await;
    let image: &ImagePackImage = packs
        .iter()
        .find(|p| p.id == sticker.pack_id)
        .and_then(|p| p.content.images.get(&sticker.shortcode))
        .ok_or("This sticker is no longer available")?;

    let body = image
        .body
        .clone()
        .unwrap_or_else(|| sticker.shortcode.clone());
    let info = image.info.clone().unwrap_or_default();
    let content = StickerEventContent::new(body, info, image.url.clone());
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    timeline.send(content.into()).await.map_err(err)?;
    Ok(())
}
