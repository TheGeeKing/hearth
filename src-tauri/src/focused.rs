//! Looking at one message and what was said around it, however old.
//!
//! This is a timeline of its own, beside the live one of the open room: it has
//! its own events (`focused-timeline`), and never sends a read receipt. It is
//! read-only: what changes a message goes through the live timeline, which may
//! not have it. Each view has a number, chosen by the UI, so that an update or
//! a command for a view that was replaced meanwhile can't reach another one.

use std::sync::Arc;

use futures_util::{StreamExt, pin_mut};
use matrix_sdk::{
    Room,
    ruma::{EventId, OwnedEventId, RoomId},
};
use matrix_sdk_ui::timeline::{
    Error, RoomExt, Timeline, TimelineEventFocusThreadMode, TimelineFocus,
    TimelineReadReceiptTracking,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State, async_runtime::JoinHandle};
use tokio::sync::Mutex;

use crate::{
    auth::AppState,
    diff::ListDiff,
    rooms::{ChatState, view_with_reply_fetch},
    timeline_view::TimelineItemView,
};

type CmdResult<T> = Result<T, String>;

/// Events asked for around the message, then per page in either direction.
const BATCH: u16 = 40;

struct Open {
    timeline: Arc<Timeline>,
    task: JoinHandle<()>,
}

#[derive(Default)]
struct Slot {
    /// The view the UI asked for last, until it closes it.
    wanted: Option<u64>,
    open: Option<Open>,
}

impl Slot {
    /// Forget the view that is open, and make this one the wanted one.
    fn want(&mut self, view: Option<u64>) {
        self.wanted = view;
        if let Some(open) = self.open.take() {
            open.task.abort();
        }
    }
}

/// The one focused view.
#[derive(Default)]
pub struct Focused(Mutex<Slot>);

impl Focused {
    /// Close whatever is open (used on sign-out).
    pub async fn shutdown(&self) {
        self.0.lock().await.want(None);
    }

    /// The UI asked for this view: any other one is replaced.
    async fn begin(&self, view: u64) {
        self.0.lock().await.want(Some(view));
    }

    /// The view opened for `view`, once the homeserver has answered. It stays
    /// only if `view` is still the one wanted (not closed or replaced
    /// meanwhile); `start` then runs its task. Otherwise nothing runs.
    async fn attach(
        &self,
        view: u64,
        timeline: Arc<Timeline>,
        start: impl FnOnce(Arc<Timeline>) -> JoinHandle<()>,
    ) -> bool {
        let mut slot = self.0.lock().await;
        if slot.wanted != Some(view) {
            return false;
        }
        slot.open = Some(Open {
            task: start(timeline.clone()),
            timeline,
        });
        true
    }

    /// Close `view`, unless another one has replaced it.
    async fn close(&self, view: u64) {
        let mut slot = self.0.lock().await;
        if slot.wanted == Some(view) {
            slot.want(None);
        }
    }

    async fn timeline(&self, view: u64) -> CmdResult<Arc<Timeline>> {
        let slot = self.0.lock().await;
        match &slot.open {
            Some(open) if slot.wanted == Some(view) => Ok(open.timeline.clone()),
            _ => Err("These messages are not open".to_owned()),
        }
    }
}

#[derive(Serialize, Clone)]
struct Update<'a> {
    view: u64,
    diffs: &'a [ListDiff<TimelineItemView>],
}

async fn build(room: &Room, target: OwnedEventId) -> Result<Arc<Timeline>, Error> {
    room.timeline_builder()
        .with_focus(TimelineFocus::Event {
            target,
            num_context_events: BATCH,
            thread_mode: TimelineEventFocusThreadMode::Automatic {
                hide_threaded_events: true,
            },
        })
        .track_read_marker_and_receipts(TimelineReadReceiptTracking::Disabled)
        .build()
        .await
        .map(Arc::new)
}

