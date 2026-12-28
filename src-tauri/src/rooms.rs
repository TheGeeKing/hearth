//! Sync, room list and room timelines.
//!
//! Updates flow to the frontend as Tauri events:
//! - `room-list`: `Vec<ListDiff<RoomSummary>>`
//! - `timeline`: `{ room_id, diffs: Vec<ListDiff<TimelineItemView>> }`
//! - `thread-timeline`: the same for the open thread, with its `thread_id`

use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};

use futures_util::{StreamExt, pin_mut};
use matrix_sdk::{
    Room, RoomState,
    room::{
        Receipts,
        edit::EditedContent,
        reply::{EnforceThread, Reply},
    },
    ruma::{
        EventId, OwnedEventId, OwnedRoomId, OwnedUserId, RoomId, UserId,
        events::{
            Mentions,
            room::message::{
                AddMentions, FormattedBody, MessageType, ReplyWithinThread,
                RoomMessageEventContent, RoomMessageEventContentWithoutRelation,
                TextMessageEventContent,
            },
        },
        events::{
            MessageLikeEventType, StateEventType, SyncStateEvent,
            room::power_levels::RoomPowerLevels, space::child::SpaceChildEventContent,
        },
    },
};
use matrix_sdk_ui::{
    room_list_service::{RoomListService, filters::new_filter_non_left},
    sync_service::SyncService,
    timeline::{
        EncryptedMessage, MsgLikeKind, RoomExt, Timeline, TimelineEventItemId, TimelineFocus,
        TimelineItemContent,
    },
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State, async_runtime::JoinHandle};
use tokio::sync::Mutex;

use crate::{
    auth::AppState,
    diff::ListDiff,
    room_names::{FormerMember, RoomLabel, UNNAMED_ROOM, room_label},
    threads,
    timeline_view::{TimelineItemView, reply_needing_details, timeline_item_view},
};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Rooms are loaded in one big page: the room list itself is cheap.
const ROOM_LIST_PAGE_SIZE: usize = 10_000;
/// Events requested per back-pagination ("load older messages").
const PAGINATION_BATCH: u16 = 40;
/// Pause between dropping a room's timeline and reopening it, so the event
/// cache can unload the older events first (see `open_room`).
const EVENT_CACHE_SHRINK_DELAY: std::time::Duration = std::time::Duration::from_millis(100);

struct SyncHandle {
    service: Arc<SyncService>,
    room_list_task: JoinHandle<()>,
}

struct OpenRoom {
    room_id: OwnedRoomId,
    timeline: Arc<Timeline>,
    task: JoinHandle<()>,
    /// Watches who is typing in the room.
    typing_task: JoinHandle<()>,
}

/// The thread panel of the open room.
struct OpenThread {
    room_id: OwnedRoomId,
    thread_id: OwnedEventId,
    timeline: Arc<Timeline>,
    task: JoinHandle<()>,
    /// Loads the thread back to its root.
    loader: JoinHandle<()>,
}

/// Running sync and the room currently shown in the UI.
#[derive(Default)]
pub struct ChatState {
    sync: Mutex<Option<SyncHandle>>,
    open: Mutex<Option<OpenRoom>>,
    thread: Mutex<Option<OpenThread>>,
    /// Held while a thread is being opened, like `open_gate` for rooms.
    thread_gate: Mutex<()>,
    /// Changes each time a thread is opened or closed, so that an opening that
    /// was overtaken meanwhile gives up.
    thread_turn: AtomicU64,
    /// The old messages shown over the live ones, if any.
    pub(crate) focused: crate::focused::Focused,
    /// Held while a room is being opened, so quick room switches run one
    /// after the other instead of interleaving.
    open_gate: Mutex<()>,
    /// The room the UI asked for last.
    wanted: std::sync::Mutex<Option<OwnedRoomId>>,
}

impl ChatState {
    /// Whether this room's timeline is the one open in the UI.
    pub async fn is_open(&self, room_id: &RoomId) -> bool {
        self.open
            .lock()
            .await
            .as_ref()
            .is_some_and(|open| open.room_id == room_id)
    }

    /// Stop everything (used on sign-out).
    pub async fn shutdown(&self) {
        close_thread_inner(self).await;
        self.focused.shutdown().await;
        if let Some(open) = self.open.lock().await.take() {
            open.task.abort();
            open.typing_task.abort();
        }
        self.stop_sync().await;
    }

