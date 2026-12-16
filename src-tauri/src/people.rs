//! Finding people, and inviting them: the homeserver's user directory, the
//! people we share rooms with, and who is in a room already.
//!
//! Private aliases and notes are never used here: the frontend matches them
//! itself, so that they can't end up in a request.

use std::{cmp::Reverse, collections::HashMap};

use futures_util::future::join_all;
use matrix_sdk::{
    Client, Room, RoomMemberships, RoomState,
    ruma::{
        OwnedMxcUri, OwnedUserId, RoomId, UserId,
        api::{client::user_directory::search_users, error::ErrorBody},
        events::{
            ignored_user_list::IgnoredUserListEventContent,
            room::{MediaSource, member::MembershipState},
        },
    },
};
use serde::Serialize;
use tauri::State;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

/// Answers asked from the user directory at once.
const DIRECTORY_LIMIT: u64 = 20;
/// Rooms looked at for people we know, the latest active first.
const KNOWN_ROOMS: usize = 50;
/// Sharing a room this big says little about knowing someone.
const KNOWN_ROOM_MEMBERS: u64 = 500;
const KNOWN_PEOPLE: usize = 300;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// What the server says went wrong, without the codes around it.
fn reason(e: &matrix_sdk::Error) -> String {
    match e.as_client_api_error().map(|e| &e.body) {
        Some(ErrorBody::Standard(body)) if !body.message.is_empty() => body.message.clone(),
        _ => e.to_string(),
    }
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

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct FoundPerson {
    user_id: String,
    display_name: Option<String>,
    /// JSON-encoded `MediaSource`, for `media://`.
    avatar: Option<String>,
}

impl FoundPerson {
    fn new(user_id: &UserId, name: Option<&str>, avatar: Option<OwnedMxcUri>) -> Self {
        Self {
            user_id: user_id.to_string(),
            display_name: name.map(str::to_owned),
            avatar: avatar.and_then(|url| serde_json::to_string(&MediaSource::Plain(url)).ok()),
        }
    }
}

// ---------------------------------------------------------------------------
// Finding
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct DirectoryAnswer {
    people: Vec<FoundPerson>,
    /// The server knows more people than it sent.
    limited: bool,
}

impl From<search_users::v3::Response> for DirectoryAnswer {
    fn from(answer: search_users::v3::Response) -> Self {
        Self {
            people: answer
                .results
                .into_iter()
                .map(|u| FoundPerson::new(&u.user_id, u.display_name.as_deref(), u.avatar_url))
                .collect(),
            limited: answer.limited,
        }
    }
}

async fn search_directory(client: &Client, query: &str) -> CmdResult<DirectoryAnswer> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(DirectoryAnswer {
            people: Vec::new(),
            limited: false,
        });
    }
    let answer = client
        .search_users(query, DIRECTORY_LIMIT)
        .await
        .map_err(|e| reason(&e.into()))?;
    Ok(answer.into())
}

/// Search the homeserver's user directory, by name or ID.
#[tauri::command]
pub async fn search_people(auth: State<'_, AppState>, query: String) -> CmdResult<DirectoryAnswer> {
    search_directory(&current_client(&auth).await?, &query).await
}

#[derive(Serialize)]
pub struct KnownPeople {
    /// Those we most likely know first. Without us, nor the people we ignore.
    people: Vec<FoundPerson>,
    /// The people we ignore.
    ignored: Vec<String>,
}

async fn ignored_people(client: &Client) -> Vec<OwnedUserId> {
    client
        .account()
        .account_data::<IgnoredUserListEventContent>()
        .await
        .ok()
        .flatten()
        .and_then(|raw| raw.deserialize().ok())
        .map(|list| list.ignored_users.into_keys().collect())
        .unwrap_or_default()
}

