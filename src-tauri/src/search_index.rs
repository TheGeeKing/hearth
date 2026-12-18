//! Keeps the message search index (`search.rs`) up to date and answers
//! searches. Messages reach it three ways: new ones as they sync, the ones the
//! timeline loads as the user scrolls, and a slow background pass over the
//! recent history of every room.
//!
//! The index lives in the account's store folder, as a log sealed with the
//! key in the credential store: nothing readable is written to disk.

use std::{
    collections::{HashMap, HashSet},
    hash::{DefaultHasher, Hash, Hasher},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use matrix_sdk::{
    Client, Room, RoomState,
    event_handler::EventHandlerHandle,
    room::MessagesOptions,
    ruma::{
        MilliSecondsSinceUnixEpoch, RoomId, UInt,
        events::{
            AnySyncMessageLikeEvent, AnySyncTimelineEvent, SyncMessageLikeEvent,
            room::message::{
                MessageType, OriginalSyncRoomMessageEvent, Relation, SyncRoomMessageEvent,
            },
            room::redaction::SyncRoomRedactionEvent,
        },
    },
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, async_runtime::JoinHandle};

use crate::{
    auth::AppState,
    room_names::{UNNAMED_ROOM, room_label},
    search::{Codec, Doc, Engine},
    session,
    timeline_view::TimelineItemView,
};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const LOG_NAME: &str = "search.log";
/// Messages per room the history pass stops at, and how far back it goes.
const HISTORY_MESSAGES_PER_ROOM: usize = 1500;
const HISTORY_DAYS: u64 = 90;
/// Pause between history pages, so the pass never competes with the user.
const HISTORY_PAUSE: Duration = Duration::from_millis(400);
const FLUSH_EVERY: Duration = Duration::from_secs(3);
/// Most results one search returns.
const RESULT_LIMIT: usize = 50;

fn seal(plain: &[u8]) -> anyhow::Result<Vec<u8>> {
    crate::vault::seal("search-log", plain)
}

fn open(sealed: &[u8]) -> anyhow::Result<Vec<u8>> {
    crate::vault::open("search-log", sealed)
}

const CODEC: Codec = Codec { seal, open };

/// The open index of the active account.
pub struct SearchHandle {
    account: String,
    engine: Mutex<Engine>,
    /// Hash of the text last indexed per message: timeline updates (a
    /// reaction, a read receipt) repeat the same message, which isn't re-indexed.
    seen: Mutex<HashMap<String, u64>>,
}

impl SearchHandle {
    fn index(&self, doc: Doc) {
        let mut hasher = DefaultHasher::new();
        doc.body.hash(&mut hasher);
        let digest = hasher.finish();
        {
            let mut seen = self.seen.lock().unwrap();
            if seen.len() > 20_000 {
                seen.clear();
            }
            if seen.insert(doc.event_id.clone(), digest) == Some(digest) {
                return;
            }
        }
        if let Err(e) = self.engine.lock().unwrap().put(doc) {
            tracing::warn!("could not index a message: {e}");
        }
    }

    fn remove(&self, event_id: &str) {
        self.seen.lock().unwrap().remove(event_id);
        if let Err(e) = self.engine.lock().unwrap().remove(event_id) {
            tracing::warn!("could not remove a message from the index: {e}");
        }
    }
}

#[derive(Default)]
struct Running {
    flush: Option<JoinHandle<()>>,
    history: Option<JoinHandle<()>>,
    handlers: Option<(Client, Vec<EventHandlerHandle>)>,
}

#[derive(Default)]
pub struct SearchState {
    handle: Mutex<Option<Arc<SearchHandle>>>,
    /// The history pass is reading rooms.
    reading_history: Arc<AtomicBool>,
    running: tokio::sync::Mutex<Running>,
}

impl SearchState {
    fn current(&self) -> Option<Arc<SearchHandle>> {
        self.handle.lock().unwrap().clone()
    }

    /// Stop indexing and write what is pending. The index stays on disk.
    pub async fn detach(&self) {
        let mut running = self.running.lock().await;
        for task in [running.flush.take(), running.history.take()]
            .into_iter()
            .flatten()
        {
            task.abort();
        }
        self.reading_history.store(false, Ordering::SeqCst);
        if let Some((client, handles)) = running.handlers.take() {
            for h in handles {
                client.remove_event_handler(h);
            }
        }
        if let Some(handle) = self.handle.lock().unwrap().take()
            && let Err(e) = handle.engine.lock().unwrap().flush()
        {
            tracing::warn!("could not save the search index: {e}");
        }
    }
}

/// Feed a message the timeline is showing to the index. Called for every item
/// the UI is sent, which covers history the user scrolls through.
pub fn observe(app: &AppHandle, room_id: &str, view: &TimelineItemView) {
    let Some(handle) = app.state::<SearchState>().current() else {
        return;
    };
    if let Some(doc) = view.searchable(room_id) {
        handle.index(doc);
    } else if let Some(id) = view.redacted_event_id() {
        handle.remove(id);
    }
}

/// The text of a message worth searching: its body, or a media caption.
fn searchable_text(msgtype: &MessageType) -> Option<String> {
    let text = match msgtype {
        MessageType::Text(t) => t.body.as_str(),
        MessageType::Notice(t) => t.body.as_str(),
        MessageType::Emote(t) => t.body.as_str(),
        MessageType::Image(c) => c.caption()?,
        MessageType::Video(c) => c.caption()?,
        MessageType::Audio(c) => c.caption()?,
        MessageType::File(c) => c.caption()?,
        _ => return None,
    };
    Some(text.to_owned())
}

/// Older clients put the quoted message in front of a reply: drop it.
fn without_reply_fallback(body: &str) -> &str {
    if !body.starts_with("> ") {
        return body;
    }
    match body.split_once("\n\n") {
        Some((_, rest)) => rest,
        None => body,
    }
}

/// The index entry of a message event. An edit becomes the new text of the
/// message it edits.
fn doc_of(room_id: &str, ev: &OriginalSyncRoomMessageEvent) -> Option<Doc> {
    let (event_id, msgtype, reply) = match &ev.content.relates_to {
        Some(Relation::Replacement(r)) => (r.event_id.to_string(), &r.new_content.msgtype, false),
        Some(Relation::Reply { .. }) => (ev.event_id.to_string(), &ev.content.msgtype, true),
        _ => (ev.event_id.to_string(), &ev.content.msgtype, false),
    };
    let text = searchable_text(msgtype)?;
    let body = if reply {
        without_reply_fallback(&text).to_owned()
    } else {
        text
    };
    Some(Doc {
        event_id,
        room_id: room_id.to_owned(),
        sender: ev.sender.to_string(),
        ts: u64::from(ev.origin_server_ts.0),
        body,
    })
}

fn index_dir(app: &AppHandle, account: &str) -> CmdResult<PathBuf> {
    Ok(session::store_dir(
        &app.path().app_data_dir().map_err(err)?,
        account,
    ))
}

#[derive(Serialize, Clone)]
struct IndexProgress {
    indexed: usize,
    running: bool,
    rooms_done: usize,
    rooms_total: usize,
}

/// Turn the index on (or off and delete it) for the active account, start
/// following new messages, and optionally read recent history in the
/// background.
#[tauri::command]
pub async fn start_search_index(
    app: AppHandle,
    auth: State<'_, AppState>,
    search: State<'_, SearchState>,
    enabled: bool,
    history: bool,
) -> CmdResult<()> {
    let client = auth.client.lock().await.clone().ok_or("Not signed in")?;
    let account = auth.active_account_id().await.ok_or("Not signed in")?;
    let log = index_dir(&app, &account)?.join(LOG_NAME);

    if !enabled {
        search.detach().await;
        let _ = std::fs::remove_file(&log);
        return Ok(());
    }

    let mut running = search.running.lock().await;
    let attached = search.current().is_some_and(|h| h.account == account);
    if !attached {
        drop(running);
        search.detach().await;
        running = search.running.lock().await;
        let engine = tauri::async_runtime::spawn_blocking({
            let log = log.clone();
            move || Engine::open(Some(&log), CODEC)
        })
        .await
        .map_err(err)?
        .map_err(err)?;
        let handle = Arc::new(SearchHandle {
            account,
            engine: Mutex::new(engine),
            seen: Mutex::new(HashMap::new()),
        });
        *search.handle.lock().unwrap() = Some(handle.clone());
        running.handlers = Some((client.clone(), register_handlers(&client, &handle)));
        running.flush = Some(tauri::async_runtime::spawn(flush_task(handle)));
    }
    if history && !search.reading_history.swap(true, Ordering::SeqCst) {
        let handle = search.current().ok_or("The search index is not open")?;
        let flag = search.reading_history.clone();
        running.history = Some(tauri::async_runtime::spawn(async move {
            history_task(app, client, handle).await;
            flag.store(false, Ordering::SeqCst);
        }));
    }
    Ok(())
}

fn register_handlers(client: &Client, handle: &Arc<SearchHandle>) -> Vec<EventHandlerHandle> {
    let messages = client.add_event_handler({
        let handle = handle.clone();
        move |ev: SyncRoomMessageEvent, room: Room| {
            let handle = handle.clone();
            async move {
                if let SyncRoomMessageEvent::Original(ev) = ev
                    && let Some(doc) = doc_of(room.room_id().as_str(), &ev)
                {
                    handle.index(doc);
                }
            }
        }
    });
    let redactions = client.add_event_handler({
        let handle = handle.clone();
        move |ev: SyncRoomRedactionEvent, room: Room| {
            let handle = handle.clone();
            async move {
                if let SyncRoomRedactionEvent::Original(ev) = ev {
                    let rules = room.clone_info().room_version_rules_or_default();
                    handle.remove(ev.redacts(&rules.redaction).as_str());
                }
            }
        }
    });
    vec![messages, redactions]
}

async fn flush_task(handle: Arc<SearchHandle>) {
    loop {
        tokio::time::sleep(FLUSH_EVERY).await;
        let handle = handle.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            if let Err(e) = handle.engine.lock().unwrap().flush() {
                tracing::warn!("could not save the search index: {e}");
            }
        })
        .await;
    }
}