async fn watch(app: AppHandle, view: u64, timeline: Arc<Timeline>) {
    let me = timeline.room().own_user_id().to_owned();
    let mut requested = std::collections::HashSet::new();
    let mut show =
        |item: &_| view_with_reply_fetch(&timeline, &mut requested, item, &me).read_only();
    let emit = |diffs: &[ListDiff<TimelineItemView>]| {
        let _ = app.emit("focused-timeline", Update { view, diffs });
    };
    let (items, stream) = timeline.subscribe().await;
    emit(&[ListDiff::Reset {
        values: items.iter().map(|i| show(i)).collect(),
    }]);
    pin_mut!(stream);
    while let Some(diffs) = stream.next().await {
        let diffs: Vec<_> = diffs
            .into_iter()
            .map(|d| ListDiff::map(d, |i| show(&i)))
            .collect();
        emit(&diffs);
    }
}

/// Show a message of a room with what surrounds it, as `focused-timeline`
/// events marked with `view`. Fails if the homeserver doesn't give the message.
#[tauri::command]
pub async fn open_focused(
    app: AppHandle,
    auth: State<'_, AppState>,
    chat: State<'_, ChatState>,
    room_id: String,
    event_id: String,
    view: u64,
) -> CmdResult<()> {
    let client = auth
        .client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())?;
    let room_id = RoomId::parse(&room_id).map_err(|e| e.to_string())?;
    let target = EventId::parse(&event_id).map_err(|e| e.to_string())?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    chat.focused.begin(view).await;
    let timeline = build(&room, target).await.map_err(|e| e.to_string())?;
    // Closed, or replaced by another, while the homeserver was answering: then
    // nothing is shown, and that is no error.
    chat.focused
        .attach(view, timeline, |timeline| {
            tauri::async_runtime::spawn(watch(app, view, timeline))
        })
        .await;
    Ok(())
}