    /// Stop only the sync: what is on screen stays.
    pub async fn stop_sync(&self) {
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
    /// Nobody else is in the room. `name` is then who it was with, if known.
    is_empty: bool,
    is_dm: bool,
    /// For a DM with a single other person: their user ID. It stays set after
    /// they leave.
    dm_user: Option<String>,
    /// For an empty room that isn't marked as a DM: the one person it was with.
    former_user: Option<String>,
    is_invite: bool,
    /// We asked to join and nobody has answered yet.
    is_knocked: bool,
    /// Spaces aren't chat rooms: the room list hides them.
    is_space: bool,
    /// A video room (Element Call, MSC3417 `org.matrix.msc3417.call`): its call
    /// is always open.
    is_video_room: bool,
    /// Messages are end-to-end encrypted. Unknown counts as encrypted: the
    /// frontend uses this to avoid leaking what the room says.
    encrypted: bool,
    /// `encrypted` is certain. A lock may only show when both are true.
    encryption_known: bool,
    /// The room topic, `None` when there is none or it is blank.
    topic: Option<String>,
    /// People in the room (joined only, invited ones left out).
    member_count: u64,
    unread_messages: u64,
    unread_notifications: u64,
    unread_mentions: u64,
    marked_unread: bool,
    /// Tagged `m.favourite` / `m.lowpriority`; a room has at most one.
    favourite: bool,
    low_priority: bool,
    /// Milliseconds since the Unix epoch.
    last_activity: Option<u64>,
    /// JSON-encoded `MediaSource` of the room avatar, for `media://`.
    avatar: Option<String>,
    /// For spaces: the room IDs listed in its `m.space.child` state.
    children: Vec<String>,
    /// The addresses the room goes by (`#name:server`), the main one first.
    aliases: Vec<String>,
}

impl RoomSummary {
    async fn from_room(room: &Room) -> Self {
        let label = room_label(room).await.unwrap_or_else(|| RoomLabel {
            name: UNNAMED_ROOM.to_owned(),
            is_empty: false,
            former: None,
        });
        let dm_user = dm_user(room).await;
        let avatar = avatar_url(room, dm_user.as_deref(), label.former.as_ref())
            .await
            .and_then(|url| crate::media::plain_source(&url));
        let (encrypted, encryption_known) = encryption_flags(&room.encryption_state());
        Self {
            room_id: room.room_id().to_string(),
            is_dm: room.direct_targets_length() > 0,
            former_user: match (&dm_user, &label.former) {
                (None, Some(former)) => Some(former.user_id.to_string()),
                _ => None,
            },
            dm_user: dm_user.map(|id| id.to_string()),
            is_invite: room.state() == RoomState::Invited,
            is_knocked: room.state() == RoomState::Knocked,
            is_space: room.is_space(),
            is_video_room: room.is_call(),
            encrypted,
            encryption_known,
            topic: room.topic().filter(|topic| !topic.trim().is_empty()),
            member_count: room.joined_members_count(),
            unread_messages: room.num_unread_messages(),
            unread_notifications: room.num_unread_notifications(),
            unread_mentions: room.num_unread_mentions(),
            marked_unread: room.is_marked_unread(),
            favourite: room.is_favourite(),
            low_priority: room.is_low_priority(),
            last_activity: room.latest_event_timestamp().map(|ts| u64::from(ts.0)),
            avatar,
            children: if room.is_space() {
                space_children(room).await
            } else {
                Vec::new()
            },
            aliases: room
                .canonical_alias()
                .into_iter()
                .chain(room.alt_aliases())
                .map(|alias| alias.to_string())
                .collect(),
            name: label.name,
            is_empty: label.is_empty,
        }
    }
}

/// `(encrypted, known)`: not knowing yet counts as encrypted, so nothing leaks,
/// but then the lock must not show.
fn encryption_flags(state: &matrix_sdk::EncryptionState) -> (bool, bool) {
    use matrix_sdk::EncryptionState::NotEncrypted;
    (
        !matches!(state, NotEncrypted),
        !matches!(state, matrix_sdk::EncryptionState::Unknown),
    )
}

/// The room avatar, or for a DM without one, the other person's avatar. A room
/// that person has left keeps it.
async fn avatar_url(
    room: &Room,
    dm_user: Option<&UserId>,
    former: Option<&FormerMember>,
) -> Option<matrix_sdk::ruma::OwnedMxcUri> {
    if let Some(url) = room.avatar_url() {
        return Some(url);
    }
    let user_id = dm_user.or(former.map(|f| f.user_id.as_ref()))?.to_owned();
    let member = room.get_member_no_sync(&user_id).await.ok().flatten();
    member
        .and_then(|m| m.avatar_url().map(ToOwned::to_owned))
        .or_else(|| former.filter(|f| f.user_id == user_id)?.avatar.clone())
}

/// The other person of a one-to-one DM. For an invitation to one, who sent it.
pub(crate) async fn dm_user(room: &Room) -> Option<OwnedUserId> {
    let targets = room.direct_targets();
    match targets.len() {
        0 if room.state() == RoomState::Invited && room.is_direct().await.unwrap_or(false) => {
            Some(room.invite_details().await.ok()?.inviter_id)
        }
        1 => targets.iter().next()?.as_user_id().map(ToOwned::to_owned),
        _ => None,
    }
}

/// Child room IDs of a space. A child event with an empty `via` means the
/// child was removed.
pub(crate) async fn space_children(space: &Room) -> Vec<String> {
    let events = match space
        .get_state_events_static::<SpaceChildEventContent>()
        .await
    {
        Ok(events) => events,
        Err(e) => {
            tracing::warn!(
                "could not read the children of space {}: {e}",
                space.room_id()
            );
            return Vec::new();
        }
    };
    events
        .iter()
        .filter_map(|raw| raw.deserialize().ok())
        .filter_map(|ev| match ev.as_sync()? {
            SyncStateEvent::Original(ev) if !ev.content.via.is_empty() => {
                Some(ev.state_key.to_string())
            }
            _ => None,
        })
        .collect()
}

/// Map a room-list diff to summaries. Summaries need async store reads (space
/// children), so they're computed first and the diff is mapped over them.
async fn summarize<R: std::ops::Deref<Target = Room> + Clone>(
    diff: eyeball_im::VectorDiff<R>,
) -> ListDiff<RoomSummary> {
    use eyeball_im::VectorDiff;
    let mut summaries = std::collections::VecDeque::new();
    match &diff {
        VectorDiff::Append { values } | VectorDiff::Reset { values } => {
            for room in values {
                summaries.push_back(RoomSummary::from_room(room).await);
            }
        }
        VectorDiff::PushFront { value }
        | VectorDiff::PushBack { value }
        | VectorDiff::Insert { value, .. }
        | VectorDiff::Set { value, .. } => {
            summaries.push_back(RoomSummary::from_room(value).await);
        }
        _ => {}
    }
    ListDiff::map(diff, |_| {
        summaries.pop_front().expect("one summary per room")
    })
}

#[derive(Serialize, Clone)]
struct TimelineUpdate<'a> {
    room_id: &'a str,
    diffs: &'a [ListDiff<TimelineItemView>],
}

#[derive(Serialize, Clone)]
struct ThreadUpdate<'a> {
    room_id: &'a str,
    thread_id: &'a str,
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
        let mut views = Vec::with_capacity(diffs.len());
        for diff in diffs {
            views.push(summarize(diff).await);
        }
        let diffs = views;
        let _ = app.emit("room-list", &diffs);
        // A space may have gained a room: muted spaces mute it too.
        crate::push::sync_filter_soon(&app);
    }
}

/// Builds the view of a timeline item and, when it is a reply whose parent is
/// not loaded, asks the SDK to fetch it (once per event). The fetch updates the
/// item, which comes back through the timeline stream with the parent filled in.
pub(crate) fn view_with_reply_fetch(
    timeline: &Arc<Timeline>,
    requested: &mut std::collections::HashSet<OwnedEventId>,
    item: &matrix_sdk_ui::timeline::TimelineItem,
    me: &matrix_sdk::ruma::UserId,
) -> TimelineItemView {
    if let Some(event_id) = reply_needing_details(item)
        && requested.insert(event_id.clone())
    {
        let timeline = timeline.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = timeline.fetch_details_for_event(&event_id).await {
                tracing::debug!("could not load the reply target of {event_id}: {e}");
            }
        });
    }
    timeline_item_view(item, me)
}

#[derive(Serialize, Clone)]
struct TypingUser {
    user_id: String,
    name: Option<String>,
}

#[derive(Serialize, Clone)]
struct TypingUpdate<'a> {
    room_id: &'a str,
    users: Vec<TypingUser>,
}

/// Tell the UI who is typing in the open room, each time the list changes.
async fn typing_task(app: AppHandle, room: Room) {
    let (_guard, mut updates) = room.subscribe_to_typing_notifications();
    let room_id = room.room_id().to_string();
    loop {
        let ids = match updates.recv().await {
            Ok(ids) => ids,
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(_) => break,
        };
        let mut users = Vec::new();
        for id in ids {
            let name = match room.get_member_no_sync(&id).await {
                Ok(Some(member)) => member.display_name().map(str::to_owned),
                _ => None,
            };
            users.push(TypingUser {
                user_id: id.to_string(),
                name,
            });
        }
        let _ = app.emit(
            "typing",
            TypingUpdate {
                room_id: &room_id,
                users,
            },
        );
    }
}

/// Say whether the user is typing in the open room. The SDK only contacts the
/// homeserver when the state changes or the last notice is about to expire, so
/// this can be called on every keystroke.
#[tauri::command]
pub async fn typing_notice(
    chat: State<'_, ChatState>,
    room_id: String,
    typing: bool,
) -> CmdResult<()> {
    let timeline = open_timeline(&chat, &room_id).await?;
    timeline.room().typing_notice(typing).await.map_err(err)?;
    Ok(())
}

