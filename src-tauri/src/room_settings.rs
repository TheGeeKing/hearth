//! Reading and changing a room's name, topic, picture, and who can join and
//! read it.
//!
//! Who can join is changed on the JSON of the event the server has, not on
//! ruma's types: those drop conditions they can't read, and dropping one could
//! change who gets in.

use matrix_sdk::{
    Client, EncryptionState, Room,
    ruma::{
        OwnedRoomId, RoomId,
        api::{
            client::{room::Visibility, state::get_state_event_for_key},
            error::ErrorKind,
        },
        events::{
            StateEventType,
            room::{MediaSource, avatar::ImageInfo, history_visibility::HistoryVisibility},
        },
        room_version_rules::AuthorizationRules,
    },
};
use matrix_sdk_base::deserialized_responses::RawAnySyncOrStrippedState;
use mime::Mime;
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{State, ipc::InvokeBody};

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

/// Largest room picture we upload.
const MAX_AVATAR_BYTES: usize = 10 * 1024 * 1024;

/// The content of a state event as the server has it now, or `None` when the
/// room has no such event. What we keep locally can be older: our own last
/// change only gets there with the next sync.
pub async fn server_state(room: &Room, event: StateEventType) -> CmdResult<Option<Value>> {
    let request =
        get_state_event_for_key::v3::Request::new(room.room_id().to_owned(), event, String::new());
    match room.client().send(request).await {
        Ok(response) => serde_json::from_str(response.event_or_content.get())
            .map(Some)
            .map_err(err),
        Err(e) if e.client_api_error_kind() == Some(&ErrorKind::NotFound) => Ok(None),
        Err(e) => Err(err(e)),
    }
}

/// The same, or what we know locally when the server doesn't answer. To show
/// it, never to base a change on it.
pub async fn known_state(room: &Room, event: StateEventType) -> CmdResult<Option<Value>> {
    match server_state(room, event.clone()).await {
        Ok(content) => Ok(content),
        Err(e) => {
            tracing::debug!("reading {event} from the server: {e}");
            let raw = room.get_state_event(event, "").await.map_err(err)?;
            match raw {
                Some(RawAnySyncOrStrippedState::Sync(raw)) => raw.get_field("content"),
                Some(RawAnySyncOrStrippedState::Stripped(raw)) => raw.get_field("content"),
                None => Ok(None),
            }
            .map_err(err)
        }
    }
}

// --- Name, topic and picture ---

/// The room's name, topic and picture, and which of them we may change.
#[derive(Serialize)]
pub struct RoomSettings {
    name: String,
    topic: String,
    /// JSON-encoded `MediaSource` of the picture, for `media://`.
    avatar: Option<String>,
    can_edit_name: bool,
    can_edit_topic: bool,
    can_edit_avatar: bool,
}

#[tauri::command]
pub async fn room_settings(auth: State<'_, AppState>, room_id: String) -> CmdResult<RoomSettings> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    let can = |event: StateEventType| levels.user_can_send_state(me, event);
    Ok(RoomSettings {
        name: room.name().unwrap_or_default(),
        topic: room.topic().unwrap_or_default(),
        avatar: room
            .avatar_url()
            .and_then(|url| crate::media::plain_source(&url)),
        can_edit_name: can(StateEventType::RoomName),
        can_edit_topic: can(StateEventType::RoomTopic),
        can_edit_avatar: can(StateEventType::RoomAvatar),
    })
}

/// Fields left out are left alone.
#[derive(Deserialize, Default)]
pub struct RoomSettingsChange {
    name: Option<String>,
    topic: Option<String>,
}

/// What became of each field: one that fails doesn't stop the others.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct SaveReport {
    saved: Vec<&'static str>,
    failed: Vec<FieldError>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct FieldError {
    field: &'static str,
    error: String,
}

impl SaveReport {
    fn add<T>(&mut self, field: &'static str, result: matrix_sdk::Result<T>) {
        match result {
            Ok(_) => self.saved.push(field),
            Err(e) => self.failed.push(FieldError {
                field,
                error: err(e),
            }),
        }
    }
}