/// Read each room's recent history, slowly, and index it.
async fn history_task(app: AppHandle, client: Client, handle: Arc<SearchHandle>) {
    let rooms: Vec<Room> = client
        .joined_rooms()
        .into_iter()
        .filter(|r| r.state() == RoomState::Joined && !r.is_space())
        .collect();
    let total = rooms.len();
    let oldest = u64::from(MilliSecondsSinceUnixEpoch::now().0)
        .saturating_sub(HISTORY_DAYS * 24 * 3600 * 1000);
    let progress = |done: usize, running: bool| {
        let indexed = handle.engine.lock().unwrap().len();
        let _ = app.emit(
            "search-index",
            IndexProgress {
                indexed,
                running,
                rooms_done: done,
                rooms_total: total,
            },
        );
    };
    progress(0, true);
    for (i, room) in rooms.iter().enumerate() {
        index_room_history(&handle, room, oldest).await;
        progress(i + 1, i + 1 < total);
    }
    progress(total, false);
}

async fn index_room_history(handle: &Arc<SearchHandle>, room: &Room, oldest: u64) {
    let room_id = room.room_id().to_string();
    let mut from: Option<String> = None;
    let mut seen = 0usize;
    // Edits met on the way back: the original they replace must not undo them.
    let mut edited: HashSet<String> = HashSet::new();
    while seen < HISTORY_MESSAGES_PER_ROOM {
        let mut options = MessagesOptions::backward();
        options.from = from.clone();
        options.limit = UInt::from(100u8);
        let Ok(page) = room.messages(options).await else {
            return;
        };
        let _ = handle.engine.lock().unwrap().flush();
        let mut reached_cutoff = false;
        for event in &page.chunk {
            let Ok(AnySyncTimelineEvent::MessageLike(AnySyncMessageLikeEvent::RoomMessage(
                SyncMessageLikeEvent::Original(msg),
            ))) = event.raw().deserialize()
            else {
                continue;
            };
            seen += 1;
            if u64::from(msg.origin_server_ts.0) < oldest {
                reached_cutoff = true;
            }
            let Some(doc) = doc_of(&room_id, &msg) else {
                continue;
            };
            if matches!(msg.content.relates_to, Some(Relation::Replacement(_))) {
                edited.insert(doc.event_id.clone());
            } else if edited.contains(&doc.event_id) {
                continue;
            }
            let known = handle.engine.lock().unwrap().contains(&doc.event_id);
            if !known {
                handle.index(doc);
            }
        }
        from = page.end;
        if from.is_none() || page.chunk.is_empty() || reached_cutoff {
            return;
        }
        tokio::time::sleep(HISTORY_PAUSE).await;
    }
}

