//! A room's addresses (`#name:server`): the ones published on this account's
//! homeserver, and which of them is the main one shown to people.

use matrix_sdk::{
    Client, Room,
    ruma::{
        OwnedRoomAliasId, RoomAliasId, RoomId,
        api::client::room::aliases,
        events::{StateEventType, room::canonical_alias::RoomCanonicalAliasEventContent},
    },
};
use serde::Serialize;
use tauri::State;

use crate::{auth::AppState, room_settings::server_state};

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
pub struct RoomAliases {
    /// The main address, if any.
    main: Option<String>,
    /// Addresses published on the homeserver for this room.
    local: Vec<String>,
    /// Other addresses listed on the room, hosted anywhere.
    other: Vec<String>,
    /// Domain new addresses are created on.
    server: String,
    can_set_main: bool,
}

type Listed = (Option<OwnedRoomAliasId>, Vec<OwnedRoomAliasId>);

/// The main address and the other listed ones, as the server has them now:
/// nothing when the room never had any, an error when the server doesn't say.
/// A change starts from this, never from our own copy.
async fn listed_by_server(room: &Room) -> CmdResult<Listed> {
    let content = match server_state(room, StateEventType::RoomCanonicalAlias).await? {
        Some(content) => serde_json::from_value(content).map_err(err)?,
        None => RoomCanonicalAliasEventContent::new(),
    };
    Ok((content.alias, content.alt_aliases))
}

/// The same to show. Our own copy waits for the next sync: right after a
/// change, it is the old one, so it is only used when the server doesn't answer.
async fn listed(room: &Room) -> Listed {
    match listed_by_server(room).await {
        Ok(listed) => listed,
        Err(_) => (room.canonical_alias(), room.alt_aliases()),
    }
}

/// `#localpart:server` for what the user typed. Accepts the bare name or the
/// full address.
fn build_alias(input: &str, server: &str) -> CmdResult<OwnedRoomAliasId> {
    let name = input.trim().trim_start_matches('#');
    let name = name.split(':').next().unwrap_or_default();
    if name.is_empty() {
        return Err("Type a name for the address".into());
    }
    if name.len() > 100
        || name
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '#' | ':' | '/' | '\\'))
    {
        return Err("An address can't contain spaces, # : or slashes".into());
    }
    RoomAliasId::parse(format!("#{}:{server}", name.to_lowercase())).map_err(err)
}

async fn read(client: &Client, room: &Room) -> CmdResult<RoomAliases> {
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    // Not "no address": a server that does not answer says nothing about what is there.
    let mut local: Vec<String> = client
        .send(aliases::v3::Request::new(room.room_id().to_owned()))
        .await
        .map(|r| r.aliases.iter().map(|a| a.to_string()).collect())
        .map_err(|e| format!("The addresses could not be read from your homeserver: {e}"))?;
    local.sort();
    let (main, alt) = listed(room).await;
    let mut other: Vec<String> = alt
        .iter()
        .map(|a| a.to_string())
        .filter(|a| !local.contains(a))
        .collect();
    other.sort();
    Ok(RoomAliases {
        main: main.map(|a| a.to_string()),
        local,
        other,
        server: me.server_name().to_string(),
        can_set_main: levels.user_can_send_state(me, StateEventType::RoomCanonicalAlias),
    })
}

#[tauri::command]
pub async fn room_aliases(auth: State<'_, AppState>, room_id: String) -> CmdResult<RoomAliases> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    read(&client, &room).await
}

/// Publish a new address for the room. The first one becomes the main address
/// when the room has none and you may set it.
#[tauri::command]
pub async fn add_room_alias(
    auth: State<'_, AppState>,
    room_id: String,
    name: String,
) -> CmdResult<RoomAliases> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let server = client.user_id().ok_or("Not signed in")?.server_name();
    let alias = build_alias(&name, server.as_str())?;
    if !client.is_room_alias_available(&alias).await.map_err(err)? {
        return Err(format!("{alias} is already taken"));
    }
    client
        .create_room_alias(&alias, room.room_id())
        .await
        .map_err(|e| format!("Could not create {alias}: {e}"))?;
    let state = read(&client, &room).await?;
    if state.main.is_none() && state.can_set_main {
        // Best effort: the address exists either way.
        let _ = set_canonical(&room, Some(alias), None).await;
        return read(&client, &room).await;
    }
    Ok(state)
}