/// Reads only what is stored here: the members a room hasn't loaded yet are
/// missing, which is fine for suggestions.
async fn people_we_know(client: &Client) -> KnownPeople {
    let ignored = ignored_people(client).await;
    let mut rooms: Vec<Room> = client
        .joined_rooms()
        .into_iter()
        .filter(|room| !room.is_space() && room.active_members_count() <= KNOWN_ROOM_MEMBERS)
        .collect();
    rooms.sort_by_key(|room| Reverse(room.latest_event_timestamp()));
    rooms.truncate(KNOWN_ROOMS);

    let lists = join_all(
        rooms
            .iter()
            .map(|room| room.members_no_sync(RoomMemberships::ACTIVE)),
    )
    .await;
    // Every shared room counts, a small one more than a big one.
    let mut found: HashMap<OwnedUserId, (f64, FoundPerson)> = HashMap::new();
    for members in lists.into_iter().flatten() {
        let weight = 1.0 / members.len().max(1) as f64;
        for member in members {
            let id = member.user_id();
            if Some(id) == client.user_id() || ignored.iter().any(|i| i == id) {
                continue;
            }
            found
                .entry(id.to_owned())
                .or_insert_with(|| {
                    let avatar = member.avatar_url().map(ToOwned::to_owned);
                    (0.0, FoundPerson::new(id, member.display_name(), avatar))
                })
                .0 += weight;
        }
    }
    let mut people: Vec<(f64, FoundPerson)> = found.into_values().collect();
    people.sort_by(|(a, x), (b, y)| b.total_cmp(a).then_with(|| x.user_id.cmp(&y.user_id)));
    people.truncate(KNOWN_PEOPLE);
    KnownPeople {
        people: people.into_iter().map(|(_, person)| person).collect(),
        ignored: ignored.iter().map(ToString::to_string).collect(),
    }
}

/// People who share rooms with us, to suggest.
#[tauri::command]
pub async fn known_people(auth: State<'_, AppState>) -> CmdResult<KnownPeople> {
    Ok(people_we_know(&current_client(&auth).await?).await)
}

// ---------------------------------------------------------------------------
// Inviting
// ---------------------------------------------------------------------------

#[derive(Serialize, Debug, PartialEq)]
pub struct InviteCandidate {
    user_id: String,
    /// joined | invited | banned: why they can't be invited.
    membership: &'static str,
}

async fn who_is_there(room: &Room) -> CmdResult<Vec<InviteCandidate>> {
    let members = room
        .members(RoomMemberships::ACTIVE | RoomMemberships::BAN)
        .await
        .map_err(|e| reason(&e))?;
    Ok(members
        .iter()
        .filter_map(|member| {
            let membership = match member.membership() {
                MembershipState::Join => "joined",
                MembershipState::Invite => "invited",
                MembershipState::Ban => "banned",
                _ => return None,
            };
            Some(InviteCandidate {
                user_id: member.user_id().to_string(),
                membership,
            })
        })
        .collect())
}

