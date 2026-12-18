//! Links to rooms and messages, to share with people. The SDK adds which
//! servers know the room: a room ID alone doesn't say where to find it.

use matrix_sdk::{
    Client, Room,
    ruma::{EventId, RoomId},
};
use tauri::State;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

async fn get_room(auth: &AppState, room_id: &str) -> CmdResult<Room> {
    let client: Client = auth
        .client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())?;
    let room_id = RoomId::parse(room_id).map_err(err)?;
    client
        .get_room(&room_id)
        .ok_or_else(|| "Unknown room".to_owned())
}

async fn link_to_room(room: &Room) -> CmdResult<String> {
    Ok(room.matrix_to_permalink().await.map_err(err)?.to_string())
}

async fn link_to_message(room: &Room, event_id: &str) -> CmdResult<String> {
    let event_id = EventId::parse(event_id).map_err(err)?;
    let link = room.matrix_to_event_permalink(event_id).await;
    Ok(link.map_err(err)?.to_string())
}

/// A matrix.to link to a room or a space: by its address when it has one.
#[tauri::command]
pub async fn room_link(auth: State<'_, AppState>, room_id: String) -> CmdResult<String> {
    link_to_room(&get_room(&auth, &room_id).await?).await
}

/// A matrix.to link to one message, for people in the room.
#[tauri::command]
pub async fn message_link(
    auth: State<'_, AppState>,
    room_id: String,
    event_id: String,
) -> CmdResult<String> {
    link_to_message(&get_room(&auth, &room_id).await?, &event_id).await
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{ruma::user_id, test_utils::mocks::MatrixMockServer};
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    /// Since room version 12 a room ID names no server.
    #[tokio::test]
    async fn links_say_which_server_knows_the_room() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room_id = RoomId::parse("!n8f893n9nASDLKJasdlkjASDlkjasdlkjasdlkjasdl").unwrap();
        let f = EventFactory::new().room(&room_id);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(&room_id)
                    .add_state_event(f.member(user_id!("@maya:hs.org"))),
            )
            .await;

        let to_room = link_to_room(&room).await.unwrap();
        assert!(to_room.starts_with("https://matrix.to/#/"), "{to_room}");
        assert!(to_room.ends_with("?via=hs.org"), "{to_room}");
        let to_message = link_to_message(&room, "$event").await.unwrap();
        assert!(to_message.ends_with("/$event?via=hs.org"), "{to_message}");
    }
}
