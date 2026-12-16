//! Opening a thread with all its replies.
//!
//! The SDK keeps its own stored copy of each thread, fed by sync, and opening a
//! thread starts from the end of that copy. Two things make it incomplete:
//!
//! - Each sync that skipped messages leaves a gap, which cuts the copy into
//!   pieces. One pagination loads one piece, or only closes a gap, so
//!   [`load_all`] keeps going until the root.
//! - Replies that sync skipped without delivering any reply of that thread leave
//!   no gap at all. The copy then looks complete, and paginating never asks the
//!   server. [`refresh_if_stale`] finds that out and starts the copy over.

use std::{sync::Arc, time::Duration};

use matrix_sdk::{
    Room,
    event_cache::ThreadEventCache,
    room::{IncludeRelations, RelationsOptions},
    ruma::{EventId, OwnedEventId, events::relation::RelationType, uint},
};
use matrix_sdk_base::linked_chunk::{LinkedChunkId, Update};
use matrix_sdk_ui::timeline::{self, RoomExt, Timeline, TimelineFocus};

/// Events requested per pagination.
const PAGINATION_BATCH: u16 = 40;
/// Upper bound on paginations for one thread, in case a server never says that
/// the start is reached.
const MAX_PAGINATIONS: usize = 500;
/// How long opening a thread may wait for the server before showing the stored
/// copy as it is (offline, slow server).
const STALE_CHECK_TIMEOUT: Duration = Duration::from_secs(3);

type Error = Box<dyn std::error::Error + Send + Sync>;

/// The timeline of a thread, starting with the end of the stored copy.
pub async fn build(room: &Room, thread_id: &EventId) -> Result<Arc<Timeline>, timeline::Error> {
    match tokio::time::timeout(STALE_CHECK_TIMEOUT, newest_replies(room, thread_id)).await {
        Ok(Ok(newest)) => {
            if let Err(e) = refresh_if_stale(room, thread_id, newest).await {
                tracing::warn!("could not refresh thread {thread_id}: {e}");
            }
        }
        Ok(Err(e)) => tracing::warn!("could not check thread {thread_id} for new replies: {e}"),
        Err(_) => tracing::warn!("checking thread {thread_id} for new replies timed out"),
    }
    Ok(Arc::new(
        room.timeline_builder()
            .with_focus(TimelineFocus::Thread {
                thread_id: thread_id.to_owned(),
            })
            .build()
            .await?,
    ))
}

/// Load the thread back to its root. The timeline updates as pieces arrive.
pub async fn load_all(timeline: &Timeline) -> Result<(), timeline::Error> {
    for _ in 0..MAX_PAGINATIONS {
        if timeline.paginate_backwards(PAGINATION_BATCH).await? {
            return Ok(());
        }
    }
    tracing::warn!("gave up loading a thread before reaching its start");
    Ok(())
}

/// The thread's most recent replies, as the server has them.
async fn newest_replies(
    room: &Room,
    thread_id: &EventId,
) -> Result<Vec<OwnedEventId>, matrix_sdk::Error> {
    let options = RelationsOptions {
        limit: Some(uint!(100)),
        include_relations: IncludeRelations::RelationsOfType(RelationType::Thread),
        ..Default::default()
    };
    let relations = room.relations(thread_id.to_owned(), options).await?;
    Ok(relations
        .chunk
        .iter()
        .filter_map(|event| event.event_id().map(ToOwned::to_owned))
        .collect())
}

/// Forget the stored copy of the thread when it misses one of its `newest`
/// replies, so that it is loaded from the server again. The messages themselves
/// stay stored: the room uses them too.
///
/// The thread must not be open: the SDK only reloads a thread nobody listens to.
async fn refresh_if_stale(
    room: &Room,
    thread_id: &EventId,
    newest: Vec<OwnedEventId>,
) -> Result<(), Error> {
    let client = room.client();
    let stored_id = LinkedChunkId::Thread(room.room_id(), thread_id);
    // Creates the in-memory copy if needed, so that it is the one reloaded below.
    let (cache, _handles) = client
        .event_cache()
        .ok_or("the event cache is off")?
        .thread(room.room_id(), thread_id)
        .await?;
    {
        let lock = client.event_cache_store().lock().await?;
        let store = lock.as_clean().ok_or("the event store is in use")?;
        let expected = newest.len();
        let known = store.filter_duplicated_events(stored_id, newest).await?;
        if known.len() == expected {
            return Ok(());
        }
        tracing::info!(
            "thread {thread_id} misses {} replies, reloading it",
            expected - known.len()
        );
        store
            .handle_linked_chunk_updates(stored_id, vec![Update::Clear])
            .await?;
    }
    unload(&cache).await
}

