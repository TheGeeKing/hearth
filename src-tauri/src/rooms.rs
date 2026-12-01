//! Sync, room list and room timelines.
//!
//! Updates flow to the frontend as Tauri events:
//! - `room-list`: `Vec<ListDiff<RoomSummary>>`
//! - `timeline`: `{ room_id, diffs: Vec<ListDiff<TimelineItemView>> }`

use std::sync::Arc;

use futures_util::{StreamExt, pin_mut};
use matrix_sdk::{
    Room, RoomState,
    room::edit::EditedContent,
    ruma::{
        EventId, OwnedRoomId, RoomId,
        api::client::receipt::create_receipt::v3::ReceiptType,
        events::room::message::{
            MessageType, RoomMessageEventContent, RoomMessageEventContentWithoutRelation,
        },
    },
};
use matrix_sdk_ui::{
    room_list_service::{RoomListService, filters::new_filter_non_left},
    sync_service::SyncService,
    timeline::{RoomExt, Timeline, TimelineEventItemId},
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State, async_runtime::JoinHandle};
use tokio::sync::Mutex;

use crate::{
    auth::AppState,
    diff::ListDiff,
    timeline_view::{TimelineItemView, timeline_item_view},
};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Rooms are loaded in one big page: the room list itself is cheap.
const ROOM_LIST_PAGE_SIZE: usize = 10_000;
/// Events requested per back-pagination ("load older messages").
const PAGINATION_BATCH: u16 = 40;

struct SyncHandle {
    service: Arc<SyncService>,
    room_list_task: JoinHandle<()>,
}

struct OpenRoom {
    room_id: OwnedRoomId,
    timeline: Arc<Timeline>,
    task: JoinHandle<()>,
}

/// Running sync and the room currently shown in the UI.
#[derive(Default)]
pub struct ChatState {
    sync: Mutex<Option<SyncHandle>>,
    open: Mutex<Option<OpenRoom>>,
}

impl ChatState {
    /// Stop everything (used on sign-out).
    pub async fn shutdown(&self) {
        if let Some(open) = self.open.lock().await.take() {
            open.task.abort();
        }
        if let Some(sync) = self.sync.lock().await.take() {
            sync.room_list_task.abort();
            sync.service.stop().await;
        }
    }
}

// ---------------------------------------------------------------------------
// Views sent to the frontend
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct RoomSummary {
    room_id: String,
    name: String,
    is_dm: bool,
    is_invite: bool,
    unread_messages: u64,
    unread_notifications: u64,
    unread_mentions: u64,
    marked_unread: bool,
    /// Milliseconds since the Unix epoch.
    last_activity: Option<u64>,
}

impl RoomSummary {
    fn from_room(room: &Room) -> Self {
        let name = room
            .cached_display_name()
            .map(|n| n.to_string())
            .or_else(|| room.name())
            .unwrap_or_else(|| room.room_id().to_string());
        Self {
            room_id: room.room_id().to_string(),
            name,
            is_dm: room.direct_targets_length() > 0,
            is_invite: room.state() == RoomState::Invited,
            unread_messages: room.num_unread_messages(),
            unread_notifications: room.num_unread_notifications(),
            unread_mentions: room.num_unread_mentions(),
            marked_unread: room.is_marked_unread(),
            last_activity: room.latest_event_timestamp().map(|ts| u64::from(ts.0)),
        }
    }
}

#[derive(Serialize, Clone)]
struct TimelineUpdate<'a> {
    room_id: &'a str,
    diffs: &'a [ListDiff<TimelineItemView>],
}

// ---------------------------------------------------------------------------
// Background tasks
// ---------------------------------------------------------------------------

async fn room_list_task(app: AppHandle, rooms: Arc<RoomListService>) {
    let room_list = match rooms.all_rooms().await {
        Ok(list) => list,
        Err(e) => {
            tracing::error!("could not load the room list: {e}");
            return;
        }
    };
    let (stream, controller) = room_list.entries_with_dynamic_adapters(ROOM_LIST_PAGE_SIZE);
    controller.set_filter(Box::new(new_filter_non_left()));
    pin_mut!(stream);

    while let Some(diffs) = stream.next().await {
        let diffs: Vec<_> = diffs
            .into_iter()
            .map(|d| ListDiff::map(d, |item| RoomSummary::from_room(&item)))
            .collect();
        let _ = app.emit("room-list", &diffs);
    }
}

