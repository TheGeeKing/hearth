//! What each rank may do in a room: the power level a room asks for to send
//! messages, invite, kick, ban, delete others' messages and change its
//! details, and who has which rank.
//!
//! A change is made on the event the server has now, touching only what was
//! asked: our own copy waits for the next sync, so a second change made right
//! after a first would put the old levels back.

use matrix_sdk::{
    Client, Room,
    room::power_levels::RoomPowerLevelChanges,
    ruma::{
        OwnedUserId, RoomId, UserId,
        events::{
            StateEventType,
            room::{
                member::MembershipState,
                power_levels::{
                    RoomPowerLevels, RoomPowerLevelsEventContent, RoomPowerLevelsSource,
                    UserPowerLevel,
                },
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
pub(crate) async fn change_levels(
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
async fn update_permissions_in(room: &Room, change: Requirements) -> CmdResult<RoomPermissions> {
    check(&change)?;
    let levels = change_levels(room, |content, _| {
        change.write(content);
        Ok(())
    })
    .await?;
    Ok(describe(room.own_user_id(), levels))
}

#[tauri::command]
pub async fn update_room_permissions(
    auth: State<'_, AppState>,
    room_id: String,
    change: Requirements,
) -> CmdResult<RoomPermissions> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    update_permissions_in(&room, change).await
}

// --- The people with a rank ---

/// Someone whose rank isn't the one everybody has.
#[derive(Serialize, Debug)]
pub struct RankedMember {
    user_id: String,
    display_name: Option<String>,
    /// JSON-encoded `MediaSource` of their picture, for `media://`.
    avatar: Option<String>,
    /// None for a creator of the room, who outranks everyone.
    rank: Option<i64>,
    /// The ranks we may give them instead; empty when theirs isn't ours to change.
    assignable_ranks: Vec<i64>,
    /// They have a rank, but left or were removed.
    is_gone: bool,
}

/// The ranks the settings give: everyone's, moderator and admin.
const RANKS: [i64; 3] = [0, 50, 100];

/// Our own rank is left out: lowering it can't be undone.
fn assignable(levels: &RoomPowerLevels, me: &UserId, target: &UserId) -> Vec<i64> {
    if target == me || !levels.user_can_change_user_power_level(me, target) {
        return Vec::new();
    }
    let mine = level_number(levels.for_user(me));
    RANKS
        .into_iter()
        .filter(|rank| mine.is_none_or(|mine| *rank <= mine))
        .collect()
}

/// Highest rank first, a creator before all.
fn ranked(levels: &RoomPowerLevels, creators: Vec<OwnedUserId>) -> Vec<(OwnedUserId, Option<i64>)> {
    let mut people: Vec<OwnedUserId> = levels
        .users
        .iter()
        .filter(|(_, level)| **level != levels.users_default)
        .map(|(user, _)| user.clone())
        .chain(
            creators
                .into_iter()
                .filter(|c| levels.for_user(c) == UserPowerLevel::Infinite),
        )
        .collect();
    people.sort();
    people.dedup();
    let mut people: Vec<_> = people
        .into_iter()
        .map(|user| {
            let rank = level_number(levels.for_user(&user));
            (user, rank)
        })
        .collect();
    people.sort_by_key(|(_, rank)| std::cmp::Reverse(rank.unwrap_or(i64::MAX)));
    people
}

async fn describe_ranked(room: &Room, levels: RoomPowerLevels) -> Vec<RankedMember> {
    let me = room.own_user_id();
    let mut list = Vec::new();
    for (user, rank) in ranked(&levels, room.creators().unwrap_or_default()) {
        let known = room.get_member(&user).await;
        let member = known.as_ref().ok().and_then(Option::as_ref);
        list.push(RankedMember {
            display_name: member.and_then(|m| m.display_name()).map(str::to_owned),
            avatar: member
                .and_then(|m| m.avatar_url())
                .and_then(crate::media::plain_source),
            rank,
            assignable_ranks: assignable(&levels, me, &user),
            is_gone: known.is_ok()
                && !member.is_some_and(|m| {
                    matches!(
                        m.membership(),
                        MembershipState::Join | MembershipState::Invite
                    )
                }),
            user_id: user.to_string(),
        });
    }
    list
}

#[tauri::command]
pub async fn ranked_members(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<Vec<RankedMember>> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let levels = read_levels(&room).await?;
    Ok(describe_ranked(&room, levels).await)
}

async fn give_rank(room: &Room, target: &UserId, rank: i64) -> CmdResult<RoomPowerLevels> {
    change_levels(room, |content, levels| {
        if !assignable(levels, room.own_user_id(), target).contains(&rank) {
            return Err("You can't give this person that rank".into());
        }
        if rank == i64::from(levels.users_default) {
            if let Some(users) = content.get_mut("users").and_then(Value::as_object_mut) {
                users.remove(target.as_str());
            }
        } else {
            content["users"][target.as_str()] = json!(rank);
        }
        Ok(())
    })
    .await
}

/// Give someone another rank, and return the people who then have one.
#[tauri::command]
pub async fn set_member_rank(
    auth: State<'_, AppState>,
    room_id: String,
    user_id: String,
    rank: i64,
) -> CmdResult<Vec<RankedMember>> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let target = UserId::parse(&user_id).map_err(err)?;
    let levels = give_rank(&room, &target, rank).await?;
    Ok(describe_ranked(&room, levels).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    use matrix_sdk::{
        ruma::{RoomVersionId, event_id, room_id, user_id},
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

    #[tokio::test]
    async fn ranks_go_only_to_those_below() {
        let server = MatrixMockServer::new().await;
        let [boss, peer, helper, muted] = [
            user_id!("@boss:hs.org"),
            user_id!("@peer:hs.org"),
            user_id!("@helper:hs.org"),
            user_id!("@muted:hs.org"),
        ];
        let room = room_with(&server, RoomVersionId::V10, |me| {
            json!({
                "state_default": 50,
                "users": {
                    me.as_str(): 60, boss.as_str(): 100, peer.as_str(): 60,
                    helper.as_str(): 50, muted.as_str(): -1,
                },
            })
        })
        .await;
        let levels = read_levels(&room).await.unwrap();
        let me = room.own_user_id();
        let order: Vec<_> = ranked(&levels, vec![me.to_owned()])
            .into_iter()
            .map(|(_, rank)| rank)
            .collect();
        assert_eq!(order, [100, 60, 60, 50, -1].map(Some));
        assert!(assignable(&levels, me, boss).is_empty());
        assert!(assignable(&levels, me, peer).is_empty());
        assert!(assignable(&levels, me, me).is_empty());
        assert_eq!(assignable(&levels, me, helper), [0, 50]);

        assert!(give_rank(&room, helper, 100).await.is_err());
        assert!(give_rank(&room, boss, 0).await.is_err());
        assert_eq!(last_sent(&server).await, None);

        give_rank(&room, helper, 0).await.unwrap();
        let sent = last_sent(&server).await.unwrap();
        assert!(sent["users"].get(helper.as_str()).is_none());
        assert_eq!(sent["users"][peer.as_str()], 60);
    }

    #[tokio::test]
    async fn a_creator_outranks_everyone() {
        let server = MatrixMockServer::new().await;
        let admin = user_id!("@admin:hs.org");
        let room = room_with(
            &server,
            RoomVersionId::V12,
            |_| json!({ "users": { admin.as_str(): 100 } }),
        )
        .await;
        let levels = read_levels(&room).await.unwrap();
        let me = room.own_user_id();
        assert_eq!(
            ranked(&levels, room.creators().unwrap()),
            [(me.to_owned(), None), (admin.to_owned(), Some(100))]
        );
        assert_eq!(assignable(&levels, me, admin), RANKS);
        assert!(assignable(&levels, admin, me).is_empty());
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

    async fn all_sent(server: &MatrixMockServer) -> Vec<Value> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .iter()
            .filter(|r| r.method.as_str() == "PUT")
            .map(|r| serde_json::from_slice(&r.body).unwrap())
            .collect()
    }

    /// A room whose server answers the read of its permissions with `status`.
    async fn room_where_server_says(server: &MatrixMockServer, status: u16) -> Room {
        use wiremock::{
            Mock, ResponseTemplate,
            matchers::{method, path_regex},
        };
        let errcode = if status == 404 {
            "M_NOT_FOUND"
        } else {
            "M_UNKNOWN"
        };
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.create(&me, RoomVersionId::V10))
                    .add_state_event(f.power_levels()),
            )
            .await;
        Mock::given(method("GET"))
            .and(path_regex(r"/state/m\.room\.power_levels"))
            .respond_with(
                ResponseTemplate::new(status)
                    .set_body_json(json!({ "errcode": errcode, "error": "no" })),
            )
            .mount(server.server())
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .never()
            .mount()
            .await;
        room
    }

    /// Writing the levels from our own copy, or from nothing, could take
    /// everybody's rank away: with no answer from the server, nothing is sent.
    #[tokio::test]
    async fn without_the_servers_levels_nothing_is_written() {
        for status in [404, 500] {
            let server = MatrixMockServer::new().await;
            let room = room_where_server_says(&server, status).await;
            let change = Requirements {
                kick: Some(0),
                ..Default::default()
            };
            assert!(
                update_permissions_in(&room, change).await.is_err(),
                "{status}"
            );
            assert!(all_sent(&server).await.is_empty(), "{status}");
        }
    }

    #[tokio::test]
    async fn a_change_keeps_what_the_app_does_not_know_about() {
        let server = MatrixMockServer::new().await;
        let before = |me: &UserId| {
            json!({
                "ban": 100, "kick": 50, "users": { me.as_str(): 100, "@a:x": 50 },
                "events": { "m.room.encryption": 100, "m.room.name": 50 },
                "notifications": { "room": 20 }, "org.example": { "keep": true },
            })
        };
        let room = room_with(&server, RoomVersionId::V10, before).await;
        let after = update_permissions_in(
            &room,
            Requirements {
                kick: Some(0),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let mut expected = before(room.own_user_id());
        expected["kick"] = json!(0);
        assert_eq!(all_sent(&server).await, [expected]);
        assert_eq!(after.requirements.kick, Some(0));
        assert_eq!(after.requirements.ban, Some(100));
    }

    #[tokio::test]
    async fn asking_for_what_is_already_there_sends_nothing() {
        let server = MatrixMockServer::new().await;
        let room = room_with(&server, RoomVersionId::V10, |me| {
            json!({ "kick": 50, "users": { me.as_str(): 100 }, "events": { "m.room.topic": 50 } })
        })
        .await;
        update_permissions_in(
            &room,
            Requirements {
                kick: Some(50),
                room_topic: Some(50),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        update_permissions_in(&room, Requirements::default())
            .await
            .unwrap();
        assert!(all_sent(&server).await.is_empty());
    }

    #[tokio::test]
    async fn the_rank_for_a_space_changes_only_its_own_event() {
        let server = MatrixMockServer::new().await;
        let before = |me: &UserId| {
            json!({
                "users": { me.as_str(): 100 },
                "events": { "m.room.name": 50, "m.space.child": 100 },
            })
        };
        let room = room_with(&server, RoomVersionId::V10, before).await;
        update_permissions_in(
            &room,
            Requirements {
                space_rooms: Some(50),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let mut expected = before(room.own_user_id());
        expected["events"]["m.space.child"] = json!(50);
        assert_eq!(all_sent(&server).await, [expected]);
    }

    #[tokio::test]
    async fn a_rank_out_of_bounds_is_refused_before_anything_is_asked() {
        let server = MatrixMockServer::new().await;
        let room = room_with(
            &server,
            RoomVersionId::V10,
            |me| json!({ "users": { me.as_str(): 100 } }),
        )
        .await;
        let high = Requirements {
            ban: Some(101),
            ..Default::default()
        };
        assert!(update_permissions_in(&room, high).await.is_err());
        assert!(all_sent(&server).await.is_empty());
    }
}
