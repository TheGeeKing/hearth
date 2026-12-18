//! Telling the homeserver what we have read, publicly or privately. Every read
//! receipt the app sends goes through here.

use matrix_sdk::{
    Client, room::Receipts, ruma::api::MatrixVersion,
    ruma::api::client::receipt::create_receipt::v3::ReceiptType,
};
use matrix_sdk_ui::timeline::{Error, Timeline};

/// Mark everything in the room as read. A private receipt clears the unread
/// state on the account's own devices without showing anyone else; if the
/// server refuses it, nothing public is sent instead.
pub async fn mark_read(timeline: &Timeline, private: bool) -> Result<(), Error> {
    let receipt = if private {
        ReceiptType::ReadPrivate
    } else {
        ReceiptType::Read
    };
    timeline.mark_as_read(receipt).await?;
    // A read receipt does not move the fully-read marker, which only the account
    // itself sees and which the "N new messages since ..." bar is drawn from:
    // without this it stays on the first message ever seen as unread. It also
    // covers the case where the newest message is our own (the read receipt is
    // then redirected to an older one and often not sent at all).
    if let Some(latest) = timeline.latest_event_id().await {
        timeline
            .send_multiple_receipts(Receipts::new().fully_read_marker(latest))
            .await?;
    }
    Ok(())
}

/// Whether the account's homeserver knows private read receipts.
pub async fn private_supported(client: &Client) -> Result<bool, matrix_sdk::HttpError> {
    let supported = client.supported_versions().await?;
    Ok(supported.versions.iter().any(|v| *v >= MatrixVersion::V1_4)
        || supported
            .features
            .iter()
            .any(|f| f.as_str() == "org.matrix.msc2285.stable"))
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        Room,
        ruma::{
            RoomId, event_id,
            events::receipt::{ReceiptThread, ReceiptType as SyncedType},
            room_id, user_id,
        },
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};
    use matrix_sdk_ui::timeline::RoomExt;

    use super::*;

    fn room() -> &'static RoomId {
        room_id!("!a:b.c")
    }

    /// A room with one unread message from someone else.
    async fn unread_room(server: &MatrixMockServer, client: &Client) -> Room {
        client.event_cache().unwrap();
        let f = EventFactory::new()
            .room(room())
            .sender(user_id!("@maya:b.c"));
        server
            .sync_room(
                client,
                JoinedRoomBuilder::new(room())
                    .add_timeline_event(f.text_msg("hello").event_id(event_id!("$hello"))),
            )
            .await
    }

    /// What was sent: the type of each receipt, and each fully-read marker.
    async fn sent(server: &MatrixMockServer) -> Vec<String> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .iter()
            .filter_map(|r| {
                let path = r.url.path();
                if path.ends_with("/read_markers") {
                    let body: serde_json::Value = r.body_json().unwrap();
                    return Some(body.to_string());
                }
                let (_, receipt) = path.split_once("/receipt/")?;
                Some(receipt.split('/').next()?.to_owned())
            })
            .collect()
    }

    async fn accept_everything(server: &MatrixMockServer) {
        for kind in [ReceiptType::Read, ReceiptType::ReadPrivate] {
            server.mock_send_receipt(kind).ok().mount().await;
        }
        server.mock_send_read_markers().ok().mount().await;
    }

    #[tokio::test]
    async fn a_private_receipt_never_comes_with_a_public_one() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = unread_room(&server, &client).await;
        let timeline = room.timeline().await.unwrap();

        // Refused by the server: the public one is not tried instead.
        assert!(mark_read(&timeline, true).await.is_err());
        assert!(sent(&server).await.iter().all(|s| s == "m.read.private"));

        server.server().reset().await;
        accept_everything(&server).await;
        mark_read(&timeline, true).await.unwrap();
        assert_eq!(
            sent(&server).await,
            ["m.read.private", r#"{"m.fully_read":"$hello"}"#]
        );
    }

    #[tokio::test]
    async fn receipts_are_public_by_default() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = unread_room(&server, &client).await;
        accept_everything(&server).await;
        mark_read(&room.timeline().await.unwrap(), false)
            .await
            .unwrap();
        assert_eq!(
            sent(&server).await,
            ["m.read", r#"{"m.fully_read":"$hello"}"#]
        );
    }

    /// The other devices learn it from the server's copy, like this one does.
    #[tokio::test]
    async fn a_private_receipt_clears_the_unread_count() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = unread_room(&server, &client).await;
        let count = async |expected: u64| {
            for _ in 0..100 {
                if room.num_unread_messages() == expected {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            assert_eq!(room.num_unread_messages(), expected);
        };
        count(1).await;
        let receipt = EventFactory::new()
            .read_receipts()
            .add(
                event_id!("$hello"),
                client.user_id().unwrap(),
                SyncedType::ReadPrivate,
                ReceiptThread::Unthreaded,
            )
            .into_event();
        server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room.room_id()).add_receipt(receipt),
            )
            .await;
        count(0).await;
    }

    #[tokio::test]
    async fn an_old_server_has_no_private_receipts() {
        for (version, expected) in [("v1.3", false), ("v1.4", true)] {
            let server = MatrixMockServer::new().await;
            server
                .mock_versions()
                .with_versions(vec![version])
                .ok()
                .mount()
                .await;
            let client = server.client_builder().no_server_versions().build().await;
            assert_eq!(private_supported(&client).await.unwrap(), expected);
        }
    }
}