async fn timeline_task(app: AppHandle, room_id: OwnedRoomId, timeline: Arc<Timeline>) {
    let (items, stream) = timeline.subscribe().await;
    let room_id = room_id.to_string();
    let me = timeline.room().own_user_id().to_owned();
    let mut requested = std::collections::HashSet::new();

    let initial = [ListDiff::Reset {
        values: items
            .iter()
            .map(|i| {
                let view = view_with_reply_fetch(&timeline, &mut requested, i, &me);
                crate::search_index::observe(&app, &room_id, &view);
                view
            })
            .collect(),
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
            .map(|d| {
                ListDiff::map(d, |i| {
                    let view = view_with_reply_fetch(&timeline, &mut requested, &i, &me);
                    crate::search_index::observe(&app, &room_id, &view);
                    view
                })
            })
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

async fn thread_task(
    app: AppHandle,
    room_id: OwnedRoomId,
    thread_id: OwnedEventId,
    timeline: Arc<Timeline>,
) {
    let (items, stream) = timeline.subscribe().await;
    let (room_id, thread_id) = (room_id.to_string(), thread_id.to_string());
    let me = timeline.room().own_user_id().to_owned();
    let emit = |diffs: &[ListDiff<TimelineItemView>]| {
        let _ = app.emit(
            "thread-timeline",
            ThreadUpdate {
                room_id: &room_id,
                thread_id: &thread_id,
                diffs,
            },
        );
    };
    let mut requested = std::collections::HashSet::new();
    emit(&[ListDiff::Reset {
        values: items
            .iter()
            .map(|i| view_with_reply_fetch(&timeline, &mut requested, i, &me))
            .collect(),
    }]);

    pin_mut!(stream);
    while let Some(diffs) = stream.next().await {
        let diffs: Vec<_> = diffs
            .into_iter()
            .map(|d| {
                ListDiff::map(d, |i| {
                    view_with_reply_fetch(&timeline, &mut requested, &i, &me)
                })
            })
            .collect();
        emit(&diffs);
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
    let find = || async {
        match chat.open.lock().await.as_ref() {
            Some(open) if open.room_id.as_str() == room_id => Some(open.timeline.clone()),
            _ => None,
        }
    };
    if let Some(timeline) = find().await {
        return Ok(timeline);
    }
    // The room was just asked for and is still opening: wait for that to
    // finish rather than failing a command sent right after a quick switch.
    let wanted = chat
        .wanted
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|w| w.as_str() == room_id);
    if wanted {
        let _gate = chat.open_gate.lock().await;
        if let Some(timeline) = find().await {
            return Ok(timeline);
        }
    }
    Err("This room is not open".into())
}

/// Start syncing (if needed) and (re)send the full room list to the UI.
#[tauri::command]
pub async fn start_sync(
    app: AppHandle,
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    crate::background::request_notification_permission(&app);
    crate::background::update_keep_alive(&app);
    // Not awaited: a slow or unreachable server must not hold up the chat.
    let push_app = app.clone();
    tauri::async_runtime::spawn(async move { crate::push::register_all(&push_app).await });
    let mut sync = chat.sync.lock().await;

    let service = match sync.take() {
        // Already syncing (e.g. the UI reloaded): restart only the room-list
        // stream, whose first update is a full `Reset`.
        Some(handle) => {
            handle.room_list_task.abort();
            handle.service
        }
        None => crate::background::start_service(client)
            .await
            .map_err(err)?,
    };

    let task = tauri::async_runtime::spawn(room_list_task(app, service.room_list_service()));
    *sync = Some(SyncHandle {
        service,
        room_list_task: task,
    });
    Ok(())
}

/// Show a room: subscribe to its timeline and load recent history. Opening the
/// room that is already open starts it over from the latest messages, which
/// frees the history loaded by scrolling back.
#[tauri::command]
pub async fn open_room(
    app: AppHandle,
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
    room_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    *chat.wanted.lock().unwrap() = Some(room_id.clone());
    let _gate = chat.open_gate.lock().await;
    // The user already moved on to another room while this call waited.
    if chat.wanted.lock().unwrap().as_ref() != Some(&room_id) {
        return Ok(());
    }
    // A room created or joined a moment ago may not have reached the client
    // store yet: give sync a few seconds to deliver it.
    let mut room = client.get_room(&room_id);
    for _ in 0..20 {
        if room.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        room = client.get_room(&room_id);
    }
    let room = room.ok_or("Unknown room")?;

    // Ask sliding sync for this room's full, live timeline.
    if let Some(sync) = chat.sync.lock().await.as_ref() {
        sync.service
            .room_list_service()
            .set_room_subscriptions(&[&room_id])
            .await;
    }

    close_thread_inner(&chat).await;
    let timeline = {
        let mut open = chat.open.lock().await;
        // Drop the previous timeline before building the new one: the event
        // cache only unloads a room's older events once nothing listens to it.
        if let Some(previous) = open.take() {
            let reopening = previous.room_id == room_id;
            previous.task.abort();
            previous.typing_task.abort();
            let _ = previous.task.await;
            drop(previous.timeline);
            if reopening {
                // The unload runs in an SDK background task: give it a moment
                // before subscribing to the same room again.
                tokio::time::sleep(EVENT_CACHE_SHRINK_DELAY).await;
            }
        }
        // Replies in a thread live in the thread panel, not in the main flow.
        let timeline = Arc::new(
            room.timeline_builder()
                .with_focus(TimelineFocus::Live {
                    hide_threaded_events: true,
                })
                .build()
                .await
                .map_err(err)?,
        );
        let typing_task = tauri::async_runtime::spawn(typing_task(app.clone(), room.clone()));
        let task =
            tauri::async_runtime::spawn(timeline_task(app, room_id.clone(), timeline.clone()));
        *open = Some(OpenRoom {
            room_id,
            timeline: timeline.clone(),
            task,
            typing_task,
        });
        timeline
    };

    tauri::async_runtime::spawn(async move {
        if let Err(e) = timeline.paginate_backwards(PAGINATION_BATCH).await {
            tracing::warn!("initial pagination failed: {e}");
        }
        // No read receipt here: the UI sends it through `mark_read` once the
        // newest message is actually visible, so the unread state survives
        // until the user has seen it.
    });
    Ok(())
}

/// The timeline a message goes to: the open thread when `thread_id` is given,
/// else the room's own.
pub(crate) async fn timeline_in(
    chat: &ChatState,
    room_id: &str,
    thread_id: Option<&str>,
) -> CmdResult<Arc<Timeline>> {
    let Some(thread_id) = thread_id else {
        return open_timeline(chat, room_id).await;
    };
    let find = || async {
        match chat.thread.lock().await.as_ref() {
            Some(t) if t.room_id.as_str() == room_id && t.thread_id.as_str() == thread_id => {
                Some(t.timeline.clone())
            }
            _ => None,
        }
    };
    if let Some(timeline) = find().await {
        return Ok(timeline);
    }
    // It may still be opening: wait for that to finish.
    let _gate = chat.thread_gate.lock().await;
    find()
        .await
        .ok_or_else(|| "This thread is not open".to_owned())
}

/// Close the open thread and stop any opening under way. Returns the new turn.
async fn close_thread_inner(chat: &ChatState) -> u64 {
    let turn = chat.thread_turn.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(thread) = chat.thread.lock().await.take() {
        thread.task.abort();
        thread.loader.abort();
        let _ = thread.task.await;
        let _ = thread.loader.await;
        drop(thread.timeline);
    }
    turn
}

/// Open the thread rooted at `thread_id` in the open room. A message with no
/// replies yet works too: sending the first reply is what creates the thread.
#[tauri::command]
pub async fn open_thread(
    app: AppHandle,
    chat: State<'_, ChatState>,
    room_id: String,
    thread_id: String,
) -> CmdResult<()> {
    let turn = close_thread_inner(&chat).await;
    let room = open_timeline(&chat, &room_id).await?.room().clone();
    let thread_id = EventId::parse(&thread_id).map_err(err)?;
    let _gate = chat.thread_gate.lock().await;
    let overtaken = || chat.thread_turn.load(Ordering::SeqCst) != turn;
    if overtaken() {
        return Ok(());
    }
    let timeline = threads::build(&room, &thread_id).await.map_err(err)?;
    let mut open = chat.thread.lock().await;
    // Closed, or another thread asked for, while this one was being built.
    if overtaken() {
        return Ok(());
    }
    let task = tauri::async_runtime::spawn(thread_task(
        app,
        room.room_id().to_owned(),
        thread_id.clone(),
        timeline.clone(),
    ));
    let loading = timeline.clone();
    let loader = tauri::async_runtime::spawn(async move {
        if let Err(e) = threads::load_all(&loading).await {
            tracing::warn!("thread pagination failed: {e}");
        }
    });
    *open = Some(OpenThread {
        room_id: room.room_id().to_owned(),
        thread_id,
        timeline,
        task,
        loader,
    });
    Ok(())
}

#[tauri::command]
pub async fn close_thread(chat: State<'_, ChatState>) -> CmdResult<()> {
    close_thread_inner(&chat).await;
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

/// A person tagged in a message: `text` (e.g. "@Alice") appears in the body and
/// becomes a matrix.to link in the formatted body.
#[derive(Deserialize)]
pub struct MentionInput {
    user_id: String,
    text: String,
}

fn escape_markdown(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if "\\[]*_`<>&~".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// `body` with each mention's text turned into a Markdown link to the user.
fn link_mentions(body: &str, mentions: &[MentionInput]) -> String {
    let mut sorted: Vec<&MentionInput> = mentions.iter().filter(|m| !m.text.is_empty()).collect();
    sorted.sort_by_key(|m| std::cmp::Reverse(m.text.len()));
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    while let Some(c) = rest.chars().next() {
        if let Some(m) = sorted.iter().find(|m| rest.starts_with(m.text.as_str())) {
            out.push_str(&format!(
                "[{}](https://matrix.to/#/{})",
                escape_markdown(&m.text),
                m.user_id
            ));
            rest = &rest[m.text.len()..];
        } else {
            out.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    out
}

/// Send a text message (Markdown is converted to formatted text), optionally
/// as a reply to the event `reply_to`. `mentions` are the tagged users, and
/// `room_mention` pings everybody (`@room`); both go in `m.mentions`. With
/// `now`, it returns once the server has the message (see [`send_now`]).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn send_message(
    chat: State<'_, ChatState>,
    room_id: String,
    body: String,
    reply_to: Option<String>,
    mentions: Option<Vec<MentionInput>>,
    room_mention: Option<bool>,
    thread_id: Option<String>,
    now: Option<bool>,
) -> CmdResult<()> {
    let body = body.trim();
    if body.is_empty() {
        return Ok(());
    }
    let mentions = mentions.unwrap_or_default();
    let user_ids = mentions
        .iter()
        .map(|m| OwnedUserId::try_from(m.user_id.as_str()).map_err(err))
        .collect::<Result<Vec<_>, _>>()?;
    let mut mention_set = Mentions::with_user_ids(user_ids);
    mention_set.room = room_mention.unwrap_or(false);

    let (tokenized, formulas) = crate::maths::extract(body);
    let spoilered = crate::spoilers::find(&tokenized);
    let msgtype = if spoilered.is_some() || !formulas.is_empty() {
        let (plain, marked) = match spoilered {
            Some(s) => (s.plain, s.marked),
            None => (tokenized.clone(), tokenized),
        };
        let source = if mentions.is_empty() {
            marked
        } else {
            link_mentions(&marked, &mentions)
        };
        let html = FormattedBody::markdown(&source)
            .map(|f| f.body)
            .unwrap_or_else(|| crate::spoilers::escape(&source));
        let html = crate::maths::finish_html(&crate::spoilers::finish(&html), &formulas);
        let mut text =
            TextMessageEventContent::plain(crate::maths::restore_plain(&plain, &formulas));
        text.formatted = Some(FormattedBody::html(html));
        MessageType::Text(text)
    } else if mentions.is_empty() {
        MessageType::text_markdown(body)
    } else {
        let mut text = TextMessageEventContent::plain(body);
        text.formatted = FormattedBody::markdown(link_mentions(body, &mentions));
        MessageType::Text(text)
    };
    let mut content = RoomMessageEventContentWithoutRelation::new(msgtype);
    if !mention_set.user_ids.is_empty() || mention_set.room {
        content = content.add_mentions(mention_set);
    }

    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    let reply_to = reply_to.map(EventId::parse).transpose().map_err(err)?;
    if now.unwrap_or(false) {
        let thread_root = thread_id.map(EventId::parse).transpose().map_err(err)?;
        return send_now(&timeline, content, reply_to, thread_root).await;
    }
    match reply_to {
        Some(event_id) => {
            timeline.send_reply(content, event_id).await.map_err(err)?;
        }
        None => {
            timeline
                .send(content.with_relation(None).into())
                .await
                .map_err(err)?;
        }
    }
    Ok(())
}

/// Send a message without the send queue, and wait for the server to have it.
/// Files don't go through the queue either, so one sent right after a queued
/// message could overtake it. When it fails, nothing is left to be sent later.
async fn send_now(
    timeline: &Timeline,
    content: RoomMessageEventContentWithoutRelation,
    reply_to: Option<OwnedEventId>,
    thread_root: Option<OwnedEventId>,
) -> CmdResult<()> {
    let enforce_thread = match (&thread_root, &reply_to) {
        (Some(_), Some(_)) => EnforceThread::Threaded(ReplyWithinThread::Yes),
        (Some(_), None) => EnforceThread::Threaded(ReplyWithinThread::No),
        (None, _) => EnforceThread::MaybeThreaded,
    };
    let event_id = match (reply_to, thread_root) {
        (Some(event_id), _) => Some(event_id),
        // Clients without threads show it as a reply to the latest message there.
        (None, Some(root)) => Some(
            timeline
                .items()
                .await
                .iter()
                .rev()
                .find_map(|item| item.as_event()?.event_id().map(ToOwned::to_owned))
                .unwrap_or(root),
        ),
        (None, None) => None,
    };
    let room = timeline.room();
    let content = match event_id {
        Some(event_id) => {
            let reply = Reply {
                event_id,
                enforce_thread,
                add_mentions: AddMentions::Yes,
            };
            room.make_reply_event(content, reply).await.map_err(err)?
        }
        None => content.with_relation(None),
    };
    room.send(content).await.map_err(err)?;
    Ok(())
}

/// `item_ref` from the view: an event ID (`$...`), or a transaction ID for a
/// local echo that hasn't been sent yet.
pub(crate) fn item_id(item_ref: &str) -> CmdResult<TimelineEventItemId> {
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
    thread_id: Option<String>,
) -> CmdResult<()> {
    let body = body.trim();
    if body.is_empty() {
        return Err("A message can't be empty".into());
    }
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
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
    thread_id: Option<String>,
) -> CmdResult<()> {
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    timeline
        .redact(&item_id(&item_ref)?, None)
        .await
        .map_err(err)
}

/// Send a message again, as it is now, to another room. Replies, threads and
/// reactions stay behind: only the content goes.
#[tauri::command]
pub async fn forward_message(
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
    room_id: String,
    event_id: String,
    thread_id: Option<String>,
    target_room_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    let event_id = EventId::parse(&event_id).map_err(err)?;
    let msgtype = match timeline.item_by_event_id(&event_id).await {
        Some(item) => match item.content() {
            TimelineItemContent::MsgLike(msg_like) => match &msg_like.kind {
                MsgLikeKind::Message(msg) => msg.msgtype().clone(),
                _ => return Err("This kind of message can't be forwarded".into()),
            },
            _ => return Err("This kind of message can't be forwarded".into()),
        },
        // Scrolled out of the live timeline (the older-messages view).
        None => older_msgtype(timeline.room(), &event_id).await?,
    };
    let target_id = RoomId::parse(&target_room_id).map_err(err)?;
    let target = client.get_room(&target_id).ok_or("Unknown room")?;
    if target.state() != RoomState::Joined {
        return Err("You are not in that room".into());
    }
    target
        .send(RoomMessageEventContent::new(msgtype))
        .await
        .map_err(err)?;
    Ok(())
}

/// The raw event as the server delivered it (decrypted, for an encrypted
/// room), for "View source".
#[derive(Serialize)]
pub struct EventSource {
    /// The event as sent, pretty-printed.
    original: String,
    /// The latest edit, when the message was edited.
    edit: Option<String>,
}

fn pretty(
    raw: &matrix_sdk::ruma::serde::Raw<matrix_sdk::ruma::events::AnySyncTimelineEvent>,
) -> String {
    serde_json::from_str::<serde_json::Value>(raw.json().get())
        .and_then(|v| serde_json::to_string_pretty(&v))
        .unwrap_or_else(|_| raw.json().get().to_owned())
}

#[tauri::command]
pub async fn event_source(
    chat: State<'_, ChatState>,
    room_id: String,
    event_id: String,
    thread_id: Option<String>,
) -> CmdResult<EventSource> {
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    let event_id = EventId::parse(&event_id).map_err(err)?;
    let Some(item) = timeline.item_by_event_id(&event_id).await else {
        // Scrolled out of the live timeline (the older-messages view).
        return older_source(timeline.room(), &event_id).await;
    };
    let original = item
        .original_json()
        .ok_or("The server hasn't confirmed this message yet")?;
    Ok(EventSource {
        original: pretty(original),
        edit: item.latest_edit_json().map(pretty),
    })
}

/// An event that is not in the live timeline, as the event cache or the
/// server has it (decrypted, for an encrypted room), with its latest edit.
async fn older_event(
    room: &Room,
    event_id: &EventId,
) -> CmdResult<(
    matrix_sdk::deserialized_responses::TimelineEvent,
    Option<matrix_sdk::ruma::serde::Raw<matrix_sdk::ruma::events::AnySyncTimelineEvent>>,
)> {
    use matrix_sdk::ruma::events::{
        AnySyncMessageLikeEvent, AnySyncTimelineEvent, SyncMessageLikeEvent, relation::RelationType,
    };

    let (event, relations) = room
        .load_or_fetch_event_with_relations(event_id, Some(vec![RelationType::Replacement]), None)
        .await
        .map_err(|e| format!("Could not load that message: {e}"))?;
    let author = event
        .raw()
        .deserialize()
        .ok()
        .map(|e| e.sender().to_owned());
    // Only the author may edit; the newest edit wins.
    let edit = relations
        .into_iter()
        .filter_map(|relation| {
            let AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
                SyncMessageLikeEvent::Original(edit),
            )) = relation.raw().deserialize().ok()?
            else {
                return None;
            };
            let is_edit = matches!(
                edit.content.relates_to,
                Some(matrix_sdk::ruma::events::room::message::Relation::Replacement(_))
            );
            (is_edit && Some(&edit.sender) == author.as_ref())
                .then(|| (edit.origin_server_ts, relation.into_raw()))
        })
        .max_by_key(|(sent, _)| *sent)
        .map(|(_, raw)| raw);
    Ok((event, edit))
}

/// What to forward of a message that is not in the live timeline: its content
/// as it is now (the latest edit, when there is one).
async fn older_msgtype(room: &Room, event_id: &EventId) -> CmdResult<MessageType> {
    use matrix_sdk::ruma::events::{
        AnySyncMessageLikeEvent, AnySyncTimelineEvent, SyncMessageLikeEvent,
        room::message::Relation,
    };

    let (event, edit) = older_event(room, event_id).await?;
    let message = match event.raw().deserialize() {
        Ok(AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
            SyncMessageLikeEvent::Original(message),
        ))) => message,
        Ok(AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
            SyncMessageLikeEvent::Redacted(_),
        ))) => return Err("This message was deleted".into()),
        Ok(AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomEncrypted(_))) => {
            return Err("This message can't be decrypted, so it can't be forwarded".into());
        }
        _ => return Err("This kind of message can't be forwarded".into()),
    };
    if let Some(edit) = edit
        && let Ok(AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
            SyncMessageLikeEvent::Original(edit),
        ))) = edit.deserialize()
        && let Some(Relation::Replacement(replacement)) = edit.content.relates_to
    {
        return Ok(replacement.new_content.msgtype);
    }
    Ok(message.content.msgtype)
}