/// Rewrite `m.room.canonical_alias`. `main` replaces the main address;
/// `drop_alt` removes one from the other-addresses list.
async fn set_canonical(
    room: &Room,
    main: Option<OwnedRoomAliasId>,
    drop_alt: Option<&RoomAliasId>,
) -> CmdResult<()> {
    let mut content = RoomCanonicalAliasEventContent::new();
    content.alias = main;
    let (_, alt) = listed_by_server(room)
        .await
        .map_err(|e| format!("The room's addresses could not be read from the server: {e}"))?;
    content.alt_aliases = alt
        .into_iter()
        .filter(|a| Some(a.as_ref()) != drop_alt && Some(a) != content.alias.as_ref())
        .collect();
    room.send_state_event(content).await.map_err(err)?;
    Ok(())
}

/// Choose the main address, or clear it with `None`.
async fn set_main_in(
    client: &Client,
    room: &Room,
    alias: Option<OwnedRoomAliasId>,
) -> CmdResult<RoomAliases> {
    set_canonical(room, alias, None).await?;
    read(client, room).await
}

#[tauri::command]
pub async fn set_main_alias(
    auth: State<'_, AppState>,
    room_id: String,
    alias: Option<String>,
) -> CmdResult<RoomAliases> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let alias = alias
        .map(|a| RoomAliasId::parse(a).map_err(err))
        .transpose()?;
    set_main_in(&client, &room, alias).await
}

/// Delete an address from the homeserver, and from the room's list if it was
/// there and you may edit it.
async fn remove_alias_in(
    client: &Client,
    room: &Room,
    alias: OwnedRoomAliasId,
) -> CmdResult<RoomAliases> {
    client
        .remove_room_alias(&alias)
        .await
        .map_err(|e| format!("Could not remove {alias}: {e}"))?;
    let state = read(client, room).await?;
    if state.can_set_main {
        let (main, alt) = listed_by_server(room).await.map_err(|e| {
            format!("{alias} was removed, but the room's addresses could not be read to update them: {e}")
        })?;
        if main.as_ref() == Some(&alias) || alt.contains(&alias) {
            let main = main.filter(|m| *m != alias);
            let _ = set_canonical(room, main, Some(&alias)).await;
            return read(client, room).await;
        }
    }
    Ok(state)
}

#[tauri::command]
pub async fn remove_room_alias(
    auth: State<'_, AppState>,
    room_id: String,
    alias: String,
) -> CmdResult<RoomAliases> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let alias = RoomAliasId::parse(alias).map_err(err)?;
    remove_alias_in(&client, &room, alias).await
}

#[cfg(test)]
mod tests {
    use super::*;

    use matrix_sdk::{
        ruma::{Int, RoomVersionId, event_id, room_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};
    use serde_json::{Value, json};
    use wiremock::{
        Mock, ResponseTemplate,
        matchers::{method, path_regex},
    };

    async fn answer_aliases(server: &MatrixMockServer, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path_regex(r"/rooms/[^/]+/aliases$"))
            .respond_with(response)
            .mount(server.server())
            .await;
        // The room's own list of addresses, which the server has none of.
        Mock::given(method("GET"))
            .and(path_regex(r"/rooms/[^/]+/state/m\.room\.canonical_alias/$"))
            .respond_with(ResponseTemplate::new(404).set_body_json(json!({
                "errcode": "M_NOT_FOUND", "error": "no such state"
            })))
            .mount(server.server())
            .await;
    }

