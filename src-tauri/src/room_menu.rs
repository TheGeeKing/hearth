//! What the right-click menu of a room, a conversation or a space needs to know
//! beyond the room list, and the few things only done from there: spaces a room
//! is in, marking a room as a direct message, and what leaving would cause.

use matrix_sdk::{
    Client, Room, RoomMemberships,
    ruma::{
        OwnedUserId, RoomId, UserId,
        events::{StateEventType, SyncStateEvent, space::child::SpaceChildEventContent},
    },
};
use matrix_sdk_base::deserialized_responses::SyncOrStrippedState;
use matrix_sdk_ui::spaces::{Error as SpaceError, SpaceService};
use serde::Serialize;
use tauri::State;

use crate::{auth::AppState, rooms::dm_user};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

fn get_room(client: &Client, room_id: &str) -> CmdResult<Room> {
    let room_id = RoomId::parse(room_id).map_err(err)?;
    client
        .get_room(&room_id)
        .ok_or_else(|| "Unknown room".to_owned())
}

/// A joined space whose list of rooms we may change.
#[derive(Serialize, Debug, PartialEq)]
pub struct EditableSpace {
    room_id: String,
    /// The room is in it.
    contains: bool,
}

#[derive(Serialize)]
pub struct RoomMenuInfo {
    can_invite: bool,
    /// For a space: we may add rooms to it and take them out (send `m.space.child`).
    can_edit_space: bool,
    /// One other person, and not marked as a direct message yet.
    can_be_dm: bool,
    /// Where the room can be put; always empty for a space or a conversation.
    spaces: Vec<EditableSpace>,
    /// For a conversation with one person: we have verified who they are.
    verified: bool,
    /// For a conversation with one person: what they send is hidden from us.
    ignored: bool,
}

/// Whether `space` lists this room. A child event with an empty `via` means
/// the room was removed.
pub(crate) async fn lists(space: &Room, room_id: &RoomId) -> bool {
    let event = space
        .get_state_event_static_for_key::<SpaceChildEventContent, _>(room_id)
        .await
        .ok()
        .flatten()
        .and_then(|raw| raw.deserialize().ok());
    matches!(
        event,
        Some(SyncOrStrippedState::Sync(SyncStateEvent::Original(e))) if !e.content.via.is_empty()
    )
}

async fn editable_spaces(client: &Client, room_id: &RoomId) -> Vec<EditableSpace> {
    let Some(me) = client.user_id() else {
        return Vec::new();
    };
    let mut spaces = Vec::new();
    for space in client.joined_space_rooms() {
        let levels = space.power_levels_or_default().await;
        if levels.user_can_send_state(me, StateEventType::SpaceChild) {
            spaces.push(EditableSpace {
                contains: lists(&space, room_id).await,
                room_id: space.room_id().to_string(),
            });
        }
    }
    spaces
}

/// Reads only what this device already has: the menu waits for it to open.
async fn menu_info(client: &Client, room: &Room) -> CmdResult<RoomMenuInfo> {
    let me = client.user_id().ok_or("Not signed in")?;
    let is_dm = room.direct_targets_length() > 0;
    let person = dm_user(room).await;
    let (mut verified, mut ignored) = (false, false);
    if let Some(person) = &person {
        let identity = client.encryption().get_user_identity(person).await;
        verified = identity.ok().flatten().is_some_and(|i| i.is_verified());
        ignored = client.is_user_ignored(person).await;
    }
    Ok(RoomMenuInfo {
        can_invite: room.power_levels_or_default().await.user_can_invite(me),
        can_edit_space: room.is_space()
            && room
                .power_levels_or_default()
                .await
                .user_can_send_state(me, StateEventType::SpaceChild),
        can_be_dm: !is_dm && !room.is_space() && room.active_members_count() == 2,
        spaces: if is_dm || room.is_space() {
            Vec::new()
        } else {
            editable_spaces(client, room.room_id()).await
        },
        verified,
        ignored,
    })
}

