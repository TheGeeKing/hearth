//! Getting the state of a joined room that sync never sent.
//!
//! The room list syncs a window of the most recent rooms, no longer than the list was in the
//! answer before. When we join several rooms at once, one we were invited to can be outside the
//! window in the answer that covers our joining it. Synapse then takes the invitation for the last
//! time it sent the room, and later sends only what changed since: our own membership. Everything
//! older stays unknown for good: the rooms of a space, the power levels, the join rule.
//!
//! Such a room is told by its missing `m.room.create`, which every room has and sync always asks
//! for. Its state is then asked for with a sliding sync of that room alone, on a connection of its
//! own: the server has sent nothing there yet, so it sends everything, and the SDK takes it in as
//! it does any sync.

use std::{
    collections::{HashMap, HashSet},
    pin::pin,
    sync::Arc,
    time::Duration,
};

use futures_util::StreamExt;
use matrix_sdk::{
    Client, Room, RoomState,
    ruma::{
        OwnedRoomId,
        api::client::sync::sync_events::msc4186::request::RoomSubscription,
        events::{StateEventType, room::create::RoomCreateEventContent},
    },
};
use matrix_sdk_ui::sync_service::SyncService;
use tokio::sync::broadcast::error::RecvError;

/// Names the connection to the server. At most 16 characters.
const CONNECTION: &str = "room-state";

/// How long to wait for the state of a room.
const TIMEOUT: Duration = Duration::from_secs(20);

/// How many times a room is asked for before it is left as it is (until the next start).
const MAX_TRIES: u8 = 5;

/// What the room list asks for (`DEFAULT_REQUIRED_STATE` of the SDK's room list service, which is
/// private): this stands in for what it should have received.
const REQUIRED_STATE: &[(StateEventType, &str)] = &[
    (StateEventType::RoomName, ""),
    (StateEventType::RoomEncryption, ""),
    (StateEventType::RoomMember, "$LAZY"),
    (StateEventType::RoomMember, "$ME"),
    (StateEventType::RoomTopic, ""),
    (StateEventType::RoomAvatar, ""),
    (StateEventType::RoomCanonicalAlias, ""),
    (StateEventType::RoomPowerLevels, ""),
    (StateEventType::CallMember, "*"),
    (StateEventType::RoomJoinRules, ""),
    (StateEventType::RoomTombstone, ""),
    (StateEventType::RoomCreate, ""),
    (StateEventType::RoomHistoryVisibility, ""),
    (StateEventType::MemberHints, ""),
    (StateEventType::SpaceParent, "*"),
    (StateEventType::SpaceChild, "*"),
    (StateEventType::BeaconInfo, "*"),
    (StateEventType::RoomRetention, ""),
    (StateEventType::RoomImagePack, "*"),
];

/// Are we in this room without having its state?
async fn is_missing(room: &Room) -> bool {
    room.state() == RoomState::Joined
        && matches!(
            room.get_state_event_static::<RoomCreateEventContent>()
                .await,
            Ok(None)
        )
}

/// Ask the server for the room's state if we are in it and sync never sent it.
pub async fn complete(client: &Client, room: &Room) -> Result<(), String> {
    if !is_missing(room).await {
        return Ok(());
    }
    tracing::info!(
        "sync left out the state of {}, asking for it",
        room.room_id()
    );
    tokio::time::timeout(TIMEOUT, fetch(client, room))
        .await
        .map_err(|_| "The server took too long to answer".to_owned())?
        .map_err(|e| e.to_string())?;
    if is_missing(room).await {
        return Err("The server did not send the state of the room".into());
    }
    Ok(())
}

async fn fetch(client: &Client, room: &Room) -> matrix_sdk::Result<()> {
    let sync = client.sliding_sync(CONNECTION)?.build().await?;
    let mut wanted = RoomSubscription::default();
    wanted.required_state = REQUIRED_STATE
        .iter()
        .map(|(kind, key)| (kind.clone(), (*key).to_owned()))
        .collect();
    sync.add_room_subscriptions(&[room.room_id()], Some(wanted), false);
    // One answer: the first on a new connection holds the whole state.
    let mut answers = pin!(sync.sync());
    answers.next().await.transpose()?;
    Ok(())
}

/// Complete the rooms that miss their state: those stored that way by an earlier run, then each
/// one sync leaves like that. Ends with the service, of which it holds only a weak reference.
pub fn watch(client: &Client, service: &Arc<SyncService>) {
    let service = Arc::downgrade(service);
    let weak = client.downgrade();
    let mut updates = client.subscribe_to_all_room_updates();
    tauri::async_runtime::spawn(async move {
        // Rooms that need no other look, so that a new message costs no read of the store.
        let mut done: HashSet<OwnedRoomId> = HashSet::new();
        let mut tries: HashMap<OwnedRoomId, u8> = HashMap::new();
        let mut look_at: Option<Vec<OwnedRoomId>> = None;
        loop {
            {
                let Some(client) = weak.get().filter(|_| service.strong_count() > 0) else {
                    return;
                };
                let rooms = match look_at.take() {
                    Some(ids) => ids.iter().filter_map(|id| client.get_room(id)).collect(),
                    None => client.joined_rooms(),
                };
                for room in rooms {
                    let id = room.room_id();
                    if done.contains(id) {
                        continue;
                    }
                    if let Err(e) = complete(&client, &room).await {
                        tracing::warn!("could not get the state of {id}: {e}");
                        let tried = tries.entry(id.to_owned()).or_default();
                        *tried += 1;
                        if *tried < MAX_TRIES {
                            continue;
                        }
                    }
                    tries.remove(id);
                    done.insert(id.to_owned());
                }
            }
            match updates.recv().await {
                Ok(new) => {
                    // Out of the room, or not in it yet: joining it is a new start.
                    for id in (new.left.keys())
                        .chain(new.invited.keys())
                        .chain(new.knocked.keys())
                    {
                        done.remove(id);
                        tries.remove(id);
                    }
                    // Those that failed too: an answer to a sync means the server is back.
                    look_at = Some(new.joined.keys().chain(tries.keys()).cloned().collect());
                }
                // Anything may have happened in what was missed.
                Err(RecvError::Lagged(_)) => done.clear(),
                Err(RecvError::Closed) => return,
            }
        }
    });
}