async fn timeline_task(app: AppHandle, room_id: OwnedRoomId, timeline: Arc<Timeline>) {
    let (items, stream) = timeline.subscribe().await;
    let room_id = room_id.to_string();
    let me = timeline.room().own_user_id().to_owned();

    let initial = [ListDiff::Reset {
        values: items.iter().map(|i| timeline_item_view(i, &me)).collect(),
    }];
    let _ = app.emit(
        "timeline",
        TimelineUpdate {
            room_id: &room_id,
            diffs: &initial,
        },
    );

    pin_mut!(stream);
    while let Some(diffs) = stream.next().await {
        let diffs: Vec<_> = diffs
            .into_iter()
            .map(|d| ListDiff::map(d, |i| timeline_item_view(&i, &me)))
            .collect();
        let _ = app.emit(
            "timeline",
            TimelineUpdate {
                room_id: &room_id,
                diffs: &diffs,
            },
        );
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async fn current_client(auth: &AppState) -> CmdResult<matrix_sdk::Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

/// Timeline of the open room, if it is `room_id`.
async fn open_timeline(chat: &ChatState, room_id: &str) -> CmdResult<Arc<Timeline>> {
    match chat.open.lock().await.as_ref() {
        Some(open) if open.room_id.as_str() == room_id => Ok(open.timeline.clone()),
        _ => Err("This room is not open".into()),
    }
}

/// Start syncing (if needed) and (re)send the full room list to the UI.
#[tauri::command]
pub async fn start_sync(
    app: AppHandle,
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let mut sync = chat.sync.lock().await;

    let service = match sync.take() {
        // Already syncing (e.g. the UI reloaded): restart only the room-list
        // stream, whose first update is a full `Reset`.
        Some(handle) => {
            handle.room_list_task.abort();
            handle.service
        }
        None => {
            let service = Arc::new(SyncService::builder(client).build().await.map_err(err)?);
            service.start().await;
            service
        }
    };

    let task = tauri::async_runtime::spawn(room_list_task(app, service.room_list_service()));
    *sync = Some(SyncHandle {
        service,
        room_list_task: task,
    });
    Ok(())
}

/// Show a room: subscribe to its timeline and load recent history.
#[tauri::command]
pub async fn open_room(
    app: AppHandle,
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
    room_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;

    // Ask sliding sync for this room's full, live timeline.
    if let Some(sync) = chat.sync.lock().await.as_ref() {
        sync.service
            .room_list_service()
            .set_room_subscriptions(&[&room_id])
            .await;
    }

    let timeline = Arc::new(room.timeline().await.map_err(err)?);
    {
        let mut open = chat.open.lock().await;
        if let Some(previous) = open.take() {
            previous.task.abort();
        }
        let task =
            tauri::async_runtime::spawn(timeline_task(app, room_id.clone(), timeline.clone()));
        *open = Some(OpenRoom {
            room_id,
            timeline: timeline.clone(),
            task,
        });
    }

    tauri::async_runtime::spawn(async move {
        if let Err(e) = timeline.paginate_backwards(PAGINATION_BATCH).await {
            tracing::warn!("initial pagination failed: {e}");
        }
        if let Err(e) = timeline.mark_as_read(ReceiptType::Read).await {
            tracing::warn!("could not send read receipt: {e}");
        }
    });
    Ok(())
}

/// Load older messages. Returns true when the start of the room is reached.
#[tauri::command]
pub async fn paginate_back(chat: State<'_, ChatState>, room_id: String) -> CmdResult<bool> {
    let timeline = open_timeline(&chat, &room_id).await?;
    timeline
        .paginate_backwards(PAGINATION_BATCH)
        .await
        .map_err(err)
}

/// Send a text message (Markdown is converted to formatted text), optionally
/// as a reply to the event `reply_to`.
#[tauri::command]
pub async fn send_message(
    chat: State<'_, ChatState>,
    room_id: String,
    body: String,
    reply_to: Option<String>,
) -> CmdResult<()> {
    let body = body.trim();
    if body.is_empty() {
        return Ok(());
    }
    let timeline = open_timeline(&chat, &room_id).await?;
    match reply_to {
        Some(event_id) => {
            let event_id = EventId::parse(&event_id).map_err(err)?;
            let content =
                RoomMessageEventContentWithoutRelation::new(MessageType::text_markdown(body));
            timeline.send_reply(content, event_id).await.map_err(err)?;
        }
        None => {
            timeline
                .send(RoomMessageEventContent::text_markdown(body).into())
                .await
                .map_err(err)?;
        }
    }
    Ok(())
}

/// `item_ref` from the view: an event ID (`$...`), or a transaction ID for a
/// local echo that hasn't been sent yet.
fn item_id(item_ref: &str) -> CmdResult<TimelineEventItemId> {
    if item_ref.starts_with('$') {
        Ok(TimelineEventItemId::EventId(
            EventId::parse(item_ref).map_err(err)?,
        ))
    } else {
        Ok(TimelineEventItemId::TransactionId(item_ref.into()))
    }
}

/// Replace the text of one of our messages.
#[tauri::command]
pub async fn edit_message(
    chat: State<'_, ChatState>,
    room_id: String,
    item_ref: String,
    body: String,
) -> CmdResult<()> {
    let body = body.trim();
    if body.is_empty() {
        return Err("A message can't be empty".into());
    }
    let timeline = open_timeline(&chat, &room_id).await?;
    let content = RoomMessageEventContentWithoutRelation::new(MessageType::text_markdown(body));
    timeline
        .edit(&item_id(&item_ref)?, EditedContent::RoomMessage(content))
        .await
        .map_err(err)
}

/// Delete (redact) a message, or cancel it if it hasn't been sent yet.
#[tauri::command]
pub async fn delete_message(
    chat: State<'_, ChatState>,
    room_id: String,
    item_ref: String,
) -> CmdResult<()> {
    let timeline = open_timeline(&chat, &room_id).await?;
    timeline
        .redact(&item_id(&item_ref)?, None)
        .await
        .map_err(err)
}

/// Add our reaction with this key, or remove it if already there.
#[tauri::command]
pub async fn toggle_reaction(
    chat: State<'_, ChatState>,
    room_id: String,
    item_ref: String,
    key: String,
) -> CmdResult<()> {
    let timeline = open_timeline(&chat, &room_id).await?;
    timeline
        .toggle_reaction(&item_id(&item_ref)?, &key)
        .await
        .map_err(err)?;
    Ok(())
}

pub(crate) async fn timeline_for(chat: &ChatState, room_id: &str) -> CmdResult<Arc<Timeline>> {
    open_timeline(chat, room_id).await
}

/// Mark the open room as read up to its latest event.
#[tauri::command]
pub async fn mark_read(chat: State<'_, ChatState>, room_id: String) -> CmdResult<()> {
    let timeline = open_timeline(&chat, &room_id).await?;
    timeline
        .mark_as_read(ReceiptType::Read)
        .await
        .map_err(err)?;
    Ok(())
}