/// "View source" for a message that is not in the live timeline.
async fn older_source(room: &Room, event_id: &EventId) -> CmdResult<EventSource> {
    let (event, edit) = older_event(room, event_id).await?;
    Ok(EventSource {
        original: pretty(event.raw()),
        edit: edit.as_ref().map(pretty),
    })
}

/// Event IDs of the room's pinned messages.
#[tauri::command]
pub async fn pinned_events(auth: State<'_, AppState>, room_id: String) -> CmdResult<Vec<String>> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    Ok(room
        .pinned_event_ids()
        .unwrap_or_default()
        .into_iter()
        .map(|id| id.to_string())
        .collect())
}

/// A pinned message, as the pinned messages panel lists it.
#[derive(Serialize)]
pub struct PinnedMessage {
    event_id: String,
    sender: Option<String>,
    sender_name: Option<String>,
    timestamp: Option<u64>,
    /// `None` when the event can't be loaded or read (deleted, not decrypted).
    body: Option<String>,
}

/// The room's pinned messages, in pin order, with their text.
#[tauri::command]
pub async fn pinned_messages(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<Vec<PinnedMessage>> {
    use matrix_sdk::ruma::events::{
        AnySyncMessageLikeEvent, AnySyncTimelineEvent, SyncMessageLikeEvent,
    };

    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let mut out = Vec::new();
    for id in room.pinned_event_ids().unwrap_or_default() {
        let mut pinned = PinnedMessage {
            event_id: id.to_string(),
            sender: None,
            sender_name: None,
            timestamp: None,
            body: None,
        };
        if let Ok(event) = room.load_or_fetch_event(&id, None).await
            && let Ok(AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
                SyncMessageLikeEvent::Original(msg),
            ))) = event.raw().deserialize()
        {
            pinned.timestamp = Some(u64::from(msg.origin_server_ts.0));
            pinned.body = Some(msg.content.body().to_owned());
            pinned.sender_name = match room.get_member_no_sync(&msg.sender).await {
                Ok(Some(member)) => member.display_name().map(str::to_owned),
                _ => None,
            };
            pinned.sender = Some(msg.sender.to_string());
        }
        out.push(pinned);
    }
    Ok(out)
}

