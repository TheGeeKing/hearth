//! App preferences that aren't tied to the Matrix account: which GIF provider
//! to use, how GIFs are sent...
//!
//! Plain preferences live in `settings.json` in the app config folder. GIF
//! API keys are secrets: they go to the system credential store and never
//! reach the frontend, which only learns whether a key is set.

use std::{
    collections::{BTreeSet, HashMap},
    path::PathBuf,
};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::{
    auth::AppState,
    gifs,
    session::{KEYRING_SERVICE, keyring_error},
};

type CmdResult<T> = Result<T, String>;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum GifProvider {
    #[default]
    Giphy,
    Klipy,
}

impl GifProvider {
    fn keyring_user(self) -> &'static str {
        match self {
            Self::Giphy => "gif-key-giphy",
            Self::Klipy => "gif-key-klipy",
        }
    }
}

/// How a chosen GIF reaches the room.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum GifSendMode {
    /// Download it and upload it to the homeserver: everyone sees it inline,
    /// and it is encrypted in encrypted rooms.
    #[default]
    Upload,
    /// Send the provider's link as a text message, as the providers' terms ask.
    Link,
}

/// Content rating for GIF search.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum GifRating {
    G,
    Pg,
    #[default]
    #[serde(rename = "pg-13")]
    Pg13,
    R,
}

/// Whether a desktop pop-up shows what a message says.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "snake_case")]
pub enum NotificationText {
    #[default]
    Always,
    /// Not for rooms that are encrypted, or not known to be plain.
    NotEncrypted,
    Never,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub gif_provider: GifProvider,
    pub gif_send_mode: GifSendMode,
    pub gif_rating: GifRating,
    /// Stable random ID that KLIPY asks for (per user, for its ranking).
    pub klipy_customer_id: String,
    /// Spaces whose rooms the pack store lists.
    pub pack_spaces: Vec<String>,
    /// Desktop notifications for messages and invites.
    pub notifications: bool,
    /// Whether pop-ups show the text of messages.
    pub notification_text: NotificationText,
    /// Closing the window keeps the app running in the system tray.
    pub close_to_tray: bool,
    /// Read receipts go to the homeserver only, not to the people in the room.
    pub private_receipts: bool,
    /// Mutes of each account, by Matrix user ID.
    pub account_mutes: HashMap<String, AccountMutes>,
    /// Mutes from before accounts had their own: moved into `account_mutes` the
    /// first time they can be, then left empty.
    pub muted_rooms: HashMap<String, u64>,
    pub muted_users: BTreeSet<String>,
}

/// What one account has muted.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct AccountMutes {
    /// Rooms and spaces whose notifications are muted, with the time (ms since
    /// the Unix epoch) the mute ends. A far-future time means until unmuted.
    pub rooms: HashMap<String, u64>,
    /// People whose messages never raise a desktop notification.
    pub users: BTreeSet<String>,
}

