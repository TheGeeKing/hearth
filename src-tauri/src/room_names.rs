//! What a room is called, in one place: the room list, notifications and
//! search results must all agree.

use matrix_sdk::{
    Room, RoomDisplayName, RoomMemberships, RoomState,
    ruma::{OwnedMxcUri, OwnedUserId},
};

/// A joined room with nobody else in it, and no trace of who was there.
/// The frontend knows this text too (`EMPTY_ROOM` in `lib/people.ts`).
const EMPTY_ROOM: &str = "Empty room";
/// A room we can't name, without knowing that it is empty.
pub const UNNAMED_ROOM: &str = "Unnamed room";

/// The other person of a room with nobody else in it any more.
#[derive(Debug, Clone, PartialEq)]
pub struct FormerMember {
    pub user_id: OwnedUserId,
    pub name: String,
    pub avatar: Option<OwnedMxcUri>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RoomLabel {
    pub name: String,
    /// We are in the room and nobody else is, joined or invited.
    pub is_empty: bool,
    /// Who the empty room was with, when that was a single person.
    pub former: Option<FormerMember>,
}

/// The name of a room, or `None` when there is nothing to call it.
pub async fn room_label(room: &Room) -> Option<RoomLabel> {
    let display_name = match room.cached_display_name() {
        Some(name) => name,
        None => RoomDisplayName::Named(room.name()?),
    };
    let joined = room.state() == RoomState::Joined;
    let empty = matches!(
        display_name,
        RoomDisplayName::EmptyWas(_) | RoomDisplayName::Empty
    );
    let former = if joined && empty {
        former_member(room).await
    } else {
        None
    };
    label(display_name, joined, former)
}

/// The SDK would write "Empty Room (was Maya)". The name stays "Maya", and
/// being empty is said apart. Outside a joined room the member list is only a
/// guess (an invitation may not say who sent it), so it is never called empty.
fn label(
    display_name: RoomDisplayName,
    joined: bool,
    former: Option<FormerMember>,
) -> Option<RoomLabel> {
    let (name, is_empty) = match display_name {
        RoomDisplayName::Named(name)
        | RoomDisplayName::Aliased(name)
        | RoomDisplayName::Calculated(name) => (name, false),
        RoomDisplayName::EmptyWas(name) => (name, joined),
        RoomDisplayName::Empty if joined => (
            former
                .as_ref()
                .map_or_else(|| EMPTY_ROOM.to_owned(), |f| f.name.clone()),
            true,
        ),
        RoomDisplayName::Empty => return None,
    };
    Some(RoomLabel {
        name,
        is_empty,
        former,
    })
}

/// The one other person known to have been in the room: from the server's
/// summary, else from the members we have stored.
async fn former_member(room: &Room) -> Option<FormerMember> {
    let me = room.own_user_id();
    let mut known: Vec<FormerMember> = room
        .heroes()
        .await
        .into_iter()
        .filter(|hero| hero.user_id != me)
        .map(|hero| FormerMember {
            name: hero
                .display_name
                .unwrap_or_else(|| hero.user_id.localpart().to_owned()),
            avatar: hero.avatar_url,
            user_id: hero.user_id,
        })
        .collect();
    if known.is_empty() {
        known = room
            .members_no_sync(RoomMemberships::LEAVE | RoomMemberships::BAN)
            .await
            .ok()?
            .iter()
            .filter(|m| m.user_id() != me)
            .map(|m| FormerMember {
                user_id: m.user_id().to_owned(),
                name: m.name().to_owned(),
                avatar: m.avatar_url().map(ToOwned::to_owned),
            })
            .collect();
    }
    match known.len() {
        1 => known.pop(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{
            events::{AnyStrippedStateEvent, room::member::MembershipState},
            room_id,
            serde::Raw,
            user_id,
        },
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{InvitedRoomBuilder, JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    fn maya() -> FormerMember {
        FormerMember {
            user_id: user_id!("@maya:hs.org").to_owned(),
            name: "Maya".to_owned(),
            avatar: None,
        }
    }

    fn named(name: RoomDisplayName, joined: bool) -> Option<(String, bool)> {
        label(name, joined, None).map(|l| (l.name, l.is_empty))
    }

    #[test]
    fn an_empty_room_keeps_the_name_of_who_was_there() {
        assert_eq!(
            named(RoomDisplayName::EmptyWas("Maya".into()), true),
            Some(("Maya".into(), true))
        );
        assert_eq!(
            named(RoomDisplayName::Empty, true),
            Some(("Empty room".into(), true))
        );
        let known = label(RoomDisplayName::Empty, true, Some(maya())).unwrap();
        assert_eq!((known.name.as_str(), known.is_empty), ("Maya", true));
    }

    #[test]
    fn other_names_are_kept_and_not_empty() {
        for name in [
            RoomDisplayName::Named("Club".into()),
            RoomDisplayName::Aliased("Club".into()),
            RoomDisplayName::Calculated("Club".into()),
        ] {
            assert_eq!(named(name, true), Some(("Club".into(), false)));
        }
    }

    #[test]
    fn a_room_we_are_not_in_is_never_called_empty() {
        assert_eq!(
            named(RoomDisplayName::EmptyWas("Maya".into()), false),
            Some(("Maya".into(), false))
        );
        assert_eq!(named(RoomDisplayName::Empty, false), None);
    }

    #[tokio::test]
    async fn finds_who_left_a_room() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let room_id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(room_id);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(f.member(&me))
                    .add_state_event(
                        f.member(user_id!("@maya:hs.org"))
                            .display_name("Maya")
                            .membership(MembershipState::Leave),
                    ),
            )
            .await;
        room.display_name().await.unwrap();

        let label = room_label(&room).await.unwrap();
        assert_eq!(label.name, "Maya");
        assert!(label.is_empty);
        assert_eq!(label.former, Some(maya()));
    }

    #[tokio::test]
    async fn an_invitation_to_chat_is_from_someone() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        for (room_id, is_direct) in [
            (room_id!("!dm:hs.org"), true),
            (room_id!("!r:hs.org"), false),
        ] {
            let invite = Raw::<AnyStrippedStateEvent>::from_json_string(
                serde_json::json!({
                    "type": "m.room.member",
                    "state_key": me,
                    "sender": "@maya:hs.org",
                    "content": { "membership": "invite", "is_direct": is_direct },
                })
                .to_string(),
            )
            .unwrap();
            let room = server
                .sync_room(
                    &client,
                    InvitedRoomBuilder::new(room_id).add_state_event(invite),
                )
                .await;
            let from = is_direct.then(|| user_id!("@maya:hs.org").to_owned());
            assert_eq!(crate::rooms::dm_user(&room).await, from);
            assert!(!room_label(&room).await.is_some_and(|l| l.is_empty));
        }
    }
}
