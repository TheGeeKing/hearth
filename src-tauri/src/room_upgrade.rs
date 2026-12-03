//! Moving a room to a newer room version. The server creates the new room,
//! copies the settings and tombstones the old one, which points to it.

use matrix_sdk::{
    Client, Room,
    ruma::{
        RoomId, RoomVersionId,
        api::client::{discovery::get_capabilities::v3::RoomVersionStability, room::upgrade_room},
        events::StateEventType,
    },
};
use serde::Serialize;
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

#[derive(Serialize)]
pub struct VersionOption {
    version: String,
    stable: bool,
}

#[derive(Serialize)]
pub struct UpgradeInfo {
    version: Option<String>,
    /// What the server uses for new rooms.
    default_version: String,
    available: Vec<VersionOption>,
    /// We may send the tombstone the upgrade ends with.
    can_upgrade: bool,
    /// Room id this room was replaced by, when it already was.
    successor: Option<String>,
    /// Room id of the room this one replaced.
    predecessor: Option<String>,
}

/// Version ids sort numerically where they can ("9" before "10").
fn version_key(v: &str) -> (u32, String) {
    (v.parse().unwrap_or(u32::MAX), v.to_owned())
}

#[tauri::command]
pub async fn room_upgrade_info(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<UpgradeInfo> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    let versions = client
        .homeserver_capabilities()
        .room_versions()
        .await
        .map_err(err)?;
    let mut available: Vec<VersionOption> = versions
        .available
        .iter()
        .map(|(version, stability)| VersionOption {
            version: version.to_string(),
            stable: matches!(stability, RoomVersionStability::Stable),
        })
        .collect();
    available.sort_by_key(|o| version_key(&o.version));
    Ok(UpgradeInfo {
        version: room.clone_info().room_version().map(|v| v.to_string()),
        default_version: versions.default.to_string(),
        available,
        can_upgrade: levels.user_can_send_state(me, StateEventType::RoomTombstone),
        successor: room.successor_room().map(|s| s.room_id.to_string()),
        predecessor: room.predecessor_room().map(|p| p.room_id.to_string()),
    })
}

/// Upgrade the room to `version` (the server's default when none is given).
/// Returns the new room's id.
#[tauri::command]
pub async fn upgrade_room(
    auth: State<'_, AppState>,
    room_id: String,
    version: Option<String>,
) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    if room.successor_room().is_some() {
        return Err("This room was already replaced".into());
    }
    let versions = client
        .homeserver_capabilities()
        .room_versions()
        .await
        .map_err(err)?;
    let version = match version {
        Some(v) => {
            let id = RoomVersionId::try_from(v.as_str()).map_err(err)?;
            if !versions.available.contains_key(&id) {
                return Err(format!("This server doesn't offer room version {v}"));
            }
            id
        }
        None => versions.default,
    };
    let response = client
        .send(upgrade_room::v3::Request::new(
            room.room_id().to_owned(),
            version,
        ))
        .await
        .map_err(|e| format!("Could not upgrade the room: {e}"))?;
    Ok(response.replacement_room.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_sort_numerically() {
        let mut v = ["10", "2", "9", "org.example"].map(String::from);
        v.sort_by_key(|s| version_key(s));
        assert_eq!(v, ["2", "9", "10", "org.example"]);
    }
}