impl AccountMutes {
    /// IDs of rooms and spaces that are muted right now.
    pub fn active_rooms(&self) -> Vec<String> {
        let now = now_ms();
        self.rooms
            .iter()
            .filter(|(_, until)| **until > now)
            .map(|(id, _)| id.clone())
            .collect()
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

impl Settings {
    /// The mutes of an account (none if it never muted anything).
    pub fn mutes_of(&self, user_id: &str) -> AccountMutes {
        self.account_mutes.get(user_id).cloned().unwrap_or_default()
    }

    fn mutes_mut(&mut self, user_id: &str) -> &mut AccountMutes {
        self.account_mutes.entry(user_id.to_owned()).or_default()
    }

    /// Give mutes from before accounts had their own to every signed-in account,
    /// which keeps what each of them did. Returns whether anything moved.
    fn migrate_mutes(&mut self, accounts: &[String]) -> bool {
        if accounts.is_empty() || (self.muted_rooms.is_empty() && self.muted_users.is_empty()) {
            return false;
        }
        let rooms = std::mem::take(&mut self.muted_rooms);
        let users = std::mem::take(&mut self.muted_users);
        for account in accounts {
            let mutes = self.mutes_mut(account);
            mutes.rooms.extend(rooms.clone());
            mutes.users.extend(users.clone());
        }
        true
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            notifications: true,
            notification_text: NotificationText::default(),
            private_receipts: false,
            account_mutes: HashMap::new(),
            muted_rooms: HashMap::new(),
            muted_users: BTreeSet::new(),
            // Many Linux desktops (stock GNOME) show no tray icon, so a hidden
            // window would have no visible way back.
            close_to_tray: !cfg!(target_os = "linux"),
            gif_provider: GifProvider::default(),
            gif_send_mode: GifSendMode::default(),
            gif_rating: GifRating::default(),
            klipy_customer_id: crate::session::new_passphrase()[..16].to_owned(),
            pack_spaces: crate::pack_store::DEFAULT_SPACES
                .iter()
                .map(|s| s.to_string())
                .collect(),
        }
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    let read = || -> Result<Settings> {
        let json = std::fs::read_to_string(settings_path(app)?)?;
        Ok(serde_json::from_str(&json)?)
    };
    match read() {
        Ok(mut settings) => {
            // The first default source is invite-only: swap it for the new one.
            if settings.pack_spaces == crate::pack_store::OLD_DEFAULT_SPACES {
                settings.pack_spaces = crate::pack_store::DEFAULT_SPACES
                    .iter()
                    .map(|s| s.to_string())
                    .collect();
                let _ = save(app, &settings);
            }
            let accounts: Vec<String> = crate::session::load_index()
                .map(|i| i.accounts.into_iter().map(|a| a.user_id).collect())
                .unwrap_or_default();
            if settings.migrate_mutes(&accounts) {
                let _ = save(app, &settings);
            }
            settings
        }
        Err(_) => {
            // First run (or unreadable file): start from the defaults, and keep
            // them so the KLIPY customer ID stays the same next time.
            let settings = Settings::default();
            if let Err(e) = save(app, &settings) {
                tracing::warn!("could not save settings: {e:#}");
            }
            settings
        }
    }
}

pub fn save(app: &AppHandle, settings: &Settings) -> Result<()> {
    let path = settings_path(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    write_whole(&path, &serde_json::to_string_pretty(settings)?).context("write settings")
}

/// Write beside the file, then rename: whoever reads it meanwhile sees the old
/// text or the new one, never half a file (which would reset every setting).
fn write_whole(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, text)?;
    std::fs::rename(&temp, path)
}

fn key_entry(provider: GifProvider) -> Result<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, provider.keyring_user())
        .map_err(keyring_error)
        .context("open credential store")
}

pub fn api_key(provider: GifProvider) -> Option<String> {
    key_entry(provider).ok()?.get_password().ok()
}

/// What the Settings screen shows.
#[derive(Serialize)]
pub struct SettingsView {
    gif_provider: GifProvider,
    gif_send_mode: GifSendMode,
    gif_rating: GifRating,
    has_giphy_key: bool,
    has_klipy_key: bool,
    notifications: bool,
    notification_text: NotificationText,
    close_to_tray: bool,
    private_receipts: bool,
}

