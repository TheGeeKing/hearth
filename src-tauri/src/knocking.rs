//! Asking to join a room that is not open to everyone ("knocking"), and
//! answering such requests as a room admin.

use matrix_sdk::{
    Client, Room, RoomMemberships, RoomState,
    ruma::{
        OwnedRoomOrAliasId, RoomId, UserId,
        events::room::member::{MembershipState, OriginalSyncRoomMemberEvent},
    },
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{
    auth::AppState,
    membership::{parse_join_target, server_membership},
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

/// Longest message sent with a request.
const MAX_REASON_CHARS: usize = 500;

fn clean_reason(reason: Option<String>) -> Option<String> {
    reason
        .map(|r| r.trim().chars().take(MAX_REASON_CHARS).collect::<String>())
        .filter(|r| !r.is_empty())
}

/// Ask to join a room (by address, ID or matrix.to link), with an optional
/// message for the people who decide. Returns the room ID.
#[tauri::command]
pub async fn knock_room(
    auth: State<'_, AppState>,
    target: String,
    reason: Option<String>,
) -> CmdResult<String> {
    let client = current_client(&auth).await?;
    let (target, via) = parse_join_target(&target)?;
    let id = OwnedRoomOrAliasId::try_from(target.as_str())
        .map_err(|_| format!("\"{target}\" is not a room address (like #room:server.org)"))?;
    let room = client
        .knock(id, clean_reason(reason), via)
        .await
        .map_err(|e| format!("Could not ask to join: {e}"))?;
    Ok(room.room_id().to_string())
}

/// Tell the page when the requests to join a room change (someone asks, or an
/// answer or a withdrawal takes one away), so it need not ask on a timer.
/// Register once per client; the event `knocks-changed` carries the room ID. Only
/// the account on screen speaks: the others have no page to tell.
pub fn register(client: &Client, app: AppHandle, account_id: String) {
    client.add_event_handler(move |event: OriginalSyncRoomMemberEvent, room: Room| {
        let app = app.clone();
        let account_id = account_id.clone();
        async move {
            // The cheap checks first: most member events have nothing to do with knocks.
            if !touches_knocks(&event) || !app.state::<AppState>().is_active(&account_id).await {
                return;
            }
            if may_answer_knocks(&room).await {
                let _ = app.emit("knocks-changed", room.room_id().as_str());
            }
        }
    });
}

/// Does this change of membership start or end a request to join?
fn touches_knocks(event: &OriginalSyncRoomMemberEvent) -> bool {
    let was_knocking = event
        .prev_content()
        .is_some_and(|before| before.membership == MembershipState::Knock);
    event.content.membership == MembershipState::Knock || was_knocking
}

/// Requests are only shown to those who may let people in.
async fn may_answer_knocks(room: &Room) -> bool {
    let Some(me) = room.client().user_id().map(ToOwned::to_owned) else {
        return false;
    };
    room.state() == RoomState::Joined
        && room
            .power_levels()
            .await
            .is_ok_and(|levels| levels.user_can_invite(&me))
}

#[derive(Serialize)]
pub struct KnockView {
    user_id: String,
    display_name: Option<String>,
    /// What they wrote when asking.
    reason: Option<String>,
}

#[derive(Serialize)]
pub struct KnockList {
    requests: Vec<KnockView>,
    /// We may invite, so we may accept; declining needs the right to remove.
    can_answer: bool,
}

/// Who is asking to join a room we are in.
async fn knock_list_in(room: &Room) -> CmdResult<KnockList> {
    let me = room.own_user_id();
    let levels = room.power_levels().await.map_err(err)?;
    let can_answer = levels.user_can_invite(me);
    if !can_answer {
        // Nothing to show, and no reason to read the member list.
        return Ok(KnockList {
            requests: Vec::new(),
            can_answer,
        });
    }
    let requests = room
        .members_no_sync(RoomMemberships::KNOCK)
        .await
        .map_err(err)?
        .into_iter()
        .map(|m| KnockView {
            user_id: m.user_id().to_string(),
            display_name: m.display_name().map(str::to_owned),
            reason: m.event().reason().map(str::to_owned),
        })
        .collect();
    Ok(KnockList {
        requests,
        can_answer,
    })
}

#[tauri::command]
pub async fn knock_requests(auth: State<'_, AppState>, room_id: String) -> CmdResult<KnockList> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    knock_list_in(&room).await
}

/// Let someone in (invite them), or turn the request down, optionally banning
/// them so they can't ask again. The server is asked first: another admin may
/// have answered already, and a kick or an invitation then hits a member.
/// Banning is for those who still ask or have left; someone who is in or
/// invited now was let in, and that is not undone from here.
async fn answer_knock_in(room: &Room, user: &UserId, accept: bool, ban: bool) -> CmdResult<()> {
    let membership = server_membership(room, user).await?;
    let asking = membership.as_deref() == Some("knock");
    if ban && !accept {
        if matches!(membership.as_deref(), Some("join" | "invite")) {
            return Err("This person was let in in the meantime".into());
        }
        return room.ban_user(user, None).await.map_err(err);
    }
    if !asking {
        return Err("This person isn't asking to join any more".into());
    }
    if accept {
        room.invite_user_by_id(user).await.map_err(err)
    } else {
        room.kick_user(user, None).await.map_err(err)
    }
}

#[tauri::command]
pub async fn answer_knock(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    accept: bool,
    ban: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let user = <&UserId>::try_from(user_id.as_str()).map_err(err)?;
    answer_knock_in(&room, user, accept, ban).await
}

/// Withdraw a request we made. Leaving is only for a room we are still
/// knocking on: the server is asked, so this never leaves a room we were let
/// into, nor turns down an invitation.
async fn cancel_knock_in(room: &Room) -> CmdResult<()> {
    match server_membership(room, room.own_user_id())
        .await?
        .as_deref()
    {
        Some("knock") => room.leave().await.map_err(err),
        _ => Err("You aren't asking to join this room any more".into()),
    }
}

#[tauri::command]
pub async fn cancel_knock(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    cancel_knock_in(&room).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member_event(membership: &str, before: Option<&str>) -> OriginalSyncRoomMemberEvent {
        let mut event = serde_json::json!({
            "type": "m.room.member",
            "event_id": "$m",
            "sender": "@maya:hs.org",
            "state_key": "@maya:hs.org",
            "origin_server_ts": 1_000,
            "content": { "membership": membership },
        });
        if let Some(before) = before {
            event["unsigned"] = serde_json::json!({ "prev_content": { "membership": before } });
        }
        serde_json::from_value(event).unwrap()
    }

    #[test]
    fn only_changes_to_or_from_a_request_count() {
        assert!(touches_knocks(&member_event("knock", None)));
        assert!(touches_knocks(&member_event("invite", Some("knock"))));
        assert!(touches_knocks(&member_event("leave", Some("knock"))));
        assert!(touches_knocks(&member_event("ban", Some("knock"))));
        assert!(!touches_knocks(&member_event("join", None)));
        assert!(!touches_knocks(&member_event("join", Some("invite"))));
        assert!(!touches_knocks(&member_event("leave", Some("join"))));
    }

    async fn room_where_invite_needs(
        rank: i32,
    ) -> (matrix_sdk::test_utils::mocks::MatrixMockServer, Room) {
        use matrix_sdk::{
            ruma::{
                RoomVersionId, events::room::power_levels::RoomPowerLevelsEventContent, room_id,
                room_version_rules::AuthorizationRules,
            },
            test_utils::mocks::MatrixMockServer,
        };
        use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let room_id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(room_id).sender(&me);
        let mut levels = RoomPowerLevelsEventContent::new(&AuthorizationRules::V11);
        levels.invite = rank.into();
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(
                        f.create(UserId::parse("@maya:hs.org").unwrap(), RoomVersionId::V11),
                    )
                    .add_state_event(f.member(&me))
                    .add_state_event(f.event(levels).state_key(""))
                    .set_joined_members_count(2),
            )
            .await;
        (server, room)
    }

    #[tokio::test]
    async fn requests_are_only_followed_where_we_may_answer_them() {
        // We are an ordinary member: a room that asks more than that is not ours to answer.
        let (_server, strict) = room_where_invite_needs(50).await;
        assert!(!may_answer_knocks(&strict).await);
        let (_server, open) = room_where_invite_needs(0).await;
        assert!(may_answer_knocks(&open).await);
    }

    #[test]
    fn reasons_are_trimmed_and_capped() {
        assert_eq!(clean_reason(None), None);
        assert_eq!(clean_reason(Some("   ".into())), None);
        assert_eq!(clean_reason(Some(" hi ".into())).as_deref(), Some("hi"));
        let long = clean_reason(Some("x".repeat(900))).unwrap();
        assert_eq!(long.chars().count(), MAX_REASON_CHARS);
    }

    use matrix_sdk::{
        ruma::{
            RoomVersionId, events::StateEventType,
            events::room::power_levels::RoomPowerLevelsEventContent, room_id, user_id,
        },
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, KnockedRoomBuilder, event_factory::EventFactory};

    const SAM: &str = "@sam:hs.org";

    /// A room where we have rank `mine` and inviting asks for 50, and where
    /// sam asks to join with a message. The server says sam's membership is
    /// `theirs`, which our own copy (a request) may be behind.
    async fn room_with_request(
        server: &MatrixMockServer,
        client: &Client,
        mine: i64,
        theirs: &str,
    ) -> Room {
        let me = client.user_id().unwrap().to_owned();
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let levels: RoomPowerLevelsEventContent = serde_json::from_value(serde_json::json!({
            "invite": 50, "kick": 50, "ban": 50, "users": { me.as_str(): mine },
        }))
        .unwrap();
        let room = server
            .sync_room(
                client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.create(&me, RoomVersionId::V10))
                    .add_state_event(f.member(&me))
                    .add_state_event(f.event(levels).state_key(""))
                    .add_state_event(
                        f.member(user_id!("@sam:hs.org"))
                            .sender(user_id!("@sam:hs.org"))
                            .membership(MembershipState::Knock)
                            .display_name("Sam")
                            .reason("I know Maya"),
                    ),
            )
            .await;
        server
            .mock_get_room_state_event(&StateEventType::RoomMember, SAM)
            .ok_json(serde_json::json!({ "membership": theirs }))
            .mount()
            .await;
        room
    }

    /// Bodies of the requests sent to the endpoint whose path ends with `tail`.
    async fn sent_to(server: &MatrixMockServer, tail: &str) -> Vec<serde_json::Value> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .iter()
            .filter(|r| r.url.path().ends_with(tail))
            .map(|r| serde_json::from_slice(&r.body).unwrap_or_default())
            .collect()
    }

    #[tokio::test]
    async fn requests_are_listed_for_those_who_may_answer_them() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_request(&server, &client, 50, "knock").await;
        let list = knock_list_in(&room).await.unwrap();
        assert!(list.can_answer);
        assert_eq!(list.requests.len(), 1);
        assert_eq!(list.requests[0].user_id, SAM);
        assert_eq!(list.requests[0].display_name.as_deref(), Some("Sam"));
        assert_eq!(list.requests[0].reason.as_deref(), Some("I know Maya"));

        // Without the right to invite: nothing, and not even a list.
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_request(&server, &client, 0, "knock").await;
        let list = knock_list_in(&room).await.unwrap();
        assert!(!list.can_answer);
        assert!(list.requests.is_empty());
    }

    /// Accepting only invites, turning down only removes the request, and
    /// turning down with a ban only bans.
    #[tokio::test]
    async fn each_answer_sends_only_its_own_request() {
        let sam = user_id!("@sam:hs.org");
        for (accept, ban, tail) in [
            (true, false, "/invite"),
            (false, false, "/kick"),
            (false, true, "/ban"),
        ] {
            let server = MatrixMockServer::new().await;
            let client = server.client_builder().build().await;
            let room = room_with_request(&server, &client, 100, "knock").await;
            server.mock_invite_user_by_id().ok().mount().await;
            server.mock_kick_user().ok().mount().await;
            server.mock_ban_user().ok().mount().await;
            answer_knock_in(&room, sam, accept, ban).await.unwrap();
            for other in ["/invite", "/kick", "/ban"] {
                let count = sent_to(&server, other).await.len();
                assert_eq!(count, usize::from(other == tail), "{other} for {tail}");
            }
            assert_eq!(sent_to(&server, tail).await[0]["user_id"], SAM);
        }
    }

    /// Another admin let sam in a moment ago: our copy still shows a request,
    /// and sending the answer would remove a member (or invite one).
    #[tokio::test]
    async fn an_answer_never_reaches_someone_who_is_not_asking_any_more() {
        let sam = user_id!("@sam:hs.org");
        for theirs in ["join", "invite"] {
            for (accept, ban) in [(false, false), (true, false), (false, true)] {
                let server = MatrixMockServer::new().await;
                let client = server.client_builder().build().await;
                let room = room_with_request(&server, &client, 100, theirs).await;
                server.mock_invite_user_by_id().ok().never().mount().await;
                server.mock_kick_user().ok().never().mount().await;
                server.mock_ban_user().ok().never().mount().await;
                assert!(
                    answer_knock_in(&room, sam, accept, ban).await.is_err(),
                    "{theirs} accept={accept} ban={ban}"
                );
            }
        }
    }

    /// Someone who asked and left meanwhile can still be banned, so that they
    /// cannot ask again; nobody is invited or removed for them.
    #[tokio::test]
    async fn someone_who_withdrew_can_still_be_banned_but_not_answered() {
        let sam = user_id!("@sam:hs.org");
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_request(&server, &client, 100, "leave").await;
        server.mock_invite_user_by_id().ok().never().mount().await;
        server.mock_kick_user().ok().never().mount().await;
        server.mock_ban_user().ok().mock_once().mount().await;
        assert_eq!(
            answer_knock_in(&room, sam, true, false).await.unwrap_err(),
            "This person isn't asking to join any more"
        );
        assert_eq!(
            answer_knock_in(&room, sam, false, false).await.unwrap_err(),
            "This person isn't asking to join any more"
        );
        answer_knock_in(&room, sam, false, true).await.unwrap();
    }

    /// A room we asked to join; the server says what our membership is now.
    async fn knocked_room(server: &MatrixMockServer, client: &Client, ours: &str) -> Room {
        let me = client.user_id().unwrap().to_owned();
        let room = server
            .sync_room(client, KnockedRoomBuilder::new(room_id!("!r:hs.org")))
            .await;
        server
            .mock_get_room_state_event(&StateEventType::RoomMember, me.as_str())
            .ok_json(serde_json::json!({ "membership": ours }))
            .mount()
            .await;
        room
    }

    #[tokio::test]
    async fn a_request_is_withdrawn_only_while_it_stands() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = knocked_room(&server, &client, "knock").await;
        server
            .mock_room_leave()
            .ok(room_id!("!r:hs.org"))
            .mock_once()
            .mount()
            .await;
        cancel_knock_in(&room).await.unwrap();

        // Let in or invited meanwhile: leaving would undo that.
        for ours in ["join", "invite"] {
            let server = MatrixMockServer::new().await;
            let client = server.client_builder().build().await;
            let room = knocked_room(&server, &client, ours).await;
            server
                .mock_room_leave()
                .ok(room_id!("!r:hs.org"))
                .never()
                .mount()
                .await;
            assert_eq!(
                cancel_knock_in(&room).await.unwrap_err(),
                "You aren't asking to join this room any more",
                "{ours}"
            );
        }
    }
}
