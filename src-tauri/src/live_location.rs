//! Sharing where you are for a while (live location, MSC3672): a `beacon_info`
//! state event says you are sharing and until when, and `beacon` events carry
//! each position. Hearth sends a position only while it runs and the person
//! has a share going; stopping, or the time running out, ends it.

use matrix_sdk::{
    Client, Room,
    ruma::{RoomId, events::beacon_info::BeaconInfoEventContent},
};
use serde::Serialize;
use tauri::State;

use crate::{auth::AppState, locations::GeoPoint};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Shortest and longest share we start, in minutes.
const MIN_MINUTES: u32 = 1;
const MAX_MINUTES: u32 = 12 * 60;

/// How long a share runs, as the timeline shows it.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct LiveView {
    /// Still sharing: not stopped and not out of time.
    pub live: bool,
    /// Milliseconds since the Unix epoch.
    pub ends_at: u64,
    /// When the latest position arrived.
    pub updated_at: Option<u64>,
}

#[derive(Serialize)]
pub struct LiveShare {
    ends_at: u64,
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

fn ends_at(content: &BeaconInfoEventContent) -> u64 {
    let start = u64::from(content.ts.0);
    start.saturating_add(u64::try_from(content.timeout.as_millis()).unwrap_or(u64::MAX))
}

/// `geo:lat,lon;u=accuracy` for a position.
fn geo_uri(p: &GeoPoint) -> String {
    let mut uri = format!("geo:{:.6},{:.6}", p.lat, p.lon);
    if let Some(u) = p.accuracy {
        uri.push_str(&format!(";u={}", u.round()));
    }
    uri
}

/// Our own share in the room, when one is running.
#[tauri::command]
pub async fn live_share_status(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<Option<LiveShare>> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let me = client.user_id().ok_or("Not signed in")?;
    let event = room
        .get_state_event_static_for_key::<BeaconInfoEventContent, _>(me)
        .await
        .map_err(err)?
        .and_then(|raw| raw.deserialize().ok());
    Ok(event.and_then(|e| match e {
        matrix_sdk::deserialized_responses::SyncOrStrippedState::Sync(
            matrix_sdk::ruma::events::SyncStateEvent::Original(ev),
        ) if ev.content.is_live() => Some(LiveShare {
            ends_at: ends_at(&ev.content),
        }),
        _ => None,
    }))
}

/// Start sharing in the room for `minutes`. The first position follows with
/// `send_live_position`.
#[tauri::command]
pub async fn start_live_share(
    auth: State<'_, AppState>,
    room_id: String,
    minutes: u32,
    description: Option<String>,
) -> CmdResult<LiveShare> {
    if !(MIN_MINUTES..=MAX_MINUTES).contains(&minutes) {
        return Err("A share lasts between 1 minute and 12 hours".into());
    }
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let description = description
        .map(|d| d.trim().chars().take(100).collect::<String>())
        .filter(|d| !d.is_empty());
    room.start_live_location_share(u64::from(minutes) * 60_000, description)
        .await
        .map_err(|e| format!("Could not start sharing: {e}"))?;
    let started = u64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(err)?
            .as_millis(),
    )
    .map_err(err)?;
    Ok(LiveShare {
        ends_at: started + u64::from(minutes) * 60_000,
    })
}

/// Send where we are now to the share running in the room.
#[tauri::command]
pub async fn send_live_position(
    auth: State<'_, AppState>,
    room_id: String,
    lat: f64,
    lon: f64,
    accuracy: Option<f64>,
) -> CmdResult<()> {
    let p =
        crate::locations::point(lat, lon, accuracy).ok_or("Those coordinates are not on Earth")?;
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    room.send_location_beacon(geo_uri(&p))
        .await
        .map_err(|e| format!("Could not send the position: {e}"))?;
    Ok(())
}

/// Stop sharing in the room.
#[tauri::command]
pub async fn stop_live_share(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    room.stop_live_location_share()
        .await
        .map_err(|e| format!("Could not stop sharing: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_become_geo_uris() {
        let p = GeoPoint {
            lat: 48.8566,
            lon: 2.3522,
            accuracy: Some(19.6),
        };
        assert_eq!(geo_uri(&p), "geo:48.856600,2.352200;u=20");
        let p = GeoPoint {
            accuracy: None,
            ..p
        };
        assert_eq!(geo_uri(&p), "geo:48.856600,2.352200");
    }

    #[test]
    fn what_we_send_reads_back() {
        let p = GeoPoint {
            lat: -33.9,
            lon: 151.2,
            accuracy: Some(5.0),
        };
        assert_eq!(crate::locations::parse_geo_uri(&geo_uri(&p)), Some(p));
    }
}