/// Make the in-memory copy of a thread follow the cleared store. The SDK has no
/// direct call for it, but reloads a thread when its last listener goes away.
async fn unload(cache: &ThreadEventCache) -> Result<(), Error> {
    for _ in 0..100 {
        let (events, listener) = cache.subscribe().await?;
        drop(listener);
        if events.is_empty() {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    Err("the previous copy is still in use".into())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use matrix_sdk::{
        Client,
        ruma::{RoomId, event_id, events::AnySyncTimelineEvent, room_id, serde::Raw, user_id},
        test_utils::mocks::{MatrixMockServer, RoomRelationsResponseTemplate},
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    const ROOT: &str = "$root";

    fn room() -> &'static RoomId {
        room_id!("!a:b.c")
    }

    fn factory() -> EventFactory {
        EventFactory::new()
            .room(room())
            .sender(user_id!("@alice:b.c"))
    }

    fn reply(n: usize) -> Raw<AnySyncTimelineEvent> {
        let id = OwnedEventId::try_from(format!("$r{n}")).unwrap();
        factory()
            .text_msg(format!("reply {n}"))
            .event_id(&id)
            .in_thread(event_id!("$root"), event_id!("$root"))
            .into()
    }

    /// The server's copy of the thread: the root and replies 1 to `count`.
    async fn serve_thread(server: &MatrixMockServer, count: usize) {
        server
            .mock_room_event()
            .match_event_id()
            .ok(factory()
                .text_msg("root")
                .event_id(event_id!("$root"))
                .into())
            .mount()
            .await;
        let newest_first = (1..=count)
            .rev()
            .map(|n| reply(n).cast_unchecked())
            .collect::<Vec<Raw<matrix_sdk::ruma::events::AnyTimelineEvent>>>();
        server
            .mock_room_relations()
            .ok(RoomRelationsResponseTemplate::default().events(newest_first))
            .mount()
            .await;
    }

    /// Open the thread like the panel does, close it, and say what it showed.
    async fn open(client: &Client) -> Vec<String> {
        let room = client.get_room(room()).unwrap();
        let thread_id = EventId::parse(ROOT).unwrap();
        let timeline = build(&room, &thread_id).await.unwrap();
        load_all(&timeline).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let shown = timeline
            .items()
            .await
            .iter()
            .filter_map(|i| Some(i.as_event()?.event_id()?.to_string()))
            .collect();
        drop(timeline);
        // Let the SDK unload the thread, as it does between two openings.
        tokio::time::sleep(Duration::from_millis(200)).await;
        shown
    }

    fn expected(count: usize) -> Vec<String> {
        std::iter::once(ROOT.to_owned())
            .chain((1..=count).map(|n| format!("$r{n}")))
            .collect()
    }

    /// Each sync that skipped messages leaves a gap in the stored thread, so
    /// reopening starts from the last piece only.
    #[tokio::test]
    async fn reopened_thread_shows_replies_from_before_a_sync_gap() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        client.event_cache().unwrap();
        server.sync_joined_room(&client, room()).await;
        serve_thread(&server, 4).await;
        assert_eq!(open(&client).await, expected(4));

        for n in 5..=6 {
            server
                .sync_room(
                    &client,
                    JoinedRoomBuilder::new(room())
                        .add_timeline_event(reply(n))
                        .set_timeline_limited()
                        .set_timeline_prev_batch(format!("gap{n}")),
                )
                .await;
        }
        assert_eq!(open(&client).await, expected(6));
        assert_eq!(open(&client).await, expected(6));
    }

    /// Replies the sync skipped entirely leave no trace in the stored thread,
    /// which then looks complete with only its root.
    #[tokio::test]
    async fn reopened_thread_shows_replies_the_sync_never_delivered() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.sync_joined_room(&client, room()).await;
        {
            let before = server.mock_room_relations();
            let _guard = before
                .ok(RoomRelationsResponseTemplate::default())
                .mount_as_scoped()
                .await;
            server
                .mock_room_event()
                .match_event_id()
                .ok(factory()
                    .text_msg("root")
                    .event_id(event_id!("$root"))
                    .into())
                .mount()
                .await;
            assert_eq!(open(&client).await, expected(0));
        }

        serve_thread(&server, 3).await;
        assert_eq!(open(&client).await, expected(3));
    }

    /// Without the server, the stored copy is still shown.
    #[tokio::test]
    async fn reopened_thread_shows_the_stored_copy_when_offline() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.sync_joined_room(&client, room()).await;
        serve_thread(&server, 3).await;
        assert_eq!(open(&client).await, expected(3));

        server.server().reset().await;
        assert_eq!(open(&client).await, expected(3));
    }
}
