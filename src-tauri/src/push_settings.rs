//! The account's push rules as a handful of switches: what notifies you, in
//! which kinds of rooms, and on which keywords. The rules live on the
//! homeserver, so Element and every other client follow the same settings, and
//! the desktop notifications in `notifications` obey them.

use matrix_sdk::{
    Client,
    notification_settings::{IsEncrypted, IsOneToOne, NotificationSettings, RoomNotificationMode},
    ruma::{RoomId, push::RuleKind},
};
use serde::Serialize;
use tauri::State;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
pub struct PushSettings {
    /// All notifications for the account. Off silences everything.
    enabled: bool,
    /// all | mentions | mute, for chats with exactly two people.
    one_to_one: &'static str,
    /// Same, for every other room.
    group: &'static str,
    keywords: Vec<String>,
    mentions: bool,
    room_mentions: bool,
    invites: bool,
    /// Messages sent by bots (`m.notice`).
    bot_notices: bool,
    room_upgrades: bool,
    reactions: bool,
}

fn mode_name(mode: RoomNotificationMode) -> &'static str {
    match mode {
        RoomNotificationMode::AllMessages => "all",
        RoomNotificationMode::MentionsAndKeywordsOnly => "mentions",
        RoomNotificationMode::Mute => "mute",
    }
}

fn parse_mode(mode: &str) -> CmdResult<RoomNotificationMode> {
    match mode {
        "all" => Ok(RoomNotificationMode::AllMessages),
        "mentions" => Ok(RoomNotificationMode::MentionsAndKeywordsOnly),
        "mute" => Ok(RoomNotificationMode::Mute),
        other => Err(format!("Unknown notification mode: {other}")),
    }
}

/// Rule ids behind each switch. The first one is the one that is read; every
/// one is written, skipping rules an older server doesn't have.
fn rule_ids(key: &str) -> CmdResult<&'static [&'static str]> {
    Ok(match key {
        "enabled" => &[".m.rule.master"],
        "mentions" => &[".m.rule.is_user_mention", ".m.rule.contains_display_name"],
        "room_mentions" => &[".m.rule.is_room_mention", ".m.rule.roomnotif"],
        "invites" => &[".m.rule.invite_for_me"],
        "bot_notices" => &[".m.rule.suppress_notices"],
        "room_upgrades" => &[".m.rule.tombstone"],
        "reactions" => &[".m.rule.reaction"],
        other => return Err(format!("Unknown notification setting: {other}")),
    })
}

/// Master and "suppress bot notices" are rules that turn notifications *off*
/// when enabled, so the switch the user sees is the opposite of the rule.
fn inverted(key: &str) -> bool {
    matches!(key, "enabled" | "bot_notices")
}

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

async fn switch(settings: &NotificationSettings, key: &str) -> bool {
    let id = rule_ids(key).ok().and_then(|ids| ids.first().copied());
    let rule = match id {
        Some(id) => settings
            .is_push_rule_enabled(RuleKind::Override, id)
            .await
            .unwrap_or(false),
        None => false,
    };
    rule != inverted(key)
}

async fn read(client: &Client) -> PushSettings {
    let settings = client.notification_settings().await;
    let default = |one_to_one| {
        let settings = &settings;
        async move {
            mode_name(
                settings
                    .get_default_room_notification_mode(IsEncrypted::No, one_to_one)
                    .await,
            )
        }
    };
    let mut keywords: Vec<String> = settings.enabled_keywords().await.into_iter().collect();
    keywords.sort();
    PushSettings {
        enabled: switch(&settings, "enabled").await,
        one_to_one: default(IsOneToOne::Yes).await,
        group: default(IsOneToOne::No).await,
        keywords,
        mentions: switch(&settings, "mentions").await,
        room_mentions: switch(&settings, "room_mentions").await,
        invites: switch(&settings, "invites").await,
        bot_notices: switch(&settings, "bot_notices").await,
        room_upgrades: switch(&settings, "room_upgrades").await,
        reactions: switch(&settings, "reactions").await,
    }
}

/// The rules come back from the server through sync, so right after a change
/// the local copy can still be the old one. Wait briefly until it shows it.
async fn read_when(client: &Client, done: impl Fn(&PushSettings) -> bool) -> PushSettings {
    let mut settings = read(client).await;
    for _ in 0..20 {
        if done(&settings) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        settings = read(client).await;
    }
    settings
}

#[tauri::command]
pub async fn push_settings(auth: State<'_, AppState>) -> CmdResult<PushSettings> {
    Ok(read(&current_client(&auth).await?).await)
}