fn view(settings: &Settings) -> SettingsView {
    SettingsView {
        notifications: settings.notifications,
        notification_text: settings.notification_text,
        close_to_tray: settings.close_to_tray,
        private_receipts: settings.private_receipts,
        gif_provider: settings.gif_provider,
        gif_send_mode: settings.gif_send_mode,
        gif_rating: settings.gif_rating,
        has_giphy_key: api_key(GifProvider::Giphy).is_some(),
        has_klipy_key: api_key(GifProvider::Klipy).is_some(),
    }
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> SettingsView {
    view(&load(&app))
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    gif_provider: GifProvider,
    gif_send_mode: GifSendMode,
    gif_rating: GifRating,
) -> CmdResult<SettingsView> {
    let mut settings = load(&app);
    settings.gif_provider = gif_provider;
    settings.gif_send_mode = gif_send_mode;
    settings.gif_rating = gif_rating;
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(view(&settings))
}

#[tauri::command]
pub fn update_desktop_settings(
    app: AppHandle,
    notifications: bool,
    close_to_tray: bool,
    notification_text: NotificationText,
) -> CmdResult<SettingsView> {
    let mut settings = load(&app);
    settings.notifications = notifications;
    settings.notification_text = notification_text;
    settings.close_to_tray = close_to_tray;
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(view(&settings))
}

/// Whether read receipts are to be sent privately.
pub fn private_receipts(app: &AppHandle) -> bool {
    load(app).private_receipts
}

/// Send read receipts privately from now on, or publicly again. Applies to
/// every account. Refused when the homeserver doesn't know private receipts:
/// rooms would stay unread.
#[tauri::command]
pub async fn set_private_receipts(
    app: AppHandle,
    auth: State<'_, AppState>,
    private: bool,
) -> CmdResult<SettingsView> {
    if private {
        let client = auth.client.lock().await.clone().ok_or("Not signed in")?;
        let supported = crate::receipts::private_supported(&client)
            .await
            .map_err(|e| format!("Could not ask the homeserver: {e}"))?;
        if !supported {
            return Err("Your homeserver doesn't support private read receipts".into());
        }
    }
    let mut settings = load(&app);
    settings.private_receipts = private;
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(view(&settings))
}

/// The signed-in account's Matrix user ID: mutes belong to it.
async fn active_user(auth: &AppState) -> CmdResult<String> {
    let client = auth.client.lock().await.clone().ok_or("Not signed in")?;
    client
        .user_id()
        .map(|id| id.to_string())
        .ok_or_else(|| "Not signed in".to_owned())
}

/// Muted rooms and spaces of this account that are still muted, with the end of each mute.
#[tauri::command]
pub async fn get_muted_rooms(
    app: AppHandle,
    auth: State<'_, AppState>,
) -> CmdResult<HashMap<String, u64>> {
    let user = active_user(&auth).await?;
    let now = now_ms();
    Ok(load(&app)
        .mutes_of(&user)
        .rooms
        .into_iter()
        .filter(|(_, until)| *until > now)
        .collect())
}

/// Mute a room or space until `until` (ms since the Unix epoch, a far-future
/// time for good), or unmute it with `None`. Returns the mutes still in effect.
#[tauri::command]
pub async fn set_room_mute(
    app: AppHandle,
    auth: State<'_, AppState>,
    room_id: String,
    until: Option<u64>,
) -> CmdResult<HashMap<String, u64>> {
    let user = active_user(&auth).await?;
    let mut settings = load(&app);
    let mutes = settings.mutes_mut(&user);
    match until {
        Some(until) => mutes.rooms.insert(room_id, until),
        None => mutes.rooms.remove(&room_id),
    };
    // Forget the mutes that have run out.
    let now = now_ms();
    mutes.rooms.retain(|_, until| *until > now);
    let rooms = mutes.rooms.clone();
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(rooms)
}

/// People this account muted from notifications.
#[tauri::command]
pub async fn get_muted_users(
    app: AppHandle,
    auth: State<'_, AppState>,
) -> CmdResult<BTreeSet<String>> {
    let user = active_user(&auth).await?;
    Ok(load(&app).mutes_of(&user).users)
}

/// Stop (or resume) desktop notifications for messages from this person, for
/// this account. Returns everyone it muted.
#[tauri::command]
pub async fn set_user_muted(
    app: AppHandle,
    auth: State<'_, AppState>,
    user_id: String,
    muted: bool,
) -> CmdResult<BTreeSet<String>> {
    let user = active_user(&auth).await?;
    let mut settings = load(&app);
    let mutes = settings.mutes_mut(&user);
    if muted {
        mutes.users.insert(user_id);
    } else {
        mutes.users.remove(&user_id);
    }
    let users = mutes.users.clone();
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(users)
}

/// Save a provider's API key after checking it works, or remove it (`None`).
#[tauri::command]
pub async fn set_gif_key(
    app: AppHandle,
    provider: GifProvider,
    key: Option<String>,
) -> CmdResult<SettingsView> {
    let entry = key_entry(provider).map_err(|e| format!("{e:#}"))?;
    match key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        Some(key) => {
            let settings = load(&app);
            gifs::check_key(provider, key, &settings).await?;
            entry
                .set_password(key)
                .map_err(|e| format!("{:#}", keyring_error(e)))?;
        }
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(format!("{:#}", keyring_error(e))),
        },
    }
    Ok(view(&load(&app)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file from before this setting keeps what it has, and stays public.
    #[test]
    fn receipts_are_public_until_asked_otherwise() {
        let old = r#"{ "notifications": false, "close_to_tray": true, "gif_rating": "pg" }"#;
        let settings: Settings = serde_json::from_str(old).unwrap();
        assert!(!settings.private_receipts);
        assert!(!settings.notifications && settings.close_to_tray);
        assert_eq!(settings.gif_rating, GifRating::Pg);
    }

    /// An old file has no such setting: pop-ups keep showing the text, as before.
    #[test]
    fn an_old_file_still_loads_and_shows_the_text() {
        let old = r##"{
            "gif_provider": "klipy",
            "gif_send_mode": "link",
            "gif_rating": "r",
            "klipy_customer_id": "abc",
            "pack_spaces": ["#packs:x"],
            "notifications": false,
            "close_to_tray": false,
            "private_receipts": true,
            "account_mutes": { "@a:x": { "rooms": { "!r:x": 5 }, "users": ["@spam:x"] } },
            "muted_rooms": { "!old:x": 7 },
            "muted_users": ["@old:x"]
        }"##;
        let settings: Settings = serde_json::from_str(old).unwrap();
        assert_eq!(settings.notification_text, NotificationText::Always);
        assert_eq!(settings.gif_provider, GifProvider::Klipy);
        assert_eq!(settings.gif_send_mode, GifSendMode::Link);
        assert_eq!(settings.gif_rating, GifRating::R);
        assert_eq!(settings.klipy_customer_id, "abc");
        assert_eq!(settings.pack_spaces, ["#packs:x"]);
        assert!(!settings.notifications && !settings.close_to_tray && settings.private_receipts);
        assert_eq!(settings.mutes_of("@a:x").rooms.get("!r:x"), Some(&5));
        assert!(settings.mutes_of("@a:x").users.contains("@spam:x"));
        assert_eq!(settings.muted_rooms.get("!old:x"), Some(&7));
        assert!(settings.muted_users.contains("@old:x"));
    }

    #[test]
    fn the_text_setting_is_saved_under_a_stable_name() {
        for (value, name) in [
            (NotificationText::Always, "always"),
            (NotificationText::NotEncrypted, "not_encrypted"),
            (NotificationText::Never, "never"),
        ] {
            assert_eq!(serde_json::to_value(value).unwrap(), name);
            let settings: Settings =
                serde_json::from_str(&format!(r#"{{ "notification_text": "{name}" }}"#)).unwrap();
            assert_eq!(settings.notification_text, value);
        }
    }

    #[test]
    fn old_mutes_move_to_every_account_once() {
        let mut settings = Settings::default();
        settings.muted_rooms.insert("!room:x".into(), u64::MAX);
        settings.muted_users.insert("@spam:x".into());

        // Not signed in anywhere yet: nothing to attach them to.
        assert!(!settings.migrate_mutes(&[]));
        assert!(!settings.muted_rooms.is_empty());

        let accounts = ["@a:x".to_owned(), "@b:x".to_owned()];
        assert!(settings.migrate_mutes(&accounts));
        assert!(settings.muted_rooms.is_empty() && settings.muted_users.is_empty());
        for account in &accounts {
            let mutes = settings.mutes_of(account);
            assert!(mutes.rooms.contains_key("!room:x"));
            assert!(mutes.users.contains("@spam:x"));
        }
        assert!(!settings.migrate_mutes(&accounts));

        // Muting on one account leaves the other alone.
        settings.mutes_mut("@a:x").rooms.remove("!room:x");
        assert!(settings.mutes_of("@b:x").rooms.contains_key("!room:x"));
    }
}
