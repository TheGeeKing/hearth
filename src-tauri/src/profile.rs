//! User profiles (for the profile card and readable reaction senders), and
//! the private aliases and notes the user keeps about other people.
//!
//! Aliases and notes stay on this machine, encrypted (see `vault`) in
//! `user_notes.enc` in the app config folder, grouped by the signed-in
//! account. An older plaintext `user_notes.json` is encrypted on first read
//! and removed. Matrix account data would
//! sync them across devices, but it isn't encrypted: the homeserver could read
//! every note, which is not what a "private" note promises.

use std::{collections::BTreeMap, path::PathBuf};

use anyhow::{Context, Result};
use futures_util::future::join_all;
use matrix_sdk::{
    Client, Room, RoomMemberships,
    ruma::{
        RoomId, UserId,
        api::client::profile::{AvatarUrl, DisplayName},
        events::room::{MediaSource, member::MembershipState, power_levels::UserPowerLevel},
    },
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex;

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

fn parse_user_id(user_id: &str) -> CmdResult<&UserId> {
    <&UserId>::try_from(user_id.trim()).map_err(|_| format!("\"{user_id}\" is not a valid user ID"))
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct Profile {
    user_id: String,
    display_name: Option<String>,
    /// JSON-encoded `MediaSource`, for `media://`.
    avatar: Option<String>,
    /// Whether we have verified this person's identity.
    verified: bool,
}

/// The room's member event when there is one (it is what others see in that
/// room), otherwise the user's global profile from their homeserver.
#[tauri::command]
pub async fn get_user_profile(
    auth: State<'_, AppState>,
    user_id: String,
    room_id: Option<String>,
) -> CmdResult<Profile> {
    let client = current_client(&auth).await?;
    let user_id = parse_user_id(&user_id)?;
    let avatar_json = |url| serde_json::to_string(&MediaSource::Plain(url)).ok();
    let verified = client
        .encryption()
        .get_user_identity(user_id)
        .await
        .ok()
        .flatten()
        .is_some_and(|identity| identity.is_verified());

    if let Some(room) = room_id
        .as_deref()
        .and_then(|id| RoomId::parse(id).ok())
        .and_then(|id| client.get_room(&id))
        && let Ok(Some(member)) = room.get_member_no_sync(user_id).await
    {
        return Ok(Profile {
            user_id: user_id.to_string(),
            display_name: member.display_name().map(str::to_owned),
            avatar: member
                .avatar_url()
                .map(|u| u.to_owned())
                .and_then(avatar_json),
            verified,
        });
    }

    let profile = client
        .account()
        .fetch_user_profile_of(user_id)
        .await
        .map_err(|e| format!("Could not load the profile: {e}"))?;
    Ok(Profile {
        user_id: user_id.to_string(),
        display_name: profile.get_static::<DisplayName>().ok().flatten(),
        avatar: profile
            .get_static::<AvatarUrl>()
            .ok()
            .flatten()
            .and_then(avatar_json),
        verified,
    })
}

/// Display names of these users as members of the room (for reaction
/// tooltips). Users with no name, or not in the local member list, are left
/// out: the frontend falls back to their localpart.
#[tauri::command]
pub async fn member_names(
    auth: State<'_, AppState>,
    room_id: String,
    user_ids: Vec<String>,
) -> CmdResult<BTreeMap<String, String>> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let lookups = user_ids.iter().map(|id| {
        let room = &room;
        async move {
            let user_id = <&UserId>::try_from(id.as_str()).ok()?;
            let member = room.get_member_no_sync(user_id).await.ok()??;
            Some((id.clone(), member.display_name()?.to_owned()))
        }
    });
    Ok(join_all(lookups).await.into_iter().flatten().collect())
}

#[derive(Serialize, Debug, PartialEq)]
pub struct RoomMemberView {
    user_id: String,
    display_name: Option<String>,
    avatar: Option<String>,
    /// `None` is a power above everyone's: the creator of a room of version 12.
    power_level: Option<i64>,
    membership: Membership,
}

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Membership {
    Joined,
    Invited,
}

#[derive(Serialize)]
pub struct RoomMembers {
    members: Vec<RoomMemberView>,
    /// We may ping everybody with `@room`.
    can_mention_room: bool,
}

/// The members of a room that are joined or, when asked, invited too.
async fn members_of(room: &Room, with_invited: bool) -> CmdResult<Vec<RoomMemberView>> {
    let memberships = if with_invited {
        RoomMemberships::JOIN | RoomMemberships::INVITE
    } else {
        RoomMemberships::JOIN
    };
    let members = room.members(memberships).await.map_err(err)?;
    Ok(members
        .iter()
        .map(|m| RoomMemberView {
            user_id: m.user_id().to_string(),
            display_name: m.display_name().map(str::to_owned),
            avatar: m
                .avatar_url()
                .map(|u| u.to_owned())
                .and_then(|u| serde_json::to_string(&MediaSource::Plain(u)).ok()),
            power_level: match m.power_level() {
                UserPowerLevel::Int(n) => Some(i64::from(n)),
                _ => None,
            },
            membership: if *m.membership() == MembershipState::Invite {
                Membership::Invited
            } else {
                Membership::Joined
            },
        })
        .collect())
}

/// Joined members of a room, for the `@` autocomplete.
#[tauri::command]
pub async fn list_room_members(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<RoomMembers> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let members = members_of(&room, false).await?;
    let can_mention_room = match client.user_id() {
        Some(me) => room
            .power_levels()
            .await
            .map(|p| p.user_can_trigger_room_notification(me))
            .unwrap_or(false),
        None => false,
    };
    Ok(RoomMembers {
        members,
        can_mention_room,
    })
}

/// Joined and invited people of a room, for the members panel.
#[tauri::command]
pub async fn list_room_people(
    auth: State<'_, AppState>,
    room_id: String,
) -> CmdResult<Vec<RoomMemberView>> {
    let client = current_client(&auth).await?;
    let room_id = RoomId::parse(&room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    members_of(&room, true).await
}

// ---------------------------------------------------------------------------
// Private aliases and notes
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct UserNote {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alias: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

/// Own user ID → (other user ID → note).
type NotesFile = BTreeMap<String, BTreeMap<String, UserNote>>;

/// Serializes read-modify-write of the notes file.
#[derive(Default)]
pub struct NotesLock(Mutex<()>);

/// Bound to the ciphertext, so the notes file can't be swapped for another one.
const NOTES_CONTEXT: &str = "user-notes";

fn notes_path(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join("user_notes.enc"))
}

/// The plaintext file older versions wrote.
fn legacy_notes_path(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join("user_notes.json"))
}

/// Read the notes: `Ok(empty)` when there are none yet, `Err` when a file
/// exists but can't be read (lost key, damaged file).
fn load_notes(app: &AppHandle) -> Result<NotesFile> {
    let path = notes_path(app)?;
    match std::fs::read(&path) {
        Ok(sealed) => {
            let plain = crate::vault::open(NOTES_CONTEXT, &sealed)?;
            return Ok(serde_json::from_slice(&plain)?);
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e).context("read user notes"),
    }

    // Migrate notes written in plaintext by an older version.
    let legacy = legacy_notes_path(app)?;
    let Ok(json) = std::fs::read_to_string(&legacy) else {
        return Ok(NotesFile::default());
    };
    let notes: NotesFile = serde_json::from_str(&json).context("parse the old user notes")?;
    save_notes(app, &notes)?;
    // Overwrite before deleting, so the text isn't left in a free disk block
    // (best effort: SSDs and journals may still keep a copy).
    let _ = std::fs::write(&legacy, vec![b' '; json.len()]);
    let _ = std::fs::remove_file(&legacy);
    Ok(notes)
}

fn save_notes(app: &AppHandle, notes: &NotesFile) -> Result<()> {
    let path = notes_path(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let sealed = crate::vault::seal(NOTES_CONTEXT, &serde_json::to_vec(notes)?)?;
    // Write beside the file, then rename: a crash never leaves half a file.
    let temp = path.with_extension("enc.tmp");
    std::fs::write(&temp, sealed).context("write user notes")?;
    std::fs::rename(&temp, &path).context("replace user notes")
}

/// Set an unreadable notes file aside (it is kept, never deleted) so new notes
/// can be saved.
fn set_unreadable_notes_aside(app: &AppHandle) {
    if let Ok(path) = notes_path(app) {
        let _ = std::fs::rename(&path, path.with_extension("enc.unreadable"));
    }
}

/// The private alias `me` gave to `user_id`, if any. Unreadable notes count as
/// none, so callers such as notifications never fail on them.
pub fn alias_of(app: &AppHandle, me: &str, user_id: &str) -> Option<String> {
    let mut file = load_notes(app).ok()?;
    file.remove(me)?.remove(user_id)?.alias
}

async fn own_user_id(auth: &AppState) -> CmdResult<String> {
    let client = current_client(auth).await?;
    client
        .user_id()
        .map(|id| id.to_string())
        .ok_or_else(|| "Not signed in".to_owned())
}

/// Aliases and notes of the signed-in account, by user ID.
#[tauri::command]
pub async fn get_user_notes(
    app: AppHandle,
    auth: State<'_, AppState>,
) -> CmdResult<BTreeMap<String, UserNote>> {
    let me = own_user_id(&auth).await?;
    let mut notes = load_notes(&app).unwrap_or_else(|e| {
        tracing::warn!("could not read the user notes: {e:#}");
        NotesFile::default()
    });
    Ok(notes.remove(&me).unwrap_or_default())
}

/// Set (or clear, with empty strings) the alias and note for a user. Returns
/// all notes of the signed-in account.
#[tauri::command]
pub async fn set_user_note(
    app: AppHandle,
    auth: State<'_, AppState>,
    lock: State<'_, NotesLock>,
    user_id: String,
    alias: Option<String>,
    note: Option<String>,
) -> CmdResult<BTreeMap<String, UserNote>> {
    let me = own_user_id(&auth).await?;
    let user_id = parse_user_id(&user_id)?.to_string();
    let clean = |s: Option<String>| s.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let entry = UserNote {
        alias: clean(alias),
        note: clean(note),
    };

    let _guard = lock.0.lock().await;
    let mut file = load_notes(&app).unwrap_or_else(|e| {
        tracing::warn!("the user notes can't be read, keeping the file aside: {e:#}");
        set_unreadable_notes_aside(&app);
        NotesFile::default()
    });
    let mine = file.entry(me.clone()).or_default();
    if entry.alias.is_none() && entry.note.is_none() {
        mine.remove(&user_id);
    } else {
        mine.insert(user_id, entry);
    }
    save_notes(&app, &file).map_err(|e| format!("{e:#}"))?;
    Ok(file.remove(&me).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{RoomVersionId, int, room_id, user_id},
        test_utils::mocks::MatrixMockServer,
    };
    use matrix_sdk_test::{JoinedRoomBuilder, event_factory::EventFactory};

    use super::*;

    /// A room with its creator (power above everyone's), an admin, a plain
    /// member and an invited person.
    #[tokio::test]
    async fn people_are_joined_and_invited_but_members_only_joined() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        let (maya, sam) = (user_id!("@maya:hs.org"), user_id!("@sam:hs.org"));
        let room_id = room_id!("!r:hs.org");
        let f = EventFactory::new().room(room_id).sender(&me);
        server
            .mock_get_members()
            .ok(vec![
                f.member(&me).into_raw(),
                f.member(maya).display_name("Maya").into_raw(),
                f.member(sam).invited(sam).into_raw(),
            ])
            .mount()
            .await;
        let room = server
            .sync_room(
                &client,
                JoinedRoomBuilder::new(room_id)
                    .add_state_event(f.create(&me, RoomVersionId::V12))
                    .add_state_event(f.power_levels().set_users([(maya.to_owned(), int!(100))])),
            )
            .await;

        let mut joined = members_of(&room, false).await.unwrap();
        joined.sort_by(|a, b| a.user_id.cmp(&b.user_id));
        let summary = |list: &[RoomMemberView]| {
            list.iter()
                .map(|m| (m.user_id.clone(), m.power_level, m.membership))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            summary(&joined),
            vec![
                (me.to_string(), None, Membership::Joined),
                (maya.to_string(), Some(100), Membership::Joined),
            ]
        );

        let mut people = members_of(&room, true).await.unwrap();
        people.sort_by(|a, b| a.user_id.cmp(&b.user_id));
        assert_eq!(
            summary(&people),
            vec![
                (me.to_string(), None, Membership::Joined),
                (maya.to_string(), Some(100), Membership::Joined),
                (sam.to_string(), Some(0), Membership::Invited),
            ]
        );
        assert_eq!(people[1].display_name.as_deref(), Some("Maya"));
    }
}
