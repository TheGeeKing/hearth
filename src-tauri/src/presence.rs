//! Whether people are online. Sliding sync carries no presence, so this asks
//! the homeserver about the people on screen, a few at a time. Many servers
//! switch presence off; they answer with an error and nothing is shown.

use std::collections::HashMap;

use futures_util::{StreamExt, stream};
use matrix_sdk::ruma::{OwnedUserId, api::client::presence::get_presence, presence::PresenceState};
use serde::Serialize;
use tauri::State;

use crate::auth::AppState;

/// Most people asked about in one call, and how many requests run at once.
const MAX_USERS: usize = 60;
const PARALLEL: usize = 6;

#[derive(Serialize)]
pub struct PresenceView {
    /// online | away | offline
    state: &'static str,
    /// Milliseconds since the person last did something.
    last_active_ago: Option<u64>,
    status: Option<String>,
}

fn state_name(state: &PresenceState) -> &'static str {
    match state {
        PresenceState::Online => "online",
        PresenceState::Unavailable => "away",
        _ => "offline",
    }
}

/// Presence of each person the server will tell us about; the others are left
/// out of the answer.
#[tauri::command]
pub async fn user_presence(
    auth: State<'_, AppState>,
    user_ids: Vec<String>,
) -> Result<HashMap<String, PresenceView>, String> {
    let client = auth
        .client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())?;
    let ids: Vec<OwnedUserId> = user_ids
        .iter()
        .take(MAX_USERS)
        .filter_map(|id| OwnedUserId::try_from(id.as_str()).ok())
        .collect();
    let answers = stream::iter(ids)
        .map(|id| {
            let client = client.clone();
            async move {
                let response = client
                    .send(get_presence::v3::Request::new(id.clone()))
                    .await
                    .ok()?;
                Some((
                    id.to_string(),
                    PresenceView {
                        state: state_name(&response.presence),
                        last_active_ago: response
                            .last_active_ago
                            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)),
                        status: response.status_msg.filter(|s| !s.is_empty()),
                    },
                ))
            }
        })
        .buffer_unordered(PARALLEL)
        .filter_map(|answer| async move { answer })
        .collect::<HashMap<_, _>>()
        .await;
    Ok(answers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_states() {
        assert_eq!(state_name(&PresenceState::Online), "online");
        assert_eq!(state_name(&PresenceState::Unavailable), "away");
        assert_eq!(state_name(&PresenceState::Offline), "offline");
    }
}