/// What we may do with this room, for its menu. No request is made.
#[tauri::command]
pub async fn room_menu_info(auth: State<'_, AppState>, room_id: String) -> CmdResult<RoomMenuInfo> {
    let client = current_client(&auth).await?;
    menu_info(&client, &get_room(&client, &room_id)?).await
}

/// Mark a room as a direct message with the people in it, or as an ordinary
/// room. Only this account sees the difference.
#[tauri::command]
pub async fn set_room_direct(
    auth: State<'_, AppState>,
    room_id: String,
    direct: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    room.set_is_direct(direct).await.map_err(err)
}

pub(crate) async fn put_in_space(
    client: &Client,
    space: &Room,
    child: &Room,
    inside: bool,
) -> CmdResult<()> {
    let (space_id, child_id) = (space.room_id().to_owned(), child.room_id().to_owned());
    // Adding it again would lose its place in the space.
    if lists(space, &child_id).await == inside {
        return Ok(());
    }
    let service = SpaceService::new(client.clone()).await;
    let result = if inside {
        service.add_child_to_space(child_id, space_id).await
    } else {
        service.remove_child_from_space(child_id, space_id).await
    };
    match result {
        // The space lists the room as asked. The room not naming the space is a detail.
        Err(SpaceError::UpdateInverseRelationship(e)) => {
            tracing::warn!("could not change the parent space of a room: {e}");
            Ok(())
        }
        other => other.map_err(err),
    }
}

/// Put a room in a space, or take it out.
#[tauri::command]
pub async fn set_space_child(
    auth: State<'_, AppState>,
    space_id: String,
    room_id: String,
    inside: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let space = get_room(&client, &space_id)?;
    let child = get_room(&client, &room_id)?;
    put_in_space(&client, &space, &child, inside).await
}

#[derive(Serialize)]
pub struct LeaveInfo {
    /// Nobody staying could change people's ranks any more.
    last_admin: bool,
}

/// Whether the people who stay would be left without anyone able to give ranks.
/// When the members can't be read, no: a warning must not be a guess.
async fn is_last_admin(room: &Room) -> bool {
    let me = room.own_user_id();
    let levels = room.power_levels_or_default().await;
    let may_give_ranks =
        |user: &UserId| levels.user_can_send_state(user, StateEventType::RoomPowerLevels);
    if room.active_members_count() < 2 || !may_give_ranks(me) {
        return false;
    }
    let others: Vec<OwnedUserId> = levels
        .users
        .keys()
        .cloned()
        .chain(room.creators().into_iter().flatten())
        .filter(|user| user != me && may_give_ranks(user))
        .collect();
    let someone_stays = async || {
        for user in &others {
            if let Ok(Some(member)) = room.get_member_no_sync(user).await
                && RoomMemberships::JOIN.matches(member.membership())
            {
                return true;
            }
        }
        false
    };
    // Often known already. Otherwise the server has the whole list.
    if someone_stays().await {
        return false;
    }
    if !room.are_members_synced() {
        if let Err(e) = room.sync_members().await {
            tracing::warn!("could not read who is in the room to leave: {e}");
            return false;
        }
        if someone_stays().await {
            return false;
        }
    }
    true
}