/// Pin or unpin a message for everyone in the room. Resolves to the new list
/// of pinned event IDs.
#[tauri::command]
pub async fn set_pinned(
    auth: State<'_, AppState>,
    room_id: String,
    event_id: String,
    pinned: bool,
) -> CmdResult<Vec<String>> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let event_id = EventId::parse(&event_id).map_err(err)?;
    if pinned {
        room.pin_event(&event_id).await.map_err(err)?;
    } else {
        room.unpin_event(&event_id).await.map_err(err)?;
    }
    Ok(room
        .pinned_event_ids()
        .unwrap_or_default()
        .into_iter()
        .map(|id| id.to_string())
        .collect())
}

/// Report a message to the homeserver's administrators.
#[tauri::command]
pub async fn report_message(
    auth: State<'_, AppState>,
    room_id: String,
    event_id: String,
    reason: Option<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let event_id = EventId::parse(&event_id).map_err(err)?;
    let reason = reason
        .map(|r| r.trim().to_owned())
        .filter(|r| !r.is_empty());
    room.report_content(event_id, reason).await.map_err(err)?;
    Ok(())
}

/// What we may do in a room, from its power levels.
#[derive(Serialize)]
pub struct RoomPermissions {
    /// We may delete other people's messages.
    can_redact_others: bool,
    /// We may pin and unpin messages.
    can_pin: bool,
    /// We may write messages.
    can_send: bool,
    can_react: bool,
    can_invite: bool,
}