#[cfg(test)]
pub(crate) mod tests {
    use matrix_sdk::{
        SlidingSyncList, SlidingSyncMode, ruma::RoomId, test_utils::mocks::MatrixMockServer,
    };
    use serde_json::{Value, json};
    use wiremock::ResponseTemplate;

    use super::*;
    use crate::rooms::space_children;

    const SPACE: &str = "!late:hs.org";

    fn event(kind: &str, key: &str, content: Value) -> Value {
        json!({
            "type": kind, "state_key": key, "content": content, "sender": "@maya:hs.org",
            "event_id": format!("${}{}:hs.org", kind.replace('.', "-"), key.replace([':', '@', '!'], "")),
            "origin_server_ts": 1,
        })
    }

    fn answer(space: Value) -> ResponseTemplate {
        ResponseTemplate::new(200)
            .set_body_json(json!({ "pos": "1", "lists": {}, "rooms": { SPACE: space } }))
    }

    fn my_join(client: &Client) -> Value {
        let me = client.user_id().unwrap().as_str();
        event("m.room.member", me, json!({ "membership": "join" }))
    }

    /// The whole state of the space, with one room in it.
    pub(crate) fn everything(client: &Client) -> ResponseTemplate {
        answer(json!({
            "initial": true,
            "required_state": [
                event("m.room.create", "", json!({ "type": "m.space", "room_version": "12" })),
                my_join(client),
                event("m.room.power_levels", "", json!({ "users": { "@maya:hs.org": 100 } })),
                event("m.space.child", "!one:hs.org", json!({ "via": ["hs.org"] })),
            ],
        }))
    }

    /// What the room list got from Synapse: the invitation, then our membership and nothing else.
    pub(crate) async fn joined_without_state(server: &MatrixMockServer, client: &Client) -> Room {
        let me = client.user_id().unwrap().as_str();
        let invitation = json!({
            "initial": true,
            "invite_state": [
                { "type": "m.room.create", "state_key": "", "sender": "@maya:hs.org", "content": { "type": "m.space", "room_version": "12" } },
                { "type": "m.room.member", "state_key": me, "sender": "@maya:hs.org", "content": { "membership": "invite" } },
            ],
        });
        for space in [invitation, json!({ "required_state": [my_join(client)] })] {
            let _scope = server
                .mock_sliding_sync()
                .respond_with(answer(space))
                .mount_as_scoped()
                .await;
            let list = SlidingSyncList::builder("all")
                .sync_mode(SlidingSyncMode::new_selective().range(0..=0));
            let sync = client.sliding_sync("list").unwrap().add_list(list);
            let sync = sync.build().await.unwrap();
            pin!(sync.sync()).next().await.unwrap().unwrap();
        }
        client.get_room(&RoomId::parse(SPACE).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn a_room_joined_without_its_state_gets_it_from_the_server() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let space = joined_without_state(&server, &client).await;
        assert_eq!(space.state(), RoomState::Joined);
        assert!(space_children(&space).await.is_empty());
        assert!(is_missing(&space).await);

        // Asked for once: the second time there is nothing to ask.
        server
            .mock_sliding_sync()
            .respond_with(everything(&client))
            .expect(1)
            .mount()
            .await;
        complete(&client, &space).await.unwrap();
        complete(&client, &space).await.unwrap();
        assert_eq!(space_children(&space).await, ["!one:hs.org"]);

        // For that room, with its children.
        let requests = server.server().received_requests().await.unwrap();
        let body: Value = requests.last().unwrap().body_json().unwrap();
        let state = body["room_subscriptions"][SPACE]["required_state"].as_array();
        assert!(
            state.unwrap().contains(&json!(["m.space.child", "*"])),
            "{body}"
        );
    }

    #[tokio::test]
    async fn a_server_that_still_leaves_the_state_out_is_an_error() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let space = joined_without_state(&server, &client).await;
        server
            .mock_sliding_sync()
            .respond_with(answer(json!({ "required_state": [my_join(&client)] })))
            .mount()
            .await;
        assert!(complete(&client, &space).await.is_err());
    }

    #[tokio::test]
    async fn the_watch_completes_a_room_left_that_way() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let space = joined_without_state(&server, &client).await;
        server
            .mock_sliding_sync()
            .respond_with(everything(&client))
            .mount()
            .await;
        let service = Arc::new(SyncService::builder(client.clone()).build().await.unwrap());
        watch(&client, &service);
        tokio::time::timeout(Duration::from_secs(10), async {
            while space_children(&space).await.is_empty() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the watch should get the state");
    }
}
