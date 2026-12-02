//! App preferences that aren't tied to the Matrix account: which GIF provider
//! to use, how GIFs are sent...
//!
//! Plain preferences live in `settings.json` in the app config folder. GIF
//! API keys are secrets: they go to the Windows Credential Manager and never
//! reach the frontend, which only learns whether a key is set.

use std::path::PathBuf;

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
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            notifications: true,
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
