//! What a room we may not be in looks like, for links that lead to it.

use matrix_sdk::{
    Client, RoomState,
    ruma::{
        OwnedServerName, RoomOrAliasId,
        events::room::MediaSource,
        room::{JoinRuleSummary, RoomType},
    },
};
use serde::Serialize;
use tauri::State;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

/// Servers asked at most: the SDK asks each of them.
const MAX_VIA: usize = 5;

#[derive(Serialize)]
pub struct RoomPreview {
    room_id: String,
    name: Option<String>,
    topic: Option<String>,
    /// JSON-encoded `MediaSource`, for `media://`.
    avatar: Option<String>,
    members: u64,
    is_space: bool,
    /// public | knock | other: knock rooms are asked to, not joined.
    join_rule: &'static str,
    /// joined | invited | knocked | banned, or null for a room we are not in.
    membership: Option<&'static str>,
}

/// Ask the homeserver about a room, by ID or address. This changes nothing:
/// joining is a command of its own.
#[tauri::command]
pub async fn room_preview(
    auth: State<'_, AppState>,
    target: String,
    via: Vec<String>,
) -> CmdResult<RoomPreview> {
    let client = auth
        .client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())?;
    preview(&client, &target, &via).await
}

async fn preview(client: &Client, target: &str, via: &[String]) -> CmdResult<RoomPreview> {
    let id = <&RoomOrAliasId>::try_from(target)
        .map_err(|_| format!("\"{target}\" is not a room address (like #room:server.org)"))?;
    let via: Vec<_> = via
        .iter()
        .filter_map(|server| OwnedServerName::try_from(server.as_str()).ok())
        .take(MAX_VIA)
        .collect();
    let found = client
        .get_room_preview(id, via)
        .await
        .map_err(|e| e.to_string())?;
    Ok(RoomPreview {
        room_id: found.room_id.to_string(),
        name: found.name.or(found.canonical_alias.map(|a| a.to_string())),
        topic: found.topic.filter(|t| !t.trim().is_empty()),
        avatar: found
            .avatar_url
            .and_then(|url| serde_json::to_string(&MediaSource::Plain(url)).ok()),
        members: found.num_joined_members,
        is_space: found.room_type == Some(RoomType::Space),
        join_rule: match found.join_rule {
            Some(JoinRuleSummary::Public) => "public",
            Some(JoinRuleSummary::Knock | JoinRuleSummary::KnockRestricted(_)) => "knock",
            _ => "other",
        },
        membership: match found.state {
            Some(RoomState::Joined) => Some("joined"),
            Some(RoomState::Invited) => Some("invited"),
            Some(RoomState::Knocked) => Some("knocked"),
            Some(RoomState::Banned) => Some("banned"),
            Some(RoomState::Left) | None => None,
        },
    })
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{ruma::room_id, test_utils::mocks::MatrixMockServer};

    use super::*;

    #[tokio::test]
    async fn previews_a_room_we_are_not_in() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room_id = room_id!("!elsewhere:hs.org");
        server
            .mock_room_summary()
            .ok(room_id)
            .expect(1)
            .mount()
            .await;

        let found = preview(&client, room_id.as_str(), &["hs.org".to_owned()])
            .await
            .unwrap();
        assert_eq!(found.room_id, room_id.as_str());
        assert_eq!(found.members, 1);
        assert_eq!(found.join_rule, "public");
        assert_eq!(found.membership, None);
    }

    #[tokio::test]
    async fn a_joined_room_is_known_without_asking() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room_id = room_id!("!here:hs.org");
        server.sync_joined_room(&client, room_id).await;
        let found = preview(&client, room_id.as_str(), &[]).await.unwrap();
        assert_eq!(found.membership, Some("joined"));
    }

    #[tokio::test]
    async fn what_is_not_a_room_is_refused() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        for target in ["", "garden", "@maya:hs.org", "https://example.org"] {
            assert!(preview(&client, target, &[]).await.is_err(), "{target}");
        }
    }
}