async fn save_texts(room: &Room, change: RoomSettingsChange) -> SaveReport {
    let mut report = SaveReport::default();
    if let Some(name) = change.name {
        report.add("name", room.set_name(name.trim().to_owned()).await);
    }
    if let Some(topic) = change.topic {
        report.add("topic", room.set_room_topic(topic.trim()).await);
    }
    report
}

/// Save the name and the topic. Nothing else is sent: who can join and who can
/// read have their own commands.
#[tauri::command]
pub async fn update_room_settings(
    auth: State<'_, AppState>,
    room_id: String,
    change: RoomSettingsChange,
) -> CmdResult<SaveReport> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    Ok(save_texts(&room, change).await)
}

// --- Who can join ---

/// Who can join, as the settings show it.
#[derive(Serialize, Debug)]
pub struct JoinAccess {
    /// invite | knock | restricted | knock_restricted | public | other
    rule: &'static str,
    /// What the rule is called when it is none of those.
    other_name: Option<String>,
    /// Being in one of these lets people join (the two restricted rules).
    spaces: Vec<String>,
    /// How many more ways in there are that we can't describe. They are kept
    /// for as long as the rule stays one of the restricted ones.
    other_conditions: usize,
    /// The rules this version of the room understands.
    options: Vec<&'static str>,
    /// The rule exactly as it is on the server. A change sends it back, and is
    /// refused when the rule isn't that one any more.
    seen: String,
}

const RULES: [&str; 5] = [
    "invite",
    "knock",
    "restricted",
    "knock_restricted",
    "public",
];

fn is_restricted(rule: &str) -> bool {
    matches!(rule, "restricted" | "knock_restricted")
}

/// Which rules a room can have, from what its version checks when people join.
/// A version we don't know only gets the two that always existed.
fn supported_rules(rules: Option<&AuthorizationRules>) -> Vec<&'static str> {
    RULES
        .into_iter()
        .filter(|rule| match *rule {
            "knock" => rules.is_some_and(|r| r.knocking),
            "restricted" => rules.is_some_and(|r| r.restricted_join_rule),
            "knock_restricted" => rules.is_some_and(|r| r.knock_restricted_join_rule),
            _ => true,
        })
        .collect()
}

fn room_rules(room: &Room) -> Vec<&'static str> {
    let version = room.clone_info().room_version().cloned();
    let rules = version.and_then(|v| v.rules());
    supported_rules(rules.as_ref().map(|r| &r.authorization))
}

/// The room a condition asks people to be in, if that is what it asks.
fn membership_of(condition: &Value) -> Option<&str> {
    if condition.get("type")?.as_str()? != "m.room_membership" {
        return None;
    }
    let id = condition.get("room_id")?.as_str()?;
    RoomId::parse(id).is_ok().then_some(id)
}