/// Load more messages, after or before those shown. Returns true at the end.
#[tauri::command]
pub async fn paginate_focused(
    chat: State<'_, ChatState>,
    view: u64,
    forwards: bool,
) -> CmdResult<bool> {
    let timeline = chat.focused.timeline(view).await?;
    if forwards {
        timeline.paginate_forwards(BATCH).await
    } else {
        timeline.paginate_backwards(BATCH).await
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_focused(chat: State<'_, ChatState>, view: u64) -> CmdResult<()> {
    chat.focused.close(view).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{event_id, room_id, user_id},
        test_utils::mocks::{MatrixMockServer, RoomContextResponseTemplate},
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    async fn bodies(timeline: &Timeline) -> Vec<String> {
        let items = timeline.items().await;
        items
            .iter()
            .filter_map(|i| Some(i.as_event()?.content().as_message()?.body().to_owned()))
            .collect()
    }

    #[tokio::test]
    async fn shows_what_surrounds_a_message_and_leaves_the_live_timeline_alone() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room_id = room_id!("!a:hs.org");
        let f = EventFactory::new()
            .room(room_id)
            .sender(user_id!("@maya:hs.org"));
        server.mock_room_state_encryption().plain().mount().await;
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_timeline_event(f.text_msg("new").event_id(event_id!("$new"))),
            )
            .await;
        let live = room.timeline().await.unwrap();
        assert_eq!(bodies(&live).await, ["new"]);

        server
            .mock_room_event_context()
            .ok(RoomContextResponseTemplate::new(
                f.text_msg("old").event_id(event_id!("$old")).into_event(),
            )
            .events_before(vec![
                f.text_msg("before")
                    .event_id(event_id!("$before"))
                    .into_event(),
            ])
            .events_after(vec![
                f.text_msg("after")
                    .event_id(event_id!("$after"))
                    .into_event(),
            ])
            .start("s")
            .end("e"))
            .expect(1)
            .mount()
            .await;
        let focused = build(&room, event_id!("$old").to_owned()).await.unwrap();
        assert_eq!(bodies(&focused).await, ["before", "old", "after"]);

        // What arrives meanwhile goes to the live timeline only.
        server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_timeline_event(f.text_msg("newer").event_id(event_id!("$newer"))),
            )
            .await;
        for _ in 0..100 {
            if bodies(&live).await.len() == 2 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(bodies(&live).await, ["new", "newer"]);
        assert_eq!(bodies(&focused).await, ["before", "old", "after"]);

        // Nothing told the server that anything was read.
        let requests = server.server().received_requests().await.unwrap();
        assert!(
            !requests
                .iter()
                .any(|r| r.url.path().contains("/receipt/")
                    || r.url.path().contains("/read_markers")),
        );
    }

    #[tokio::test]
    async fn a_message_the_server_does_not_give_is_an_error() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_room_state_encryption().plain().mount().await;
        let room = server
            .sync_joined_room(&client, room_id!("!a:hs.org"))
            .await;
        assert!(build(&room, event_id!("$gone").to_owned()).await.is_err());
    }

    /// A focused timeline around `$old`, from a server that has it.
    async fn focused_timeline() -> (MatrixMockServer, Arc<Timeline>) {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room_id = room_id!("!a:hs.org");
        let f = EventFactory::new()
            .room(room_id)
            .sender(user_id!("@maya:hs.org"));
        server.mock_room_state_encryption().plain().mount().await;
        let room = server.sync_joined_room(&client, room_id).await;
        server
            .mock_room_event_context()
            .ok(RoomContextResponseTemplate::new(
                f.text_msg("old").event_id(event_id!("$old")).into_event(),
            )
            .start("s")
            .end("e"))
            .mount()
            .await;
        let timeline = build(&room, event_id!("$old").to_owned()).await.unwrap();
        (server, timeline)
    }

    /// A task that never ends by itself; the flag says whether it was dropped.
    fn watcher(
        dropped: &Arc<std::sync::atomic::AtomicBool>,
    ) -> impl FnOnce(Arc<Timeline>) -> JoinHandle<()> {
        struct Flag(Arc<std::sync::atomic::AtomicBool>);
        impl Drop for Flag {
            fn drop(&mut self) {
                self.0.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let flag = Flag(dropped.clone());
        move |_| {
            tauri::async_runtime::spawn(async move {
                let _flag = flag;
                std::future::pending::<()>().await;
            })
        }
    }

    async fn settle() {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    fn is_dropped(flag: &Arc<std::sync::atomic::AtomicBool>) -> bool {
        flag.load(std::sync::atomic::Ordering::SeqCst)
    }

    #[tokio::test]
    async fn a_view_that_was_replaced_or_closed_meanwhile_is_not_shown() {
        let (_server, timeline) = focused_timeline().await;
        let focused = Focused::default();
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));

        // Replaced while the server was answering.
        focused.begin(1).await;
        focused.begin(2).await;
        assert!(!focused.attach(1, timeline.clone(), watcher(&flag)).await);
        settle().await;
        assert!(is_dropped(&flag), "its task never ran, or was stopped");
        assert!(focused.timeline(1).await.is_err());
        assert!(focused.timeline(2).await.is_err(), "2 is not open yet");

        // Closed while the server was answering.
        focused.close(2).await;
        assert!(!focused.attach(2, timeline.clone(), watcher(&flag)).await);
        assert!(focused.timeline(2).await.is_err());
    }

    #[tokio::test]
    async fn a_view_replaces_the_one_before_and_stops_its_task() {
        let (_server, timeline) = focused_timeline().await;
        let focused = Focused::default();
        let (first, second) = (
            Arc::new(std::sync::atomic::AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicBool::new(false)),
        );
        focused.begin(1).await;
        assert!(focused.attach(1, timeline.clone(), watcher(&first)).await);
        settle().await;
        assert!(!is_dropped(&first));
        assert!(focused.timeline(1).await.is_ok());

        focused.begin(2).await;
        settle().await;
        assert!(is_dropped(&first), "the old view's task was stopped");
        assert!(focused.timeline(1).await.is_err());

        assert!(focused.attach(2, timeline.clone(), watcher(&second)).await);
        // Closing the old one, late, leaves the newer one alone.
        focused.close(1).await;
        settle().await;
        assert!(!is_dropped(&second));
        assert!(focused.timeline(2).await.is_ok());

        focused.close(2).await;
        settle().await;
        assert!(is_dropped(&second));
    }

    /// Another view's pagination (or one after closing) reaches nothing.
    #[tokio::test]
    async fn only_the_open_view_can_be_used() {
        let (_server, timeline) = focused_timeline().await;
        let focused = Focused::default();
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        focused.begin(7).await;
        assert!(focused.attach(7, timeline, watcher(&flag)).await);
        assert!(focused.timeline(7).await.is_ok());
        let other = focused.timeline(8).await.err().unwrap();
        assert_eq!(other, "These messages are not open");
    }
}