/// A search result, with the names to show.
#[derive(Serialize)]
pub struct SearchHitView {
    event_id: String,
    room_id: String,
    room_name: String,
    /// Who the conversation is with, when it is with one person.
    dm_user: Option<String>,
    sender: String,
    sender_name: Option<String>,
    timestamp: u64,
    body: String,
    /// `[start, end)` UTF-16 ranges of `body` that matched.
    highlights: Vec<(usize, usize)>,
}

/// How a result names its room: the name to show, and who the conversation is
/// with when it is with one person (still, after they left). A room nothing
/// can name is called `UNNAMED_ROOM`, never by its ID.
async fn hit_room(room: &Room) -> (String, Option<String>) {
    let label = room_label(room).await;
    let dm_user = match crate::rooms::dm_user(room).await {
        Some(id) => Some(id),
        None => label
            .as_ref()
            .and_then(|l| Some(l.former.as_ref()?.user_id.clone())),
    };
    (
        label.map_or_else(|| UNNAMED_ROOM.to_owned(), |l| l.name),
        dm_user.map(|id| id.to_string()),
    )
}

/// Search the messages of one room, or of all of them, best matches first.
#[tauri::command]
pub async fn search_messages(
    auth: State<'_, AppState>,
    search: State<'_, SearchState>,
    query: String,
    room_id: Option<String>,
) -> CmdResult<Vec<SearchHitView>> {
    let client = auth.client.lock().await.clone().ok_or("Not signed in")?;
    let handle = search.current().ok_or("Search is turned off")?;
    if let Some(id) = &room_id {
        RoomId::parse(id).map_err(err)?;
    }
    let hits = tauri::async_runtime::spawn_blocking(move || {
        let mut engine = handle.engine.lock().unwrap();
        // Show what has just arrived too.
        engine.flush().map_err(err)?;
        engine
            .search(&query, room_id.as_deref(), RESULT_LIMIT)
            .map_err(err)
    })
    .await
    .map_err(err)??;

    let mut names: HashMap<(String, String), Option<String>> = HashMap::new();
    let mut out = Vec::new();
    for hit in hits {
        let Ok(id) = RoomId::parse(&hit.room_id) else {
            continue;
        };
        // Rooms we have left don't show up.
        let Some(room) = client
            .get_room(&id)
            .filter(|r| r.state() == RoomState::Joined)
        else {
            continue;
        };
        let key = (hit.room_id.clone(), hit.sender.clone());
        if !names.contains_key(&key) {
            let name = match <&matrix_sdk::ruma::UserId>::try_from(hit.sender.as_str()) {
                Ok(user) => match room.get_member_no_sync(user).await {
                    Ok(Some(m)) => m.display_name().map(str::to_owned),
                    _ => None,
                },
                Err(_) => None,
            };
            names.insert(key.clone(), name);
        }
        let (room_name, dm_user) = hit_room(&room).await;
        out.push(SearchHitView {
            room_name,
            dm_user,
            sender_name: names.get(&key).cloned().flatten(),
            event_id: hit.event_id,
            room_id: hit.room_id,
            sender: hit.sender,
            timestamp: hit.ts,
            body: hit.body,
            highlights: hit.highlights,
        });
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct IndexStatus {
    enabled: bool,
    indexed: usize,
}

#[tauri::command]
pub async fn search_status(search: State<'_, SearchState>) -> CmdResult<IndexStatus> {
    Ok(match search.current() {
        Some(h) => IndexStatus {
            enabled: true,
            indexed: h.engine.lock().unwrap().len(),
        },
        None => IndexStatus {
            enabled: false,
            indexed: 0,
        },
    })
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{room_id, user_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    /// A conversation with Maya, who may have left; an empty room; and one with
    /// a name.
    async fn rooms(server: &MatrixMockServer, client: &Client) -> Vec<Room> {
        let me = client.user_id().unwrap().to_owned();
        let maya = user_id!("@maya:hs.org");
        let mut made = Vec::new();
        for (id, with_maya, left, name) in [
            (room_id!("!dm:hs.org"), true, false, None),
            (room_id!("!left:hs.org"), true, true, None),
            (room_id!("!nobody:hs.org"), false, false, None),
            (room_id!("!named:hs.org"), false, false, Some("Book club")),
        ] {
            let f = EventFactory::new().room(id).sender(&me);
            let mut builder = JoinedRoomBuilder::new(id).add_state_event(f.member(&me));
            if with_maya {
                let member = f.member(maya).sender(maya).display_name("Maya");
                builder = builder.add_state_event(if left { member.leave() } else { member });
            }
            if let Some(name) = name {
                builder = builder.add_state_event(f.room_name(name));
            }
            made.push(server.sync_room(client, builder).await);
        }
        server
            .mock_sync()
            .ok_and_run(client, |sync| {
                sync.add_custom_global_account_data(serde_json::json!({
                    "type": "m.direct",
                    "content": { maya.as_str(): ["!dm:hs.org", "!left:hs.org"] },
                }));
            })
            .await;
        made
    }

    /// Nothing can name an invitation that says nothing about its room.
    #[tokio::test]
    async fn a_room_nothing_can_name_is_unnamed() {
        use matrix_sdk_test::InvitedRoomBuilder;

        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = server
            .sync_room(&client, InvitedRoomBuilder::new(room_id!("!bare:hs.org")))
            .await;
        let (name, person) = hit_room(&room).await;
        assert_eq!((name.as_str(), person), (UNNAMED_ROOM, None));
        assert!(!name.contains("bare:hs.org"));
    }

    #[tokio::test]
    async fn a_result_names_the_person_of_a_chat_and_never_a_room_id() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let rooms = rooms(&server, &client).await;

        let (name, person) = hit_room(&rooms[0]).await;
        assert_eq!(person.as_deref(), Some("@maya:hs.org"));
        assert_eq!(name, "Maya");

        // She left: it is still the chat with her.
        let (name, person) = hit_room(&rooms[1]).await;
        assert_eq!(person.as_deref(), Some("@maya:hs.org"));
        assert_eq!(name, "Maya");

        // Nobody named it: what the room list says, never the room ID.
        let (name, person) = hit_room(&rooms[2]).await;
        assert_eq!((name.as_str(), person), ("Empty room", None));

        let (name, person) = hit_room(&rooms[3]).await;
        assert_eq!((name.as_str(), person), ("Book club", None));
    }
}