fn conditions(content: &Value) -> &[Value] {
    content
        .get("allow")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Without an event, a room is on invitation.
fn rule_of(content: Option<&Value>) -> &str {
    match content {
        Some(content) => content
            .get("join_rule")
            .and_then(Value::as_str)
            .unwrap_or_default(),
        None => "invite",
    }
}

fn describe_join(content: Option<&Value>, options: Vec<&'static str>) -> JoinAccess {
    let name = rule_of(content);
    let rule = RULES.into_iter().find(|r| *r == name).unwrap_or("other");
    let allow = match content {
        Some(content) if is_restricted(rule) => conditions(content),
        _ => &[],
    };
    let spaces: Vec<String> = allow
        .iter()
        .filter_map(membership_of)
        .map(str::to_owned)
        .collect();
    JoinAccess {
        rule,
        other_name: (rule == "other").then(|| name.to_owned()),
        other_conditions: allow.len() - spaces.len(),
        spaces,
        options,
        seen: content.map_or_else(|| "null".to_owned(), Value::to_string),
    }
}

/// The content of the event that puts `rule` in place. Between the restricted
/// rules, everything we don't understand is carried over as it is; from any
/// other rule nothing is, since it meant something else there.
fn join_content(current: Option<&Value>, rule: &str, spaces: &[OwnedRoomId]) -> CmdResult<Value> {
    if !is_restricted(rule) {
        return Ok(json!({ "join_rule": rule }));
    }
    let mut content = match current {
        Some(current) if is_restricted(rule_of(Some(current))) => current.clone(),
        _ => json!({}),
    };
    let mut allow: Vec<Value> = conditions(&content)
        .iter()
        .filter(|c| membership_of(c).is_none_or(|id| spaces.iter().any(|s| s == id)))
        .cloned()
        .collect();
    for space in spaces {
        if !allow
            .iter()
            .any(|c| membership_of(c) == Some(space.as_str()))
        {
            allow.push(json!({ "type": "m.room_membership", "room_id": space }));
        }
    }
    if allow.is_empty() {
        return Err("Choose at least one space".into());
    }
    content["join_rule"] = json!(rule);
    content["allow"] = Value::Array(allow);
    Ok(content)
}

async fn change_join_rule(
    room: &Room,
    rule: &str,
    spaces: &[String],
    seen: &str,
) -> CmdResult<JoinAccess> {
    let options = room_rules(room);
    if !options.contains(&rule) {
        return Err("This room's version doesn't have that choice".into());
    }
    let spaces = spaces
        .iter()
        .map(|id| RoomId::parse(id).map_err(err))
        .collect::<CmdResult<Vec<_>>>()?;
    let seen: Option<Value> = serde_json::from_str(seen).map_err(err)?;
    let current = server_state(room, StateEventType::RoomJoinRules).await?;
    if current != seen {
        return Err("Who can join changed in the meantime. Check it, then choose again.".into());
    }
    let content = join_content(current.as_ref(), rule, &spaces)?;
    if current.as_ref() != Some(&content) {
        room.send_state_event_raw("m.room.join_rules", "", content.clone())
            .await
            .map_err(err)?;
    }
    Ok(describe_join(Some(&content), options))
}

/// Choose who can join. `spaces` only counts for the restricted rules; `seen`
/// is the one of the `JoinAccess` the choice was made from.
#[tauri::command]
pub async fn set_room_join_rule(
    auth: State<'_, AppState>,
    room_id: String,
    rule: String,
    spaces: Vec<String>,
    seen: String,
) -> CmdResult<JoinAccess> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    change_join_rule(&room, &rule, &spaces, &seen).await
}

// --- Who can read, and encryption ---

fn history_name(visibility: &HistoryVisibility) -> &'static str {
    match visibility {
        HistoryVisibility::Shared => "shared",
        HistoryVisibility::Invited => "invited",
        HistoryVisibility::Joined => "joined",
        HistoryVisibility::WorldReadable => "world_readable",
        _ => "other",
    }
}

fn parse_history(name: &str) -> CmdResult<HistoryVisibility> {
    match name {
        "shared" => Ok(HistoryVisibility::Shared),
        "invited" => Ok(HistoryVisibility::Invited),
        "joined" => Ok(HistoryVisibility::Joined),
        "world_readable" => Ok(HistoryVisibility::WorldReadable),
        other => Err(format!("Unknown history setting \"{other}\"")),
    }
}

fn encryption_name(state: EncryptionState) -> &'static str {
    match state {
        EncryptionState::NotEncrypted => "off",
        EncryptionState::Unknown => "unknown",
        _ => "on",
    }
}

/// Who can join and read a room, and what of it we may change.
#[derive(Serialize)]
pub struct RoomAccess {
    join: JoinAccess,
    /// shared | invited | joined | world_readable | other
    history: &'static str,
    /// on | off | unknown
    encryption: &'static str,
    can_edit_join_rule: bool,
    can_edit_history: bool,
    can_encrypt: bool,
}

#[tauri::command]
pub async fn room_access(auth: State<'_, AppState>, room_id: String) -> CmdResult<RoomAccess> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    let can = |event: StateEventType| levels.user_can_send_state(me, event);
    let rule = known_state(&room, StateEventType::RoomJoinRules).await?;
    let encryption = room
        .latest_encryption_state()
        .await
        .unwrap_or(EncryptionState::Unknown);
    Ok(RoomAccess {
        join: describe_join(rule.as_ref(), room_rules(&room)),
        history: history_name(&room.history_visibility_or_default()),
        encryption: encryption_name(encryption),
        can_edit_join_rule: can(StateEventType::RoomJoinRules),
        can_edit_history: can(StateEventType::RoomHistoryVisibility),
        can_encrypt: can(StateEventType::RoomEncryption),
    })
}

