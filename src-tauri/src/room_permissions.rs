//! What each rank may do in a room: the power level a room asks for to send
//! messages, invite, kick, ban, delete others' messages and change its
//! details. Ranks themselves are given to people in `membership`.
//!
//! A change is made on the event the server has now, touching only what was
//! asked: our own copy waits for the next sync, so a second change made right
//! after a first would put the old levels back.

use matrix_sdk::{
    Client, Room,
    room::power_levels::RoomPowerLevelChanges,
    ruma::{
        RoomId, UserId,
        events::{
            StateEventType,
            room::power_levels::{
                RoomPowerLevels, RoomPowerLevelsEventContent, RoomPowerLevelsSource, UserPowerLevel,
            },
        },
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;

use crate::{
    auth::AppState,
    room_settings::{known_state, server_state},
};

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

/// Level needed for each action; the same names are used to change them.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
pub struct Requirements {
    send_messages: Option<i64>,
    invite: Option<i64>,
    kick: Option<i64>,
    ban: Option<i64>,
    delete_messages: Option<i64>,
    room_name: Option<i64>,
    room_avatar: Option<i64>,
    room_topic: Option<i64>,
    other_settings: Option<i64>,
    /// In a space: add and remove its rooms.
    space_rooms: Option<i64>,
}

#[derive(Serialize)]
pub struct RoomPermissions {
    #[serde(flatten)]
    requirements: Requirements,
    /// Whether we may change them.
    can_edit: bool,
    /// Highest level we may ask for (none for a room creator).
    my_level: Option<i64>,
}

impl From<RoomPowerLevelChanges> for Requirements {
    fn from(c: RoomPowerLevelChanges) -> Self {
        Self {
            send_messages: c.events_default,
            invite: c.invite,
            kick: c.kick,
            ban: c.ban,
            delete_messages: c.redact,
            room_name: c.room_name,
            room_avatar: c.room_avatar,
            room_topic: c.room_topic,
            other_settings: c.state_default,
            space_rooms: c.space_child,
        }
    }
}

impl Requirements {
    /// Put the levels that are set in the content of `m.room.power_levels`.
    fn write(&self, content: &mut Value) {
        let top = [
            ("events_default", self.send_messages),
            ("invite", self.invite),
            ("kick", self.kick),
            ("ban", self.ban),
            ("redact", self.delete_messages),
            ("state_default", self.other_settings),
        ];
        for (key, level) in top {
            if let Some(level) = level {
                content[key] = json!(level);
            }
        }
        let events = [
            ("m.room.name", self.room_name),
            ("m.room.avatar", self.room_avatar),
            ("m.room.topic", self.room_topic),
            ("m.space.child", self.space_rooms),
        ];
        for (event, level) in events {
            if let Some(level) = level {
                content["events"][event] = json!(level);
            }
        }
    }
}

/// Levels we accept: the named ranks and anything between, as Element allows.
fn valid(level: i64) -> bool {
    (0..=100).contains(&level)
}

fn check(r: &Requirements) -> CmdResult<()> {
    let all = [
        r.send_messages,
        r.invite,
        r.kick,
        r.ban,
        r.delete_messages,
        r.room_name,
        r.room_avatar,
        r.room_topic,
        r.other_settings,
        r.space_rooms,
    ];
    if all.into_iter().flatten().all(valid) {
        Ok(())
    } else {
        Err("A required rank must be between 0 and 100".into())
    }
}

const POWER_LEVELS: StateEventType = StateEventType::RoomPowerLevels;

/// What the content of `m.room.power_levels` means in this room.
fn levels_of(room: &Room, content: Value) -> CmdResult<RoomPowerLevels> {
    let content: RoomPowerLevelsEventContent = serde_json::from_value(content).map_err(err)?;
    let rules = room.clone_info().room_version_rules_or_default();
    Ok(RoomPowerLevels::new(
        RoomPowerLevelsSource::from(content),
        &rules.authorization,
        room.creators().unwrap_or_default(),
    ))
}

/// To show them.
async fn read_levels(room: &Room) -> CmdResult<RoomPowerLevels> {
    match known_state(room, POWER_LEVELS).await? {
        Some(content) => levels_of(room, content),
        None => room.power_levels().await.map_err(err),
    }
}

/// Change the event the server has, and return what it then says.
async fn change_levels(
    room: &Room,
    change: impl FnOnce(&mut Value, &RoomPowerLevels) -> CmdResult<()>,
) -> CmdResult<RoomPowerLevels> {
    let current = server_state(room, POWER_LEVELS)
        .await?
        // Writing one from scratch could take everybody's rank away.
        .ok_or("This room has no permissions to change")?;
    let levels = levels_of(room, current.clone())?;
    let mut content = current.clone();
    change(&mut content, &levels)?;
    if content != current {
        room.send_state_event_raw("m.room.power_levels", "", content.clone())
            .await
            .map_err(|e| format!("Could not change permissions: {e}"))?;
    }
    levels_of(room, content)
}

fn level_number(level: UserPowerLevel) -> Option<i64> {
    match level {
        UserPowerLevel::Int(n) => Some(i64::from(n)),
        _ => None,
    }
}

fn describe(me: &UserId, levels: RoomPowerLevels) -> RoomPermissions {
    RoomPermissions {
        can_edit: levels.user_can_send_state(me, POWER_LEVELS),
        my_level: level_number(levels.for_user(me)),
        requirements: RoomPowerLevelChanges::from(levels).into(),
    }
}

#[tauri::command]
pub async fn room_requirements(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<RoomPermissions> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    Ok(describe(room.own_user_id(), read_levels(&room).await?))
}

/// Change the listed requirements; fields left out are left alone.
#[tauri::command]
pub async fn update_room_permissions(
    auth: State<'_, AppState>,
    room_id: String,
    change: Requirements,
) -> CmdResult<RoomPermissions> {
    check(&change)?;
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let levels = change_levels(&room, |content, _| {
        change.write(content);
        Ok(())
    })
    .await?;
    Ok(describe(room.own_user_id(), levels))
}

#[cfg(test)]
mod tests {
    use super::*;

    use matrix_sdk::{
        ruma::{RoomVersionId, event_id, room_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    #[test]
    fn a_change_touches_only_what_was_asked() {
        let before = json!({
            "ban": 100, "users": { "@a:x": 100 }, "events": { "m.room.encryption": 100 },
            "notifications": { "room": 20 }, "org.example": true,
        });
        let mut content = before.clone();
        Requirements {
            kick: Some(0),
            room_topic: Some(50),
            space_rooms: Some(100),
            ..Default::default()
        }
        .write(&mut content);
        let mut expected = before;
        expected["kick"] = json!(0);
        expected["events"]["m.room.topic"] = json!(50);
        expected["events"]["m.space.child"] = json!(100);
        assert_eq!(content, expected);
    }

    /// A room whose server has `levels`, but where nothing was synced since it
    /// was created: like right after a change.
    async fn room_with(
        server: &MatrixMockServer,
        version: RoomVersionId,
        levels: impl FnOnce(&UserId) -> Value,
    ) -> Room {
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.create(&me, version))
                    .add_state_event(f.power_levels()),
            )
            .await;
        server
            .mock_get_room_state_event(&POWER_LEVELS, "")
            .ok_json(levels(&me))
            .mount()
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .mount()
            .await;
        room
    }

    async fn last_sent(server: &MatrixMockServer) -> Option<Value> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .iter()
            .rfind(|r| r.method.as_str() == "PUT")
            .map(|r| serde_json::from_slice(&r.body).unwrap())
    }

    #[tokio::test]
    async fn a_change_starts_from_what_the_server_has() {
        let server = MatrixMockServer::new().await;
        let room = room_with(
            &server,
            RoomVersionId::V10,
            |me| json!({ "ban": 100, "users": { me.as_str(): 100 } }),
        )
        .await;
        let levels = change_levels(&room, |content, _| {
            let kick = Requirements {
                kick: Some(0),
                ..Default::default()
            };
            kick.write(content);
            Ok(())
        })
        .await
        .unwrap();
        let sent = last_sent(&server).await.unwrap();
        // The local copy still says 50.
        assert_eq!((&sent["ban"], &sent["kick"]), (&json!(100), &json!(0)));
        assert_eq!(i64::from(levels.ban), 100);
        assert_eq!(i64::from(levels.kick), 0);
    }

    #[test]
    fn levels_are_bounded() {
        assert!(check(&Requirements::default()).is_ok());
        let high = Requirements {
            ban: Some(101),
            ..Default::default()
        };
        assert!(check(&high).is_err());
        let low = Requirements {
            invite: Some(-1),
            ..Default::default()
        };
        assert!(check(&low).is_err());
    }
}
