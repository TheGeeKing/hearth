//! App preferences that aren't tied to the Matrix account: which GIF provider
//! to use, how GIFs are sent...
//!
//! Plain preferences live in `settings.json` in the app config folder. GIF
//! API keys are secrets: they go to the Windows Credential Manager and never
//! reach the frontend, which only learns whether a key is set.

use std::{
    collections::{BTreeSet, HashMap},
    path::PathBuf,
};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::gifs;

type CmdResult<T> = Result<T, String>;

const KEYRING_SERVICE: &str = "io.github.thegeeking.hearth";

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
    /// Closing the window keeps the app running in the system tray.
    pub close_to_tray: bool,
    /// Rooms and spaces whose notifications are muted, with the time (ms since
    /// the Unix epoch) the mute ends. A far-future time means until unmuted.
    pub muted_rooms: HashMap<String, u64>,
    /// People whose messages never raise a desktop notification.
    pub muted_users: BTreeSet<String>,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

impl Settings {
    /// IDs of rooms and spaces that are muted right now.
    pub fn active_mutes(&self) -> Vec<String> {
        let now = now_ms();
        self.muted_rooms
            .iter()
            .filter(|(_, until)| **until > now)
            .map(|(id, _)| id.clone())
            .collect()
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            notifications: true,
            muted_rooms: HashMap::new(),
            muted_users: BTreeSet::new(),
            close_to_tray: true,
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
    std::fs::write(&path, serde_json::to_string_pretty(settings)?).context("write settings")
}

fn key_entry(provider: GifProvider) -> Result<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, provider.keyring_user()).context("open credential store")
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
    close_to_tray: bool,
}

fn view(settings: &Settings) -> SettingsView {
    SettingsView {
        notifications: settings.notifications,
        close_to_tray: settings.close_to_tray,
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
) -> CmdResult<SettingsView> {
    let mut settings = load(&app);
    settings.notifications = notifications;
    settings.close_to_tray = close_to_tray;
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(view(&settings))
}

/// Muted rooms and spaces that are still muted, with the end of each mute.
#[tauri::command]
pub fn get_muted_rooms(app: AppHandle) -> HashMap<String, u64> {
    let settings = load(&app);
    let now = now_ms();
    settings
        .muted_rooms
        .into_iter()
        .filter(|(_, until)| *until > now)
        .collect()
}

/// Mute a room or space until `until` (ms since the Unix epoch, a far-future
/// time for good), or unmute it with `None`. Returns the mutes still in effect.
#[tauri::command]
pub fn set_room_mute(
    app: AppHandle,
    room_id: String,
    until: Option<u64>,
) -> CmdResult<HashMap<String, u64>> {
    let mut settings = load(&app);
    match until {
        Some(until) => settings.muted_rooms.insert(room_id, until),
        None => settings.muted_rooms.remove(&room_id),
    };
    // Forget the mutes that have run out.
    let now = now_ms();
    settings.muted_rooms.retain(|_, until| *until > now);
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(settings.muted_rooms)
}

/// People muted from notifications.
#[tauri::command]
pub fn get_muted_users(app: AppHandle) -> BTreeSet<String> {
    load(&app).muted_users
}

/// Stop (or resume) desktop notifications for messages from this person.
/// Returns everyone muted.
#[tauri::command]
pub fn set_user_muted(app: AppHandle, user_id: String, muted: bool) -> CmdResult<BTreeSet<String>> {
    let mut settings = load(&app);
    if muted {
        settings.muted_users.insert(user_id);
    } else {
        settings.muted_users.remove(&user_id);
    }
    save(&app, &settings).map_err(|e| format!("{e:#}"))?;
    Ok(settings.muted_users)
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
            entry.set_password(key).map_err(|e| e.to_string())?;
        }
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(e.to_string()),
        },
    }
    Ok(view(&load(&app)))
}