    async fn joined_room(server: &MatrixMockServer, client: &Client) -> Room {
        let id = room_id!("!r:hs.org");
        let me = client.user_id().unwrap().to_owned();
        let f = EventFactory::new().room(id).sender(&me);
        server
            .sync_room(
                client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.create(&me, RoomVersionId::V11))
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(me.clone(), Int::from(100))])),
            )
            .await
    }

    #[tokio::test]
    async fn an_answer_lists_the_addresses_of_the_room() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = joined_room(&server, &client).await;
        answer_aliases(
            &server,
            ResponseTemplate::new(200)
                .set_body_json(json!({ "aliases": ["#b:hs.org", "#a:hs.org"] })),
        )
        .await;
        let found = read(&client, &room).await.unwrap();
        assert_eq!(found.local, ["#a:hs.org", "#b:hs.org"]);
    }

    #[tokio::test]
    async fn a_server_that_refuses_to_answer_is_not_a_room_without_addresses() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = joined_room(&server, &client).await;
        answer_aliases(
            &server,
            ResponseTemplate::new(403).set_body_json(json!({
                "errcode": "M_FORBIDDEN", "error": "You are not allowed to see them"
            })),
        )
        .await;
        let refused = read(&client, &room).await.err().unwrap();
        assert!(refused.contains("could not be read"), "{refused}");
    }

    #[test]
    fn builds_addresses() {
        let a = |s: &str| build_alias(s, "example.org").map(|a| a.to_string());
        assert_eq!(a("Lounge").unwrap(), "#lounge:example.org");
        assert_eq!(a("#lounge").unwrap(), "#lounge:example.org");
        assert_eq!(a("#lounge:other.net").unwrap(), "#lounge:example.org");
        assert!(a("").is_err());
        assert!(a("two words").is_err());
        assert!(a("a/b").is_err());
    }

    fn alias(s: &str) -> OwnedRoomAliasId {
        RoomAliasId::parse(s).unwrap()
    }

    /// A room whose own copy of the addresses is out of date: `#stale`.
    async fn room_with_old_copy(server: &MatrixMockServer, client: &Client) -> Room {
        let id = room_id!("!r:hs.org");
        let me = client.user_id().unwrap().to_owned();
        let f = EventFactory::new().room(id).sender(&me);
        server
            .sync_room(
                client,
                JoinedRoomBuilder::new(id)
                    .add_state_event(f.create(&me, RoomVersionId::V11))
                    .add_state_event(f.member(&me))
                    .add_state_event(f.power_levels().set_users([(me.clone(), Int::from(100))]))
                    .add_state_event(f.canonical_alias(
                        Some(alias("#stale:hs.org")),
                        vec![alias("#stale-alt:hs.org")],
                    )),
            )
            .await
    }

    /// What the server has for the room's addresses: `listed` is the answer
    /// for the room's own list, and `directory` for the delete.
    async fn serve_addresses(
        server: &MatrixMockServer,
        listed: ResponseTemplate,
        directory: ResponseTemplate,
    ) {
        Mock::given(method("GET"))
            .and(path_regex(r"/rooms/[^/]+/aliases$"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({ "aliases": ["#main:hs.org", "#a:hs.org"] })),
            )
            .mount(server.server())
            .await;
        Mock::given(method("GET"))
            .and(path_regex(r"/rooms/[^/]+/state/m\.room\.canonical_alias/$"))
            .respond_with(listed)
            .mount(server.server())
            .await;
        Mock::given(method("DELETE"))
            .and(path_regex(r"/directory/room/"))
            .respond_with(directory)
            .mount(server.server())
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .mount()
            .await;
    }

    fn the_list(main: Option<&str>, alt: &[&str]) -> ResponseTemplate {
        let mut content = json!({ "alt_aliases": alt });
        if let Some(main) = main {
            content["alias"] = json!(main);
        }
        ResponseTemplate::new(200).set_body_json(content)
    }

    fn not_there() -> ResponseTemplate {
        ResponseTemplate::new(404).set_body_json(json!({
            "errcode": "M_NOT_FOUND", "error": "no such state"
        }))
    }

    fn broken() -> ResponseTemplate {
        ResponseTemplate::new(500).set_body_json(json!({
            "errcode": "M_UNKNOWN", "error": "try later"
        }))
    }

    fn deleted() -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({}))
    }

    async fn written(server: &MatrixMockServer) -> Vec<Value> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .iter()
            .filter(|r| {
                r.method.as_str() == "PUT" && r.url.path().contains("m.room.canonical_alias")
            })
            .map(|r| serde_json::from_slice(&r.body).unwrap())
            .collect()
    }

    #[tokio::test]
    async fn a_new_main_address_keeps_the_others_and_is_not_listed_twice() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_old_copy(&server, &client).await;
        serve_addresses(
            &server,
            the_list(Some("#old:hs.org"), &["#a:hs.org", "#new:hs.org"]),
            deleted(),
        )
        .await;
        set_main_in(&client, &room, Some(alias("#new:hs.org")))
            .await
            .unwrap();
        assert_eq!(
            written(&server).await,
            [json!({ "alias": "#new:hs.org", "alt_aliases": ["#a:hs.org"] })]
        );
    }

    #[tokio::test]
    async fn clearing_the_main_address_keeps_the_others() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_old_copy(&server, &client).await;
        serve_addresses(
            &server,
            the_list(Some("#main:hs.org"), &["#a:hs.org"]),
            deleted(),
        )
        .await;
        set_main_in(&client, &room, None).await.unwrap();
        assert_eq!(
            written(&server).await,
            [json!({ "alt_aliases": ["#a:hs.org"] })]
        );
    }

    #[tokio::test]
    async fn removing_an_address_takes_out_only_that_one() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_old_copy(&server, &client).await;
        serve_addresses(
            &server,
            the_list(Some("#main:hs.org"), &["#a:hs.org", "#b:hs.org"]),
            deleted(),
        )
        .await;
        remove_alias_in(&client, &room, alias("#a:hs.org"))
            .await
            .unwrap();
        assert_eq!(
            written(&server).await,
            [json!({ "alias": "#main:hs.org", "alt_aliases": ["#b:hs.org"] })]
        );
    }

    #[tokio::test]
    async fn removing_the_main_address_clears_it_and_keeps_the_others() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_old_copy(&server, &client).await;
        serve_addresses(
            &server,
            the_list(Some("#main:hs.org"), &["#a:hs.org", "#b:hs.org"]),
            deleted(),
        )
        .await;
        remove_alias_in(&client, &room, alias("#main:hs.org"))
            .await
            .unwrap();
        assert_eq!(
            written(&server).await,
            [json!({ "alt_aliases": ["#a:hs.org", "#b:hs.org"] })]
        );
    }

    #[tokio::test]
    async fn an_address_the_server_keeps_is_not_taken_off_the_room() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_old_copy(&server, &client).await;
        let refused = ResponseTemplate::new(403).set_body_json(json!({
            "errcode": "M_FORBIDDEN", "error": "not yours"
        }));
        serve_addresses(&server, the_list(Some("#main:hs.org"), &[]), refused).await;
        let error = remove_alias_in(&client, &room, alias("#main:hs.org"))
            .await
            .err()
            .unwrap();
        assert!(
            error.starts_with("Could not remove #main:hs.org"),
            "{error}"
        );
        assert!(written(&server).await.is_empty());
    }

    /// A room that never had the event starts from an empty list.
    #[tokio::test]
    async fn a_room_that_never_had_addresses_listed_starts_from_none() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_old_copy(&server, &client).await;
        serve_addresses(&server, not_there(), deleted()).await;
        set_main_in(&client, &room, Some(alias("#new:hs.org")))
            .await
            .unwrap();
        assert_eq!(written(&server).await, [json!({ "alias": "#new:hs.org" })]);
    }

    /// The server fails to answer: our own copy is old, and writing it back
    /// would drop the addresses added elsewhere since.
    #[tokio::test]
    async fn a_list_that_could_not_be_read_is_never_written_back() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let room = room_with_old_copy(&server, &client).await;
        serve_addresses(&server, broken(), deleted()).await;
        assert!(
            set_main_in(&client, &room, Some(alias("#new:hs.org")))
                .await
                .is_err()
        );
        assert!(
            remove_alias_in(&client, &room, alias("#a:hs.org"))
                .await
                .is_err()
        );
        assert!(written(&server).await.is_empty());
    }
}