/// Turn one switch on or off (`key` is a field of `PushSettings`).
#[tauri::command]
pub async fn set_push_switch(
    auth: State<'_, AppState>,
    key: String,
    enabled: bool,
) -> CmdResult<PushSettings> {
    let client = current_client(&auth).await?;
    let settings = client.notification_settings().await;
    let rule_enabled = enabled != inverted(&key);
    for (i, id) in rule_ids(&key)?.iter().enumerate() {
        match settings
            .set_push_rule_enabled(RuleKind::Override, *id, rule_enabled)
            .await
        {
            Ok(()) => {}
            // Legacy rules may be missing; the main one must work.
            Err(e) if i > 0 => tracing::debug!("push rule {id}: {e}"),
            Err(e) => return Err(err(e)),
        }
    }
    Ok(read(&client).await)
}

/// Set what notifies for all chats with two people, or for all other rooms.
#[tauri::command]
pub async fn set_push_default(
    auth: State<'_, AppState>,
    one_to_one: bool,
    mode: String,
) -> CmdResult<PushSettings> {
    let mode = parse_mode(&mode)?;
    let client = current_client(&auth).await?;
    let settings = client.notification_settings().await;
    let one_to_one_kind = IsOneToOne::from(one_to_one);
    for encrypted in [IsEncrypted::No, IsEncrypted::Yes] {
        settings
            .set_default_room_notification_mode(encrypted, one_to_one_kind, mode)
            .await
            .map_err(err)?;
    }
    Ok(read(&client).await)
}

#[tauri::command]
pub async fn add_push_keyword(
    auth: State<'_, AppState>,
    keyword: String,
) -> CmdResult<PushSettings> {
    let keyword = keyword.trim().to_lowercase();
    if keyword.is_empty() || keyword.len() > 100 {
        return Err("A keyword must be 1 to 100 characters".into());
    }
    let client = current_client(&auth).await?;
    client
        .notification_settings()
        .await
        .add_keyword(keyword.clone())
        .await
        .map_err(err)?;
    Ok(read_when(&client, |s| s.keywords.contains(&keyword)).await)
}

#[tauri::command]
pub async fn remove_push_keyword(
    auth: State<'_, AppState>,
    keyword: String,
) -> CmdResult<PushSettings> {
    let client = current_client(&auth).await?;
    client
        .notification_settings()
        .await
        .remove_keyword(&keyword)
        .await
        .map_err(err)?;
    let gone = keyword.to_lowercase();
    Ok(read_when(&client, |s| !s.keywords.contains(&gone)).await)
}

#[derive(Serialize)]
pub struct RoomPushMode {
    /// What this room is set to, or none when it follows the defaults.
    custom: Option<&'static str>,
    /// What applies to it right now.
    effective: &'static str,
}

async fn room_mode(client: &Client, room_id: &str) -> CmdResult<RoomPushMode> {
    let room_id = RoomId::parse(room_id).map_err(err)?;
    let room = client.get_room(&room_id).ok_or("Unknown room")?;
    let settings = client.notification_settings().await;
    let custom = settings
        .get_user_defined_room_notification_mode(&room_id)
        .await;
    let effective = match custom {
        Some(mode) => mode,
        None => {
            let encrypted = !matches!(
                room.encryption_state(),
                matrix_sdk::EncryptionState::NotEncrypted
            );
            settings
                .get_default_room_notification_mode(
                    IsEncrypted::from(encrypted),
                    IsOneToOne::from(room.active_members_count() == 2),
                )
                .await
        }
    };
    Ok(RoomPushMode {
        custom: custom.map(mode_name),
        effective: mode_name(effective),
    })
}

#[tauri::command]
pub async fn room_push_mode(auth: State<'_, AppState>, room_id: String) -> CmdResult<RoomPushMode> {
    room_mode(&current_client(&auth).await?, &room_id).await
}

/// Set what notifies for one room (`all`, `mentions`, `mute`), or `None` to
/// follow the account defaults again. Saved on the homeserver.
#[tauri::command]
pub async fn set_room_push_mode(
    auth: State<'_, AppState>,
    room_id: String,
    mode: Option<String>,
) -> CmdResult<RoomPushMode> {
    let mode = mode.as_deref().map(parse_mode).transpose()?;
    let client = current_client(&auth).await?;
    let id = RoomId::parse(&room_id).map_err(err)?;
    let settings = client.notification_settings().await;
    match mode {
        Some(mode) => settings.set_room_notification_mode(&id, mode).await,
        None => settings.delete_user_defined_room_rules(&id).await,
    }
    .map_err(err)?;
    room_mode(&client, &room_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes_round_trip() {
        for name in ["all", "mentions", "mute"] {
            assert_eq!(mode_name(parse_mode(name).unwrap()), name);
        }
        assert!(parse_mode("loud").is_err());
    }

    #[test]
    fn every_switch_has_rules() {
        for key in [
            "enabled",
            "mentions",
            "room_mentions",
            "invites",
            "bot_notices",
            "room_upgrades",
            "reactions",
        ] {
            assert!(!rule_ids(key).unwrap().is_empty());
        }
        assert!(rule_ids("nope").is_err());
        assert!(inverted("enabled") && !inverted("mentions"));
    }
}
