//! Sending a message again after it failed.
//!
//! Messages wait in the SDK's queue of their room. A failure stops them in one
//! of two ways: one that may pass by itself (offline, server down) turns the
//! whole queue off, and any other parks the message at the head of the queue.
//! Either way the message is still there with its transaction ID, by which the
//! server recognises a message it already has: it is never sent as a new one.

use matrix_sdk_ui::timeline::{EventSendState, SendTarget, Timeline, TimelineEventItemId};
use tauri::State;

use crate::rooms::{ChatState, item_id, timeline_in};

type CmdResult<T> = Result<T, String>;

/// Try again to send one of our messages. A message that isn't marked as failed
/// (it is being sent, or went out meanwhile) is left alone. The messages that
/// wait behind it go out after it.
#[tauri::command]
pub async fn retry_send(
    chat: State<'_, ChatState>,
    room_id: String,
    item_ref: String,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    retry(&timeline, &item_id(&item_ref)?).await
}

/// For the end-to-end tests: whether the send queue of the room is on.
#[cfg(feature = "e2e")]
#[tauri::command]
pub async fn e2e_send_queue_enabled(
    chat: State<'_, ChatState>,
    room_id: String,
) -> CmdResult<bool> {
    Ok(timeline_in(&chat, &room_id, None)
        .await?
        .room()
        .send_queue()
        .is_enabled())
}

async fn retry(timeline: &Timeline, id: &TimelineEventItemId) -> CmdResult<()> {
    let failed = timeline
        .items()
        .await
        .iter()
        .filter_map(|item| item.as_event())
        .any(|event| {
            event.identifier() == *id
                && matches!(
                    event.send_state(),
                    Some(EventSendState::SendingFailed { .. })
                )
        });
    if failed {
        timeline
            .retry_send(id, SendTarget::Event)
            .await
            .map_err(|e| e.to_string())?;
    }
    // Also when it is not failed (any more): a reply lost on the way switches the queue off,
    // yet the message may have reached the server and come back by sync, where its echo is no
    // longer a failed one. The messages written since would wait behind the queue for good.
    timeline.room().send_queue().set_enabled(true);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{sync::Arc, time::Duration};

    use matrix_sdk::{
        ruma::{event_id, events::room::message::RoomMessageEventContent, room_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_ui::timeline::RoomExt;

    use super::*;

    /// "sending", "failed" or "sent", and the ID, of the only message.
    async fn state(timeline: &Timeline) -> (&'static str, TimelineEventItemId) {
        let items = timeline.items().await;
        let event = items.iter().find_map(|i| i.as_event()).unwrap();
        let state = match event.send_state() {
            Some(EventSendState::NotSentYet { .. }) => "sending",
            Some(EventSendState::SendingFailed { .. }) => "failed",
            _ => "sent",
        };
        (state, event.identifier())
    }

    async fn wait_for(timeline: &Timeline, wanted: &str) -> TimelineEventItemId {
        for _ in 0..200 {
            if !timeline.items().await.is_empty() {
                let (state, id) = state(timeline).await;
                if state == wanted {
                    return id;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the message never became \"{wanted}\"");
    }

    /// A message that fails with this status, then is retried by a double click.
    async fn fails_then_goes_out_once(status: u16) {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_room_state_encryption().plain().mount().await;
        let room = server
            .sync_joined_room(&client, room_id!("!a:hs.org"))
            .await;
        let timeline = Arc::new(room.timeline().await.unwrap());

        let id = {
            let _refused = server
                .mock_room_send()
                .respond_with_code_and_json(
                    status,
                    serde_json::json!({ "errcode": "M_UNKNOWN", "error": "no" }),
                )
                .mount_as_scoped()
                .await;
            timeline
                .send(RoomMessageEventContent::text_plain("hello").into())
                .await
                .unwrap();
            wait_for(&timeline, "failed").await
        };

        server
            .mock_room_send()
            .ok(event_id!("$sent"))
            .expect(1)
            .mount()
            .await;
        let (first, second) = tokio::join!(retry(&timeline, &id), retry(&timeline, &id));
        first.unwrap();
        second.unwrap();
        wait_for(&timeline, "sent").await;
        // And once more when it is too late.
        retry(&timeline, &id).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;

        // Every attempt, failed ones included, was for the same message.
        let mut sent: Vec<String> = server
            .server()
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| r.url.path().contains("/send/m.room.message/"))
            .map(|r| r.url.path().to_owned())
            .collect();
        sent.dedup();
        assert_eq!(sent.len(), 1, "{sent:?}");
    }

    #[tokio::test]
    async fn a_refused_message_goes_out_once() {
        fails_then_goes_out_once(413).await;
    }

    #[tokio::test]
    async fn a_message_the_server_was_down_for_goes_out_once() {
        fails_then_goes_out_once(500).await;
    }

    /// The reply to a send is lost, so the queue switches itself off, but the message had reached
    /// the server and comes back by sync: its echo is no longer a failed one in the timeline, yet
    /// the next messages still wait behind the switched-off queue. Retry must wake the queue.
    #[tokio::test]
    async fn retrying_a_message_that_came_back_by_sync_wakes_the_queue() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_room_state_encryption().plain().mount().await;
        let room = server
            .sync_joined_room(&client, room_id!("!a:hs.org"))
            .await;
        let timeline = Arc::new(room.timeline().await.unwrap());
        server
            .mock_room_send()
            .ok(event_id!("$sent"))
            .expect(1)
            .mount()
            .await;

        // What a recoverable failure does, then the next message.
        room.send_queue().set_enabled(false);
        timeline
            .send(RoomMessageEventContent::text_plain("next").into())
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;

        // The message of the Retry is gone from the timeline (it came back as a remote event).
        let gone = TimelineEventItemId::TransactionId("gone".into());
        retry(&timeline, &gone).await.unwrap();

        wait_for(&timeline, "sent").await;
        assert!(room.send_queue().is_enabled());
    }
}
