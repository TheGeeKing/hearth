//! What each rank may do in a room: the power level a room asks for to send
//! messages, invite, kick, ban, delete others' messages and change its
//! details. Ranks themselves are given to people in `membership`.

use matrix_sdk::{
    Client, Room,
    room::power_levels::RoomPowerLevelChanges,
    ruma::{RoomId, events::StateEventType},
};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::auth::AppState;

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
        }
    }
}

impl From<Requirements> for RoomPowerLevelChanges {
    fn from(r: Requirements) -> Self {
        Self {
            events_default: r.send_messages,
            invite: r.invite,
            kick: r.kick,
            ban: r.ban,
            redact: r.delete_messages,
            room_name: r.room_name,
            room_avatar: r.room_avatar,
            room_topic: r.room_topic,
            state_default: r.other_settings,
            ..RoomPowerLevelChanges::new()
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
    ];
    if all.into_iter().flatten().all(valid) {
        Ok(())
    } else {
        Err("A required rank must be between 0 and 100".into())
    }
}

async fn read(client: &Client, room: &Room) -> CmdResult<RoomPermissions> {
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    let can_edit = levels.user_can_send_state(me, StateEventType::RoomPowerLevels);
    let my_level = match levels.for_user(me) {
        matrix_sdk::ruma::events::room::power_levels::UserPowerLevel::Int(n) => Some(i64::from(n)),
        _ => None,
    };
    Ok(RoomPermissions {
        requirements: RoomPowerLevelChanges::from(levels).into(),
        can_edit,
        my_level,
    })
}

#[tauri::command]
pub async fn room_requirements(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<RoomPermissions> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    read(&client, &room).await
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
    room.apply_power_level_changes(change.into())
        .await
        .map_err(|e| format!("Could not change permissions: {e}"))?;
    read(&client, &room).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requirements_round_trip_through_sdk_changes() {
        let r = Requirements {
            send_messages: Some(0),
            kick: Some(50),
            other_settings: Some(100),
            ..Default::default()
        };
        let back = Requirements::from(RoomPowerLevelChanges::from(r.clone()));
        assert_eq!(back, r);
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