/// What to warn about before leaving this room.
#[tauri::command]
pub async fn leave_info(auth: State<'_, AppState>, room_id: String) -> CmdResult<LeaveInfo> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    Ok(LeaveInfo {
        last_admin: is_last_admin(&room).await,
    })
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{
            Int, OwnedServerName, RoomVersionId, event_id,
            events::room::power_levels::RoomPowerLevelsEventContent, int, room_id,
            room_version_rules::AuthorizationRules, user_id,
        },
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    const MAYA: &str = "@maya:hs.org";

    fn maya() -> OwnedUserId {
        UserId::parse(MAYA).unwrap()
    }

    /// A joined space where we have this rank, listing `children` (with or
    /// without a server to find them: without means removed).
    async fn space(
        server: &MatrixMockServer,
        client: &Client,
        id: &RoomId,
        rank: i32,
        children: &[(&RoomId, bool)],
    ) -> Room {
        let me = client.user_id().unwrap();
        let f = EventFactory::new().room(id).sender(me);
        let mut builder = JoinedRoomBuilder::new(id)
            .add_state_event(f.create(me, RoomVersionId::V11).with_space_type())
            .add_state_event(f.member(me))
            .add_state_event(
                f.power_levels()
                    .set_users([(me.to_owned(), Int::from(rank))]),
            );
        for (child, listed) in children {
            let mut event = SpaceChildEventContent::new(Vec::new());
            if *listed {
                event.via = vec![OwnedServerName::try_from("hs.org").unwrap()];
            }
            builder = builder.add_state_event(f.event(event).state_key(child.as_str()));
        }
        server.sync_room(client, builder).await
    }

    #[tokio::test]
    async fn the_menu_knows_the_spaces_we_may_change() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let room_id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(room_id).sender(&me);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(f.member(&me))
                    .add_state_event(f.member(user_id!("@maya:hs.org")))
                    .set_joined_members_count(2),
            )
            .await;
        space(
            &server,
            &client,
            room_id!("!in:hs.org"),
            100,
            &[(room_id, true)],
        )
        .await;
        space(
            &server,
            &client,
            room_id!("!out:hs.org"),
            100,
            &[(room_id, false)],
        )
        .await;
        space(
            &server,
            &client,
            room_id!("!theirs:hs.org"),
            0,
            &[(room_id, true)],
        )
        .await;

        let mut info = menu_info(&client, &room).await.unwrap();
        info.spaces.sort_by(|a, b| a.room_id.cmp(&b.room_id));
        let found: Vec<_> = info
            .spaces
            .iter()
            .map(|s| (s.room_id.as_str(), s.contains))
            .collect();
        assert_eq!(found, [("!in:hs.org", true), ("!out:hs.org", false)]);
        assert!(info.can_invite && info.can_be_dm);
    }

    #[tokio::test]
    async fn only_who_may_list_rooms_can_edit_a_space() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let admin = space(&server, &client, room_id!("!admin:hs.org"), 100, &[]).await;
        let guest = space(&server, &client, room_id!("!guest:hs.org"), 0, &[]).await;
        assert!(menu_info(&client, &admin).await.unwrap().can_edit_space);
        assert!(!menu_info(&client, &guest).await.unwrap().can_edit_space);
    }

    #[tokio::test]
    async fn the_menu_follows_the_rank_asked_to_invite() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let room_id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(room_id).sender(&me);
        let mut levels = RoomPowerLevelsEventContent::new(&AuthorizationRules::V11);
        levels.invite = int!(50);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(f.create(maya(), RoomVersionId::V11))
                    .add_state_event(f.member(&me))
                    .add_state_event(f.event(levels).state_key(""))
                    .set_joined_members_count(3),
            )
            .await;
        let info = menu_info(&client, &room).await.unwrap();
        assert!(!info.can_invite);
        assert!(!info.can_be_dm);
        assert!(info.spaces.is_empty());
    }

    #[tokio::test]
    async fn putting_a_room_where_it_already_is_asks_nothing() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server.mock_room_state_encryption().plain().mount().await;
        let room_id = room_id!("!r:hs.org");
        let me = client.user_id().unwrap().to_owned();
        let f = EventFactory::new().room(room_id).sender(&me);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(f.create(maya(), RoomVersionId::V11))
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(maya(), int!(100))])),
            )
            .await;
        let inside = space(
            &server,
            &client,
            room_id!("!in:hs.org"),
            100,
            &[(room_id, true)],
        )
        .await;
        let outside = space(&server, &client, room_id!("!out:hs.org"), 100, &[]).await;
        // One request in all: adding to the second space.
        server
            .mock_set_space_child()
            .ok(event_id!("$1").to_owned())
            .expect(1)
            .mount()
            .await;
        put_in_space(&client, &inside, &room, true).await.unwrap();
        put_in_space(&client, &outside, &room, false).await.unwrap();
        put_in_space(&client, &outside, &room, true).await.unwrap();
    }

    /// A room with Maya in it (or who has left), and these ranks.
    async fn room_with_maya(
        server: &MatrixMockServer,
        client: &Client,
        id: &RoomId,
        ours: i32,
        hers: i32,
        stays: bool,
    ) -> Room {
        use matrix_sdk::ruma::events::room::member::MembershipState;
        let me = client.user_id().unwrap().to_owned();
        let f = EventFactory::new().room(id).sender(&me);
        let hers_is = if stays {
            MembershipState::Join
        } else {
            MembershipState::Leave
        };
        let ranks = [(me.clone(), Int::from(ours)), (maya(), Int::from(hers))];
        let members = vec![
            f.member(&me).into_raw(),
            f.member(maya()).membership(hers_is).into_raw(),
        ];
        server
            .mock_get_members()
            .ok(members)
            .up_to_n_times(1)
            .mount()
            .await;
        server
            .sync_room(
                client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.create(&me, RoomVersionId::V11))
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users(ranks))
                    .set_joined_members_count(3),
            )
            .await
    }

    #[tokio::test]
    async fn leaving_warns_the_last_who_can_give_ranks() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        // The sync says nothing of Maya: the member list has to be asked for.
        for (n, (ours, hers, stays, last)) in [
            (100, 0, true, true),
            (100, 100, true, false),
            (100, 100, false, true),
            (0, 0, true, false),
        ]
        .into_iter()
        .enumerate()
        {
            let id = RoomId::parse(format!("!r{n}:hs.org")).unwrap();
            let server = &server;
            let room = room_with_maya(server, &client, &id, ours, hers, stays).await;
            assert_eq!(is_last_admin(&room).await, last, "case {n}");
        }
    }

    /// A room of ours, and two spaces: one that lists it and one that doesn't.
    async fn room_and_spaces(server: &MatrixMockServer, client: &Client) -> (Room, Room, Room) {
        let room_id = room_id!("!r:far.org");
        let me = client.user_id().unwrap().to_owned();
        let f = EventFactory::new().room(room_id).sender(&me);
        let room = server
            .sync_room(
                client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(f.create(&me, RoomVersionId::V11))
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(me.clone(), int!(100))])),
            )
            .await;
        let inside = space(
            server,
            client,
            room_id!("!in:hs.org"),
            100,
            &[(room_id, true)],
        )
        .await;
        let outside = space(server, client, room_id!("!out:hs.org"), 100, &[]).await;
        (room, inside, outside)
    }

    async fn state_puts(server: &MatrixMockServer) -> Vec<(String, serde_json::Value)> {
        server
            .server()
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| r.method.as_str() == "PUT" && r.url.path().contains("/state/"))
            .map(|r| {
                (
                    r.url.path().to_owned(),
                    serde_json::from_slice(&r.body).unwrap_or_default(),
                )
            })
            .collect()
    }

    #[tokio::test]
    async fn a_room_is_added_with_its_server_and_taken_out_with_an_empty_event() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (room, inside, outside) = room_and_spaces(&server, &client).await;
        server
            .mock_room_send_state()
            .ok(event_id!("$1"))
            .mount()
            .await;

        put_in_space(&client, &outside, &room, true).await.unwrap();
        let sent = state_puts(&server).await;
        let child = sent
            .iter()
            .find(|(path, _)| path.contains("m.space.child"))
            .expect("the space lists the room");
        assert!(child.0.contains("out"), "{child:?}");
        // A list of servers that is not empty: an empty one means removed.
        assert!(!child.1["via"].as_array().unwrap().is_empty(), "{child:?}");

        let before = sent.len();
        put_in_space(&client, &inside, &room, false).await.unwrap();
        let sent = state_puts(&server).await;
        let removal = &sent[before];
        assert!(removal.0.contains("m.space.child") && removal.0.contains("in"));
        assert_eq!(removal.1, serde_json::json!({}));
    }

    #[tokio::test]
    async fn a_change_the_server_refuses_is_an_error() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let (room, inside, outside) = room_and_spaces(&server, &client).await;
        server.mock_room_send_state().error500().mount().await;
        assert!(put_in_space(&client, &outside, &room, true).await.is_err());
        assert!(put_in_space(&client, &inside, &room, false).await.is_err());
    }
}