async fn set_history_in(room: &Room, history: &str) -> CmdResult<()> {
    let history = parse_history(history)?;
    room.privacy_settings()
        .update_room_history_visibility(history)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn set_room_history(
    auth: State<'_, AppState>,
    room_id: String,
    history: String,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    set_history_in(&get_room(&client, &room_id)?, &history).await
}

/// Turn on encryption. There is no way back.
async fn encrypt_in(room: &Room) -> CmdResult<()> {
    room.enable_encryption().await.map_err(err)
}

#[tauri::command]
pub async fn encrypt_room(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    encrypt_in(&get_room(&client, &room_id)?).await
}

// --- The homeserver's public list of rooms ---

#[derive(Serialize)]
pub struct DirectoryListing {
    listed: bool,
    /// Servers usually ask for the rank that may set the room's main address.
    can_edit: bool,
}

#[tauri::command]
pub async fn room_listing(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<DirectoryListing> {
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let me = client.user_id().ok_or("Not signed in")?;
    let levels = room.power_levels().await.map_err(err)?;
    let visibility = room
        .privacy_settings()
        .get_room_visibility()
        .await
        .map_err(err)?;
    Ok(DirectoryListing {
        listed: visibility == Visibility::Public,
        can_edit: levels.user_can_send_state(me, StateEventType::RoomCanonicalAlias),
    })
}

/// Show the room in the server's public list, or take it out. This doesn't
/// change who can join.
async fn set_listing_in(room: &Room, listed: bool) -> CmdResult<()> {
    let visibility = if listed {
        Visibility::Public
    } else {
        Visibility::Private
    };
    room.privacy_settings()
        .update_room_visibility(visibility)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn set_room_listing(
    auth: State<'_, AppState>,
    room_id: String,
    listed: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    set_listing_in(&get_room(&client, &room_id)?, listed).await
}

/// Upload a picture and make it the room's. Nothing is uploaded for a file
/// that is not an image or is too large, and the room only changes once the
/// upload went through.
async fn set_avatar_in(room: &Room, bytes: &[u8], mime: &Mime) -> CmdResult<Option<String>> {
    if bytes.len() > MAX_AVATAR_BYTES {
        return Err("That picture is too large (10 MB at most)".into());
    }
    if mime.type_() != mime::IMAGE {
        return Err("The room picture must be an image".into());
    }
    let uploaded = room
        .client()
        .media()
        .upload(mime, bytes.to_vec(), None)
        .await
        .map_err(err)?;
    let mut info = ImageInfo::new();
    info.mimetype = Some(mime.to_string());
    info.blurhash = uploaded.blurhash;
    room.set_avatar_url(&uploaded.content_uri, Some(info))
        .await
        .map_err(err)?;
    Ok(serde_json::to_string(&MediaSource::Plain(uploaded.content_uri)).ok())
}

/// Set the room picture. The body is the image; headers carry the
/// percent-encoded `x-room-id` and `x-mime`. Returns the new picture, for
/// `media://`.
#[tauri::command]
pub async fn set_room_avatar(
    auth: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CmdResult<Option<String>> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the picture's bytes".into());
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|v| percent_decode_str(v).decode_utf8_lossy().into_owned())
    };
    let room_id = header("x-room-id").ok_or("Missing room")?;
    let mime: Mime = header("x-mime")
        .and_then(|m| m.parse().ok())
        .ok_or("Missing picture type")?;
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    set_avatar_in(&room, bytes, &mime).await
}

#[tauri::command]
pub async fn remove_room_avatar(auth: State<'_, AppState>, room_id: String) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    get_room(&client, &room_id)?
        .remove_avatar()
        .await
        .map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{RoomVersionId, UInt, event_id, mxc_uri, room_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    fn rules(version: RoomVersionId) -> Vec<&'static str> {
        supported_rules(version.rules().map(|r| r.authorization).as_ref())
    }

    fn ids(ids: &[&str]) -> Vec<OwnedRoomId> {
        ids.iter().map(|id| RoomId::parse(id).unwrap()).collect()
    }

    /// A rule with a space, and two conditions we can't describe.
    fn restricted() -> Value {
        json!({
            "join_rule": "restricted",
            "allow": [
                { "type": "m.room_membership", "room_id": "!a:hs.org", "via": ["hs.org"] },
                { "type": "org.example.badge", "badge": "gold" },
                { "type": "m.room_membership", "room_id": 7 },
            ],
            "org.example.note": "keep me",
        })
    }

    #[test]
    fn a_room_offers_what_its_version_understands() {
        assert_eq!(rules(RoomVersionId::V6), ["invite", "public"]);
        assert_eq!(rules(RoomVersionId::V7), ["invite", "knock", "public"]);
        assert_eq!(
            rules(RoomVersionId::V8),
            ["invite", "knock", "restricted", "public"]
        );
        assert_eq!(rules(RoomVersionId::V10), RULES);
        assert_eq!(rules(RoomVersionId::V12), RULES);
        assert_eq!(supported_rules(None), ["invite", "public"]);
    }

    #[test]
    fn every_rule_round_trips() {
        for rule in RULES {
            let spaces = if is_restricted(rule) {
                ids(&["!a:hs.org", "!b:hs.org"])
            } else {
                vec![]
            };
            let content = join_content(None, rule, &spaces).unwrap();
            let shown = describe_join(Some(&content), vec![]);
            assert_eq!(shown.rule, rule);
            assert_eq!(shown.spaces, spaces);
            assert_eq!((shown.other_conditions, shown.other_name), (0, None));
        }
    }

    #[test]
    fn a_rule_we_do_not_know_is_shown_as_such() {
        let custom = json!({ "join_rule": "org.example.quiz", "allow": [{ "type": "x" }] });
        let shown = describe_join(Some(&custom), vec![]);
        assert_eq!(shown.rule, "other");
        assert_eq!(shown.other_name.as_deref(), Some("org.example.quiz"));
        assert_eq!(serde_json::from_str::<Value>(&shown.seen).unwrap(), custom);
        // `private` is reserved by the specification and means nothing yet.
        let private = json!({ "join_rule": "private" });
        assert_eq!(describe_join(Some(&private), vec![]).rule, "other");
        // No event at all means "on invitation".
        assert_eq!(describe_join(None, vec![]).rule, "invite");
    }

    #[test]
    fn unknown_conditions_survive_a_change_of_spaces() {
        let current = restricted();
        let shown = describe_join(Some(&current), vec![]);
        assert_eq!(shown.spaces, ["!a:hs.org"]);
        assert_eq!(shown.other_conditions, 2);

        let next = join_content(Some(&current), "knock_restricted", &ids(&["!b:hs.org"])).unwrap();
        assert_eq!(
            next,
            json!({
                "join_rule": "knock_restricted",
                "allow": [
                    { "type": "org.example.badge", "badge": "gold" },
                    { "type": "m.room_membership", "room_id": 7 },
                    { "type": "m.room_membership", "room_id": "!b:hs.org" },
                ],
                "org.example.note": "keep me",
            })
        );
        // A space that stays keeps its condition untouched.
        assert_eq!(
            join_content(Some(&current), "restricted", &ids(&["!a:hs.org"])).unwrap(),
            current
        );
    }

    #[test]
    fn conditions_of_another_rule_are_not_revived() {
        let leftover =
            json!({ "join_rule": "invite", "allow": [{ "type": "org.example.anyone" }] });
        assert_eq!(describe_join(Some(&leftover), vec![]).other_conditions, 0);
        let next = join_content(Some(&leftover), "restricted", &ids(&["!a:hs.org"])).unwrap();
        assert_eq!(
            next["allow"],
            json!([{ "type": "m.room_membership", "room_id": "!a:hs.org" }])
        );
        assert!(join_content(Some(&leftover), "restricted", &[]).is_err());
    }

    #[test]
    fn history_round_trip() {
        for name in ["shared", "invited", "joined", "world_readable"] {
            assert_eq!(history_name(&parse_history(name).unwrap()), name);
        }
        assert!(parse_history("nonsense").is_err());
    }

    async fn room_on(server: &MatrixMockServer, version: RoomVersionId) -> Room {
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(id).sender(&me);
        server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(id).add_state_event(f.create(&me, version)),
            )
            .await
    }

    /// The state events sent to the server: their type and content.
    async fn sent(server: &MatrixMockServer) -> Vec<(String, Value)> {
        let requests = server.server().received_requests().await.unwrap();
        requests
            .into_iter()
            .filter(|r| r.method.as_str() == "PUT" && r.url.path().contains("/state/"))
            .map(|r| {
                let path = r.url.path().trim_end_matches('/');
                let event = path.rsplit('/').next().unwrap().to_owned();
                (event, serde_json::from_slice(&r.body).unwrap())
            })
            .collect()
    }

    #[tokio::test]
    async fn saving_texts_says_what_failed_and_sends_nothing_else() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        let ok = || server.mock_room_send_state().ok(event_id!("$e"));
        server
            .mock_room_send_state()
            .for_type(StateEventType::RoomName)
            .error500()
            .mount()
            .await;
        ok().mount().await;

        let change = RoomSettingsChange {
            name: Some("Garden".into()),
            topic: Some(" Plants ".into()),
        };
        let report = save_texts(&room, change).await;
        assert_eq!(report.saved, ["topic"]);
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.failed[0].field, "name");
        let sent = sent(&server).await;
        assert!(
            sent.iter()
                .all(|(event, _)| matches!(event.as_str(), "m.room.name" | "m.room.topic"))
        );
        assert_eq!(sent.last().unwrap().1["topic"], "Plants");
    }

    #[tokio::test]
    async fn changing_the_rule_keeps_what_the_server_has() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        server
            .mock_get_room_state_event(&StateEventType::RoomJoinRules, "")
            .ok_json(restricted())
            .mount()
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .mount()
            .await;
        let seen = restricted().to_string();
        let spaces = ["!a:hs.org".to_owned(), "!b:hs.org".to_owned()];
        let shown = change_join_rule(&room, "restricted", &spaces, &seen)
            .await
            .unwrap();
        assert_eq!(shown.spaces, spaces);
        assert_eq!(shown.other_conditions, 2);
        let events = sent(&server).await;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].0, "m.room.join_rules");
        assert_eq!(events[0].1["allow"].as_array().unwrap().len(), 4);
        assert_eq!(events[0].1["allow"][1], restricted()["allow"][1]);
    }

    #[tokio::test]
    async fn a_rule_is_not_changed_blindly() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V6).await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .never()
            .mount()
            .await;
        let invite = json!({ "join_rule": "invite" }).to_string();
        // Not in this version.
        assert!(
            change_join_rule(&room, "knock", &[], &invite)
                .await
                .is_err()
        );
        // The server doesn't say what the rule is now.
        let unreadable = server
            .mock_get_room_state_event(&StateEventType::RoomJoinRules, "")
            .error500()
            .mount_as_scoped()
            .await;
        assert!(
            change_join_rule(&room, "public", &[], &invite)
                .await
                .is_err()
        );
        drop(unreadable);
        // Somebody else changed it since it was shown.
        server
            .mock_get_room_state_event(&StateEventType::RoomJoinRules, "")
            .ok_json(json!({ "join_rule": "private" }))
            .mount()
            .await;
        let refused = change_join_rule(&room, "public", &[], &invite)
            .await
            .unwrap_err();
        assert!(refused.contains("in the meantime"), "{refused}");
    }

    #[tokio::test]
    async fn the_server_is_asked_before_the_local_copy() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        let event = StateEventType::RoomJoinRules;
        {
            let _missing = server
                .mock_get_room_state_event(&event, "")
                .error_not_found()
                .mount_as_scoped()
                .await;
            assert_eq!(server_state(&room, event.clone()).await, Ok(None));
        }
        let f = EventFactory::new()
            .room(room.room_id())
            .sender(room.own_user_id());
        let public =
            f.room_join_rules(matrix_sdk::ruma::events::room::join_rules::JoinRule::Public);
        let client = room.client();
        server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room.room_id()).add_state_event(public),
            )
            .await;
        let _down = server
            .mock_get_room_state_event(&event, "")
            .error500()
            .mount_as_scoped()
            .await;
        assert!(server_state(&room, event.clone()).await.is_err());
        let local = known_state(&room, event).await.unwrap().unwrap();
        assert_eq!(local["join_rule"], "public");
    }

    #[tokio::test]
    async fn encrypting_sends_one_encryption_event() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        server.mock_room_state_encryption().plain().mount().await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .mount()
            .await;
        // The SDK then waits a few seconds for a sync that never comes.
        let _ = encrypt_in(&room).await;
        let events = sent(&server).await;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].0, "m.room.encryption");
        assert_eq!(events[0].1["algorithm"], "m.megolm.v1.aes-sha2");
    }

    #[tokio::test]
    async fn history_is_sent_as_chosen_and_an_unknown_name_sends_nothing() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .mount()
            .await;
        for (name, value) in [
            ("shared", "shared"),
            ("invited", "invited"),
            ("joined", "joined"),
            ("world_readable", "world_readable"),
        ] {
            set_history_in(&room, name).await.unwrap();
            let events = sent(&server).await;
            let (event, content) = events.last().unwrap();
            assert_eq!(event, "m.room.history_visibility");
            assert_eq!(content["history_visibility"], value);
        }
        let sent_before = sent(&server).await.len();
        assert!(set_history_in(&room, "everyone").await.is_err());
        assert!(set_history_in(&room, "").await.is_err());
        assert_eq!(sent(&server).await.len(), sent_before);
    }

    /// The public list is its own endpoint: who can join stays as it is.
    #[tokio::test]
    async fn listing_a_room_changes_the_list_and_nothing_else() {
        for (listed, visibility) in [(true, "public"), (false, "private")] {
            let server = MatrixMockServer::new().await;
            let room = room_on(&server, RoomVersionId::V10).await;
            server
                .mock_room_directory_set_room_visibility()
                .ok()
                .mock_once()
                .mount()
                .await;
            set_listing_in(&room, listed).await.unwrap();
            let requests = server.server().received_requests().await.unwrap();
            let puts: Vec<_> = requests
                .iter()
                .filter(|r| r.method.as_str() == "PUT")
                .collect();
            assert_eq!(puts.len(), 1);
            assert!(puts[0].url.path().contains("/directory/list/room/"));
            let body: Value = serde_json::from_slice(&puts[0].body).unwrap();
            assert_eq!(body["visibility"], visibility);
        }
    }

    /// What the SDK asks before it uploads anything.
    async fn allow_uploads(server: &MatrixMockServer) {
        server
            .mock_authenticated_media_config()
            .ok(UInt::from(50_000_000u32))
            .mount()
            .await;
    }

    fn png() -> Mime {
        "image/png".parse().unwrap()
    }

    #[tokio::test]
    async fn a_picture_is_uploaded_then_set() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        allow_uploads(&server).await;
        server
            .mock_upload()
            .ok(mxc_uri!("mxc://hs.org/pic"))
            .mock_once()
            .mount()
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .mount()
            .await;
        let shown = set_avatar_in(&room, &[1, 2, 3], &png()).await.unwrap();
        let events = sent(&server).await;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].0, "m.room.avatar");
        assert_eq!(events[0].1["url"], "mxc://hs.org/pic");
        assert_eq!(events[0].1["info"]["mimetype"], "image/png");
        assert!(shown.unwrap().contains("mxc://hs.org/pic"));
    }

    #[tokio::test]
    async fn what_is_not_a_picture_or_too_large_is_not_uploaded() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        server
            .mock_upload()
            .ok(mxc_uri!("mxc://hs.org/pic"))
            .never()
            .mount()
            .await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .never()
            .mount()
            .await;
        let text: Mime = "text/plain".parse().unwrap();
        assert_eq!(
            set_avatar_in(&room, b"hello", &text).await.unwrap_err(),
            "The room picture must be an image"
        );
        let huge = vec![0; MAX_AVATAR_BYTES + 1];
        assert_eq!(
            set_avatar_in(&room, &huge, &png()).await.unwrap_err(),
            "That picture is too large (10 MB at most)"
        );
    }

    #[tokio::test]
    async fn a_failed_upload_leaves_the_room_picture_alone() {
        let server = MatrixMockServer::new().await;
        let room = room_on(&server, RoomVersionId::V10).await;
        allow_uploads(&server).await;
        server.mock_upload().error500().expect(1..).mount().await;
        server
            .mock_room_send_state()
            .ok(event_id!("$e"))
            .never()
            .mount()
            .await;
        assert!(set_avatar_in(&room, &[1, 2, 3], &png()).await.is_err());
        assert!(sent(&server).await.is_empty());
    }
}