#[tauri::command]
pub async fn room_permissions(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<RoomPermissions> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    Ok(permissions_in(
        &levels,
        me,
        room.encryption_state().is_encrypted(),
    ))
}

fn permissions_in(levels: &RoomPowerLevels, me: &UserId, encrypted: bool) -> RoomPermissions {
    // The type the server sees, and checks. Reactions are never encrypted.
    let message = if encrypted {
        MessageLikeEventType::RoomEncrypted
    } else {
        MessageLikeEventType::RoomMessage
    };
    RoomPermissions {
        can_redact_others: levels.user_can_redact_event_of_other(me),
        can_pin: levels.user_can_send_state(me, StateEventType::RoomPinnedEvents),
        can_send: levels.user_can_send_message(me, message),
        can_react: levels.user_can_send_message(me, MessageLikeEventType::Reaction),
        can_invite: levels.user_can_invite(me),
    }
}

/// Add our reaction with this key, or remove it if already there.
#[tauri::command]
pub async fn toggle_reaction(
    chat: State<'_, ChatState>,
    room_id: String,
    item_ref: String,
    key: String,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    timeline
        .toggle_reaction(&item_id(&item_ref)?, &key)
        .await
        .map_err(err)?;
    Ok(())
}

pub(crate) async fn timeline_for(chat: &ChatState, room_id: &str) -> CmdResult<Arc<Timeline>> {
    open_timeline(chat, room_id).await
}

/// Put a room under Favourites or Low priority, or neither (`None`). The
/// tags are account data, so they follow the account to other clients.
#[tauri::command]
pub async fn set_room_tag(
    auth: State<'_, AppState>,
    room_id: String,
    tag: Option<String>,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    match tag.as_deref() {
        Some("favourite") => room.set_is_favourite(true, None).await.map_err(err),
        Some("low_priority") => room.set_is_low_priority(true, None).await.map_err(err),
        None => {
            if room.is_favourite() {
                room.set_is_favourite(false, None).await.map_err(err)?;
            }
            if room.is_low_priority() {
                room.set_is_low_priority(false, None).await.map_err(err)?;
            }
            Ok(())
        }
        Some(other) => Err(format!("Unknown tag \"{other}\"")),
    }
}

/// Try again to read the open room's undecryptable messages: fetch their keys
/// from the server-side key backup when there is one, then decrypt again with
/// whatever keys this device has. Other devices are asked for keys by the SDK
/// on its own. Returns how many messages are still unreadable.
#[tauri::command]
pub async fn retry_decryption(
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
    room_id: String,
) -> CmdResult<usize> {
    let client = current_client(&auth).await?;
    let timeline = open_timeline(&chat, &room_id).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;

    let undecryptable = |item: &matrix_sdk_ui::timeline::TimelineItem| -> Option<String> {
        match &item.as_event()?.content().as_msglike()?.kind {
            MsgLikeKind::UnableToDecrypt(EncryptedMessage::MegolmV1AesSha2 {
                session_id, ..
            }) => Some(session_id.clone()),
            _ => None,
        }
    };
    let sessions: std::collections::BTreeSet<String> = timeline
        .items()
        .await
        .iter()
        .filter_map(|item| undecryptable(item))
        .collect();
    if sessions.is_empty() {
        return Ok(0);
    }

    let backups = client.encryption().backups();
    if backups.are_enabled().await {
        for session in &sessions {
            if let Err(e) = backups.download_room_key(&room_id, session).await {
                tracing::debug!("backup key {session}: {e}");
            }
        }
    }
    timeline.retry_decryption(sessions).await;
    // Decryption runs in the background: give it a moment before counting.
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    Ok(timeline
        .items()
        .await
        .iter()
        .filter(|item| undecryptable(item).is_some())
        .count())
}

/// Mark a room unread (a dot in the room list), or read: the flag is cleared
/// and a read receipt is sent up to its latest event. Works on any joined room,
/// open or not.
#[tauri::command]
pub async fn set_room_unread(
    app: AppHandle,
    auth: State<'_, AppState>,
    room_id: String,
    unread: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    if unread {
        return room.set_unread_flag(true).await.map_err(err);
    }
    room.set_unread_flag(false).await.map_err(err)?;
    let timeline = room.timeline().await.map_err(err)?;
    crate::receipts::mark_read(&timeline, crate::settings::private_receipts(&app))
        .await
        .map_err(err)
}

/// Mark a message and everything after it as unread: the fully-read marker
/// moves back to `before_event_id`, the event right above that message. The
/// room is also flagged unread so it shows a dot while it is not on screen.
#[tauri::command]
pub async fn mark_unread_from(
    auth: State<'_, AppState>,
    room_id: String,
    before_event_id: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let event_id = EventId::parse(&before_event_id).map_err(err)?;
    room.send_multiple_receipts(Receipts::new().fully_read_marker(event_id))
        .await
        .map_err(err)?;
    // Sending receipts clears the flag: set it after.
    room.set_unread_flag(true).await.map_err(err)?;
    Ok(())
}

/// Mark the open room as read up to its latest event. The UI only calls this
/// when the newest message is on screen and the window is focused, or when the
/// user asks for it with "Mark as read".
#[tauri::command]
pub async fn mark_read(
    app: AppHandle,
    chat: State<'_, ChatState>,
    room_id: String,
) -> CmdResult<()> {
    let timeline = open_timeline(&chat, &room_id).await?;
    crate::receipts::mark_read(&timeline, crate::settings::private_receipts(&app))
        .await
        .map_err(err)
}

#[cfg(test)]
mod tests {
    use matrix_sdk::ruma::{
        RoomVersionId,
        events::{TimelineEventType, room::power_levels::RoomPowerLevelsEventContent},
        int, room_id,
        room_version_rules::AuthorizationRules,
        user_id,
    };
    use matrix_sdk::test_utils::mocks::MatrixMockServer;
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    /// The server has the message when `send_now` returns, and a refused one is
    /// neither shown as failed nor sent later.
    #[tokio::test]
    async fn a_message_sent_now_is_there_or_failed_on_return() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_room_state_encryption().plain().mount().await;
        let room = server
            .sync_joined_room(&client, room_id!("!a:hs.org"))
            .await;
        let timeline = room.timeline().await.unwrap();
        let text = || RoomMessageEventContentWithoutRelation::text_plain("first");
        {
            let _refused = server
                .mock_room_send()
                .respond_with_code_and_json(
                    403,
                    serde_json::json!({ "errcode": "M_FORBIDDEN", "error": "no" }),
                )
                .mount_as_scoped()
                .await;
            send_now(&timeline, text(), None, None).await.unwrap_err();
        }
        let (waiting, _) = room.send_queue().subscribe().await.unwrap();
        assert!(waiting.is_empty(), "nothing may be sent later");