/// The people who can't be invited to this room or space, and why. Everybody
/// else can.
#[tauri::command]
pub async fn invite_candidates(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<Vec<InviteCandidate>> {
    who_is_there(&get_room(&current_client(&auth).await?, &room_id)?).await
}

#[derive(Serialize, Debug, PartialEq)]
pub struct InviteResult {
    user_id: String,
    /// Why they could not be invited; null when they were.
    error: Option<String>,
}

async fn invite_each(room: &Room, user_ids: Vec<String>) -> CmdResult<Vec<InviteResult>> {
    if room.state() != RoomState::Joined {
        return Err("You are not in this room".into());
    }
    let mut results = Vec::with_capacity(user_ids.len());
    // One after the other: servers limit how many invitations come at once.
    for user_id in user_ids {
        let error = match UserId::parse(user_id.trim()) {
            Ok(id) => room.invite_user_by_id(&id).await.err().map(|e| reason(&e)),
            Err(_) => Some("This is not a valid Matrix ID".to_owned()),
        };
        results.push(InviteResult { user_id, error });
    }
    Ok(results)
}

/// Invite people to a room or a space. One who can't be invited doesn't stop
/// the others: there is one answer per person, in order.
#[tauri::command]
pub async fn invite_users(
    auth: State<'_, AppState>,
    room_id: String,
    user_ids: Vec<String>,
) -> CmdResult<Vec<InviteResult>> {
    invite_each(
        &get_room(&current_client(&auth).await?, &room_id)?,
        user_ids,
    )
    .await
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{event_id, room_id, user_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};
    use serde_json::json;

    use super::*;

    #[test]
    fn the_directory_answer_keeps_names_pictures_and_whether_there_is_more() {
        let mut maya = search_users::v3::User::new(user_id!("@maya:hs.org").to_owned());
        maya.display_name = Some("Maya".into());
        maya.avatar_url = Some("mxc://hs.org/pic".into());
        let sam = search_users::v3::User::new(user_id!("@sam:hs.org").to_owned());
        let answer: DirectoryAnswer = search_users::v3::Response::new(vec![maya, sam], true).into();
        assert!(answer.limited);
        assert_eq!(
            serde_json::to_value(&answer.people).unwrap(),
            json!([
                { "user_id": "@maya:hs.org", "display_name": "Maya", "avatar": "{\"url\":\"mxc://hs.org/pic\"}" },
                { "user_id": "@sam:hs.org", "display_name": null, "avatar": null },
            ])
        );
    }

    #[tokio::test]
    async fn suggests_who_we_share_rooms_with_the_closest_first() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let (maya, sam, jules, troll) = (
            user_id!("@maya:hs.org"),
            user_id!("@sam:hs.org"),
            user_id!("@jules:hs.org"),
            user_id!("@troll:hs.org"),
        );
        let in_rooms = [
            (room_id!("!club:hs.org"), vec![jules, sam, maya, troll]),
            (room_id!("!pair:hs.org"), vec![maya]),
            (room_id!("!trio:hs.org"), vec![maya, sam]),
        ];
        for (room_id, people) in in_rooms {
            let f = EventFactory::new().room(room_id);
            let mut room = JoinedRoomBuilder::new(room_id).add_state_event(f.member(&me));
            for person in people {
                room = room.add_state_event(f.member(person).display_name(person.localpart()));
            }
            server.sync_room(&client, room).await;
        }
        server
            .mock_sync()
            .ok_and_run(&client, |sync| {
                sync.add_global_account_data(
                    EventFactory::new().ignored_user_list([troll.to_owned()]),
                );
            })
            .await;

        let known = people_we_know(&client).await;
        let ids: Vec<&str> = known.people.iter().map(|p| p.user_id.as_str()).collect();
        assert_eq!(ids, ["@maya:hs.org", "@sam:hs.org", "@jules:hs.org"]);
        assert_eq!(known.people[0].display_name.as_deref(), Some("maya"));
        assert_eq!(known.ignored, ["@troll:hs.org"]);
    }

    #[tokio::test]
    async fn says_who_is_already_there_and_how() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room_id = room_id!("!r:hs.org");
        let room = server.sync_joined_room(&client, room_id).await;
        let f = EventFactory::new().room(room_id);
        let member =
            |user_id, membership, id| f.member(user_id).membership(membership).event_id(id).into();
        server
            .mock_get_members()
            .ok(vec![
                member(
                    user_id!("@maya:hs.org"),
                    MembershipState::Join,
                    event_id!("$1"),
                ),
                member(
                    user_id!("@sam:hs.org"),
                    MembershipState::Invite,
                    event_id!("$2"),
                ),
                member(
                    user_id!("@troll:hs.org"),
                    MembershipState::Ban,
                    event_id!("$3"),
                ),
                member(
                    user_id!("@gone:hs.org"),
                    MembershipState::Leave,
                    event_id!("$4"),
                ),
            ])
            .mount()
            .await;

        let mut there = who_is_there(&room).await.unwrap();
        there.sort_by(|a, b| a.user_id.cmp(&b.user_id));
        let there: Vec<(&str, &str)> = there
            .iter()
            .map(|c| (c.user_id.as_str(), c.membership))
            .collect();
        assert_eq!(
            there,
            [
                ("@maya:hs.org", "joined"),
                ("@sam:hs.org", "invited"),
                ("@troll:hs.org", "banned"),
            ]
        );
    }

    #[tokio::test]
    async fn one_refused_invitation_does_not_stop_the_others() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = server
            .sync_joined_room(&client, room_id!("!r:hs.org"))
            .await;
        // The first is refused, the next ones go through.
        server
            .mock_invite_user_by_id()
            .respond_with_code_and_json(
                403,
                json!({ "errcode": "M_FORBIDDEN", "error": "They are banned" }),
            )
            .up_to_n_times(1)
            .mount()
            .await;
        server.mock_invite_user_by_id().ok().expect(1).mount().await;

        let people = ["@troll:hs.org", "nobody", "@maya:hs.org"];
        let results = invite_each(&room, people.map(str::to_owned).to_vec())
            .await
            .unwrap();
        let results: Vec<(&str, Option<&str>)> = results
            .iter()
            .map(|r| (r.user_id.as_str(), r.error.as_deref()))
            .collect();
        assert_eq!(
            results,
            [
                ("@troll:hs.org", Some("They are banned")),
                ("nobody", Some("This is not a valid Matrix ID")),
                ("@maya:hs.org", None),
            ]
        );
    }
}