        server
            .mock_room_send()
            .ok(matrix_sdk::ruma::event_id!("$sent"))
            .expect(1)
            .mount()
            .await;
        send_now(&timeline, text(), None, None).await.unwrap();
        let sent = server.server().received_requests().await.unwrap();
        let last = sent.last().unwrap();
        assert!(last.url.path().contains("/send/m.room.message/"));
    }

    /// The topic, the member count and what is known about encryption.
    #[tokio::test]
    async fn a_summary_has_topic_member_count_and_encryption_knowledge() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let maya = user_id!("@maya:hs.org");
        let (plain, locked, blank) = (
            room_id!("!plain:hs.org"),
            room_id!("!locked:hs.org"),
            room_id!("!blank:hs.org"),
        );
        let f = EventFactory::new().room(plain);
        let plain = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(plain)
                    .set_joined_members_count(2)
                    .add_state_event(f.member(&me))
                    .add_state_event(f.member(maya))
                    .add_state_event(f.member(user_id!("@sam:hs.org")).invited(&me))
                    .add_state_event(f.room_topic("Books and tea").sender(maya)),
            )
            .await;
        let summary = RoomSummary::from_room(&plain).await;
        assert_eq!(summary.topic.as_deref(), Some("Books and tea"));
        assert_eq!(summary.member_count, 2, "the invited person is not counted");
        // Nothing asked for the encryption event: not known, so encrypted.
        assert!(summary.encrypted && !summary.encryption_known);

        let f = EventFactory::new().room(locked);
        let locked = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(locked)
                    .add_state_event(f.member(&me))
                    .add_state_event(f.room_encryption().sender(&me)),
            )
            .await;
        let summary = RoomSummary::from_room(&locked).await;
        assert!(summary.encrypted && summary.encryption_known);
        assert_eq!(summary.topic, None);

        let f = EventFactory::new().room(blank);
        let blank = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(blank)
                    .add_state_event(f.member(&me))
                    .add_state_event(f.room_topic("   ").sender(&me)),
            )
            .await;
        assert_eq!(RoomSummary::from_room(&blank).await.topic, None);
    }

    /// An invitation to a space is a space, so the list can tell it apart.
    #[tokio::test]
    async fn an_invitation_to_a_space_is_a_space() {
        use matrix_sdk::ruma::events::AnyStrippedStateEvent;
        use matrix_sdk::ruma::serde::Raw;
        use matrix_sdk_test::InvitedRoomBuilder;

        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let stripped = |json: serde_json::Value| {
            Raw::<AnyStrippedStateEvent>::from_json_string(json.to_string()).unwrap()
        };
        let me = client.user_id().unwrap().to_string();
        let mut seen = Vec::new();
        for (room_id, space) in [
            (room_id!("!s:hs.org"), true),
            (room_id!("!r:hs.org"), false),
        ] {
            let mut create = serde_json::json!({
                "type": "m.room.create", "state_key": "", "sender": "@maya:hs.org",
                "content": { "room_version": "11" },
            });
            if space {
                create["content"]["type"] = "m.space".into();
            }
            let member = serde_json::json!({
                "type": "m.room.member", "state_key": me, "sender": "@maya:hs.org",
                "content": { "membership": "invite" },
            });
            let room = server
                .sync_room(
                    &client,
                    InvitedRoomBuilder::new(room_id)
                        .add_state_event(stripped(create))
                        .add_state_event(stripped(member)),
                )
                .await;
            let summary = RoomSummary::from_room(&room).await;
            seen.push((summary.is_invite, summary.is_space));
        }
        assert_eq!(seen, [(true, true), (true, false)]);
    }

    /// A room whose encryption is not known yet counts as encrypted, but the
    /// lock must not show.
    #[test]
    fn unknown_encryption_counts_as_encrypted_but_is_not_known() {
        use matrix_sdk::EncryptionState::{Encrypted, NotEncrypted, Unknown};
        assert_eq!(encryption_flags(&Encrypted), (true, true));
        assert_eq!(encryption_flags(&NotEncrypted), (false, true));
        assert_eq!(encryption_flags(&Unknown), (true, false));
    }

    /// A room where only admins write, anyone reacts, and encrypted messages
    /// have a level of their own.
    #[tokio::test]
    async fn permissions_follow_the_levels_of_each_kind_of_event() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room_id = room_id!("!a:hs.org");
        let (admin, mod_, me) = (
            user_id!("@admin:hs.org"),
            user_id!("@mod:hs.org"),
            user_id!("@me:hs.org"),
        );
        let mut content = RoomPowerLevelsEventContent::new(&AuthorizationRules::V1);
        content.events_default = int!(100);
        content.events.insert(TimelineEventType::Reaction, int!(0));
        content
            .events
            .insert(TimelineEventType::RoomEncrypted, int!(50));
        content.invite = int!(50);
        content.users.insert(admin.to_owned(), int!(100));
        content.users.insert(mod_.to_owned(), int!(50));
        let f = EventFactory::new().room(room_id).sender(admin);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(f.create(admin, RoomVersionId::V10))
                    .add_state_event(f.event(content).state_key("")),
            )
            .await;
        let levels = room.power_levels().await.unwrap();

        let p = permissions_in(&levels, me, false);
        assert!(!p.can_send && p.can_react && !p.can_invite && !p.can_pin);
        let p = permissions_in(&levels, mod_, false);
        assert!(!p.can_send && p.can_react && p.can_invite);
        assert!(permissions_in(&levels, mod_, true).can_send);
        assert!(!permissions_in(&levels, me, true).can_send);
        assert!(permissions_in(&levels, admin, false).can_send);
    }

    /// A message the live timeline no longer holds is read by ID: the same
    /// content goes out as for a loaded one (latest edit, no relation).
    async fn older_room(
        server: &MatrixMockServer,
    ) -> (matrix_sdk::Client, Room, OwnedEventId, OwnedEventId) {
        let client = server.client_builder().build().await;
        let room_id = room_id!("!old:hs.org");
        let room = server
            .sync_room(&client, JoinedRoomBuilder::new(room_id))
            .await;
        (
            client,
            room,
            matrix_sdk::ruma::event_id!("$old:hs.org").to_owned(),
            matrix_sdk::ruma::event_id!("$other:hs.org").to_owned(),
        )
    }

    fn body_of(msgtype: &MessageType) -> &str {
        match msgtype {
            MessageType::Text(text) => &text.body,
            other => panic!("not text: {other:?}"),
        }
    }

    #[tokio::test]
    async fn an_older_message_is_forwarded_as_its_latest_edit_without_relations() {
        use matrix_sdk::test_utils::mocks::RoomRelationsResponseTemplate;

        let server = MatrixMockServer::new().await;
        let (_client, room, id, reply_id) = older_room(&server).await;
        let maya = user_id!("@maya:hs.org");
        let f = EventFactory::new().room(room.room_id());
        server
            .mock_room_event()
            .match_event_id()
            .ok(f
                .text_msg("first draft")
                .event_id(&id)
                .sender(maya)
                .reply_to(&reply_id)
                .into_event())
            .mount()
            .await;
        let edit = |text: &str, who: &matrix_sdk::ruma::UserId, ts: u64, edit_id: &str| {
            f.text_msg(format!("* {text}"))
                .edit(
                    id.clone(),
                    RoomMessageEventContentWithoutRelation::text_plain(text),
                )
                .sender(who)
                .server_ts(ts)
                .event_id(EventId::parse(edit_id).unwrap())
        };
        server
            .mock_room_relations()
            .ok(RoomRelationsResponseTemplate::default().events(vec![
                edit("second", maya, 20, "$e2:hs.org"),
                // Someone else's "edit" counts for nothing, and an older one is replaced.
                edit("hijacked", user_id!("@eve:hs.org"), 30, "$e3:hs.org"),
                edit("first edit", maya, 10, "$e1:hs.org"),
            ]))
            .mount()
            .await;

        let msgtype = older_msgtype(&room, &id).await.unwrap();
        assert_eq!(body_of(&msgtype), "second");
        // Only the content goes: nothing of the reply comes along.
        let sent = RoomMessageEventContent::new(msgtype);
        assert!(sent.relates_to.is_none());
    }

    #[tokio::test]
    async fn an_older_message_without_edits_forwards_as_sent() {
        let server = MatrixMockServer::new().await;
        let (_client, room, id, _) = older_room(&server).await;
        let f = EventFactory::new().room(room.room_id());
        server
            .mock_room_event()
            .match_event_id()
            .ok(f
                .text_msg("plain")
                .event_id(&id)
                .sender(user_id!("@maya:hs.org"))
                .into_event())
            .mount()
            .await;
        let msgtype = older_msgtype(&room, &id).await.unwrap();
        assert_eq!(body_of(&msgtype), "plain");
    }

    #[tokio::test]
    async fn a_deleted_or_unreadable_older_message_is_not_forwarded() {
        use matrix_sdk::ruma::events::room::message::RedactedRoomMessageEventContent;

        let server = MatrixMockServer::new().await;
        let (_client, room, id, other) = older_room(&server).await;
        let maya = user_id!("@maya:hs.org");
        let f = EventFactory::new().room(room.room_id());
        server
            .mock_room_event()
            .match_event_id()
            .ok(f
                .redacted(maya, RedactedRoomMessageEventContent::new())
                .event_id(&id)
                .sender(maya)
                .into_event())
            .mount()
            .await;
        server
            .mock_room_event()
            .match_event_id()
            .ok(f
                .encrypted(
                    "nonsense",
                    "key",
                    matrix_sdk::ruma::device_id!("DEV").to_owned(),
                    "session",
                )
                .event_id(&other)
                .sender(maya)
                .into_event())
            .mount()
            .await;

        let deleted = older_msgtype(&room, &id).await.unwrap_err();
        assert!(deleted.contains("deleted"), "{deleted}");
        let locked = older_msgtype(&room, &other).await.unwrap_err();
        assert!(locked.contains("decrypted"), "{locked}");
    }

    #[tokio::test]
    async fn an_older_message_that_the_server_does_not_have_is_an_error() {
        let server = MatrixMockServer::new().await;
        let (_client, room, id, _) = older_room(&server).await;
        let error = older_msgtype(&room, &id).await.unwrap_err();
        assert!(error.contains("Could not load"), "{error}");
        assert!(older_source(&room, &id).await.is_err());
    }

    #[tokio::test]
    async fn the_source_of_an_older_message_has_the_event_and_its_edit() {
        use matrix_sdk::test_utils::mocks::RoomRelationsResponseTemplate;

        let server = MatrixMockServer::new().await;
        let (_client, room, id, _) = older_room(&server).await;
        let maya = user_id!("@maya:hs.org");
        let f = EventFactory::new().room(room.room_id());
        server
            .mock_room_event()
            .match_event_id()
            .ok(f.text_msg("before").event_id(&id).sender(maya).into_event())
            .mount()
            .await;
        server
            .mock_room_relations()
            .ok(RoomRelationsResponseTemplate::default().events(vec![
                f.text_msg("* after")
                    .edit(
                        id.clone(),
                        RoomMessageEventContentWithoutRelation::text_plain("after"),
                    )
                    .sender(maya)
                    .event_id(matrix_sdk::ruma::event_id!("$edit:hs.org")),
            ]))
            .mount()
            .await;

        let source = older_source(&room, &id).await.unwrap();
        assert!(
            source.original.contains("\"before\""),
            "{}",
            source.original
        );
        assert!(source.original.contains("$old:hs.org"));
        let edit = source.edit.expect("the edit is shown");
        assert!(edit.contains("\"after\""), "{edit}");
    }

    /// Joined rooms with these people, and `m.direct` telling which of them are
    /// chats with whom. A person who `left` is in the room as a former member.
    async fn rooms_with(
        server: &MatrixMockServer,
        client: &matrix_sdk::Client,
        rooms: &[(&RoomId, &[(&UserId, bool)])],
        direct: serde_json::Value,
    ) -> Vec<Room> {
        let me = client.user_id().unwrap().to_owned();
        let mut made = Vec::new();
        for (id, people) in rooms {
            let f = EventFactory::new().room(*id);
            let mut builder = JoinedRoomBuilder::new(*id)
                .add_state_event(f.member(&me))
                .add_state_event(f.room_encryption().sender(&me));
            let mut joined = 1;
            for (person, left) in *people {
                let member = f
                    .member(*person)
                    .sender(*person)
                    .display_name("Maya")
                    .avatar_url(matrix_sdk::ruma::mxc_uri!("mxc://hs.org/maya").to_owned());
                if *left {
                    builder = builder.add_state_event(member.leave());
                } else {
                    joined += 1;
                    builder = builder.add_state_event(member);
                }
            }
            made.push(
                server
                    .sync_room(client, builder.set_joined_members_count(joined))
                    .await,
            );
        }
        server
            .mock_sync()
            .ok_and_run(client, |sync| {
                sync.add_custom_global_account_data(serde_json::json!({
                    "type": "m.direct", "content": direct,
                }));
            })
            .await;
        made
    }

    #[tokio::test]
    async fn a_chat_is_with_one_person_and_a_room_given_to_several_is_with_nobody() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let maya = user_id!("@maya:hs.org");
        let sam = user_id!("@sam:hs.org");
        let (one, two) = (room_id!("!one:hs.org"), room_id!("!two:hs.org"));
        let rooms = rooms_with(
            &server,
            &client,
            &[
                (one, &[(maya, false)]),
                (two, &[(maya, false), (sam, false)]),
            ],
            serde_json::json!({ maya.as_str(): [one, two], sam.as_str(): [two] }),
        )
        .await;
        assert_eq!(dm_user(&rooms[0]).await, Some(maya.to_owned()));
        assert_eq!(dm_user(&rooms[1]).await, None);
        let summary = RoomSummary::from_room(&rooms[1]).await;
        assert!(summary.is_dm, "still marked as a chat");
        assert_eq!(summary.dm_user, None);
    }

    /// When the other person leaves, the chat keeps who it was with and their picture.
    #[tokio::test]
    async fn a_chat_keeps_its_person_and_picture_after_they_leave() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let maya = user_id!("@maya:hs.org");
        let dm = room_id!("!dm:hs.org");
        let rooms = rooms_with(
            &server,
            &client,
            &[(dm, &[(maya, true)])],
            serde_json::json!({ maya.as_str(): [dm] }),
        )
        .await;
        let summary = RoomSummary::from_room(&rooms[0]).await;
        assert!(summary.is_dm && summary.is_empty);
        assert_eq!(summary.dm_user.as_deref(), Some(maya.as_str()));
        assert_eq!(summary.former_user, None, "the chat knows its person");
        let avatar = summary.avatar.expect("their picture stays");
        assert!(avatar.contains("mxc://hs.org/maya"), "{avatar}");
    }

    /// An ordinary room left with one person who has gone says who it was with.
    #[tokio::test]
    async fn an_emptied_room_that_is_no_chat_names_who_it_was_with() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let maya = user_id!("@maya:hs.org");
        let room = room_id!("!gone:hs.org");
        let rooms = rooms_with(
            &server,
            &client,
            &[(room, &[(maya, true)])],
            serde_json::json!({}),
        )
        .await;
        let summary = RoomSummary::from_room(&rooms[0]).await;
        assert!(!summary.is_dm && summary.is_empty);
        assert_eq!(summary.dm_user, None);
        assert_eq!(summary.former_user.as_deref(), Some(maya.as_str()));
        assert_eq!(summary.name, "Maya");
    }

    #[tokio::test]
    async fn the_main_address_comes_first() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let id = room_id!("!addr:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let alias = |a: &str| matrix_sdk::ruma::RoomAliasId::parse(a).unwrap();
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.member(&me))
                    .add_state_event(f.canonical_alias(
                        Some(alias("#main:hs.org")),
                        vec![alias("#zed:hs.org"), alias("#alt:hs.org")],
                    )),
            )
            .await;
        assert_eq!(
            RoomSummary::from_room(&room).await.aliases,
            ["#main:hs.org", "#zed:hs.org", "#alt:hs.org"]
        );
    }
}
