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

use crate::{auth::AppState, gifs, secrets};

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

    fn forget_mutes(&mut self, user_id: &str) {
        self.account_mutes.remove(user_id);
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
            // A phone shows a permanent notification to stay connected: opt in.
            close_to_tray: !cfg!(any(target_os = "linux", target_os = "android")),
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

/// Held from reading the file to writing it back, so two changes at once
/// can't both start from the same text and lose one of them. Never held
/// across an await.
static CHANGES: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn accounts_signed_in() -> Vec<String> {
    crate::session::load_index()
        .map(|i| i.accounts.into_iter().map(|a| a.user_id).collect())
        .unwrap_or_default()
}

/// The settings, for whoever only reads them. If the file can't be read they
/// are the defaults, except that read receipts stay private (nobody asked for
/// them to go to the room), and nothing is written over the file.
pub fn load(app: &AppHandle) -> Settings {
    let Ok(path) = settings_path(app) else {
        return unreadable_defaults();
    };
    load_in(&path, &accounts_signed_in())
}

fn load_in(path: &std::path::Path, accounts: &[String]) -> Settings {
    let _guard = CHANGES.lock().unwrap_or_else(|e| e.into_inner());
    read_in(path, accounts).unwrap_or_else(|e| {
        tracing::warn!("could not read settings: {e:#}");
        unreadable_defaults()
    })
}

/// Change the settings and save them. Fails, writing nothing, when the file
/// can't be read: saving the defaults plus this change would erase the rest.
pub fn change(app: &AppHandle, apply: impl FnOnce(&mut Settings)) -> Result<Settings> {
    change_in(&settings_path(app)?, &accounts_signed_in(), apply)
}

/// Delete what an account muted, when it is signed out.
pub fn forget_mutes(app: &AppHandle, user_id: &str) -> Result<()> {
    change(app, |settings| settings.forget_mutes(user_id)).map(drop)
}

fn unreadable_defaults() -> Settings {
    Settings {
        private_receipts: true,
        ..Settings::default()
    }
}

fn change_in(
    path: &std::path::Path,
    accounts: &[String],
    apply: impl FnOnce(&mut Settings),
) -> Result<Settings> {
    let _guard = CHANGES.lock().unwrap_or_else(|e| e.into_inner());
    let mut settings = read_in(path, accounts).context("could not read the settings file")?;
    apply(&mut settings);
    save_in(path, &settings)?;
    Ok(settings)
}

/// Read the file at `path`, tidying it when needed. Only an error when the file
/// exists but can't be read. The caller holds `CHANGES`: this may save.
fn read_in(path: &std::path::Path, accounts: &[String]) -> Result<Settings> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // First run: start from the defaults, and keep them so the KLIPY
            // customer ID stays the same next time.
            let settings = Settings::default();
            if let Err(e) = save_in(path, &settings) {
                tracing::warn!("could not save settings: {e:#}");
            }
            return Ok(settings);
        }
        Err(e) => return Err(e).context("read settings"),
    };
    let mut dirty = false;
    let mut settings = match serde_json::from_slice::<Settings>(&bytes) {
        Ok(settings) => settings,
        Err(_) => {
            // Keep what still makes sense, and a copy of the file as it was.
            let settings = recover(&bytes);
            if copy_exists(path, &bytes) {
                tracing::warn!("settings file is not valid, a copy of it is already kept");
            } else {
                let copy = path.with_extension(format!("json.broken-{}", now_ms()));
                std::fs::write(&copy, &bytes).context("keep a copy of the settings file")?;
                tracing::warn!("settings file is not valid, kept a copy at {copy:?}");
            }
            dirty = true;
            settings
        }
    };
    // The first default source is invite-only: swap it for the new one.
    if settings.pack_spaces == crate::pack_store::OLD_DEFAULT_SPACES {
        settings.pack_spaces = crate::pack_store::DEFAULT_SPACES
            .iter()
            .map(|s| s.to_string())
            .collect();
        dirty = true;
    }
    dirty |= settings.migrate_mutes(accounts);
    if dirty && let Err(e) = save_in(path, &settings) {
        tracing::warn!("could not save settings: {e:#}");
    }
    Ok(settings)
}

/// Whether a broken copy with exactly these bytes already sits beside the file.
fn copy_exists(path: &std::path::Path, bytes: &[u8]) -> bool {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return false;
    };
    let prefix = format!("{}.broken", name.to_string_lossy());
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|e| {
        e.file_name().to_string_lossy().starts_with(&prefix)
            && std::fs::read(e.path()).is_ok_and(|b| b == bytes)
    })
}

/// The defaults, with each field of the file that still parses on its own.
/// When the file's receipts value can't be known, receipts stay private.
fn recover(bytes: &[u8]) -> Settings {
    let mut settings = Settings::default();
    let Ok(serde_json::Value::Object(file)) = serde_json::from_slice(bytes) else {
        return unreadable_defaults();
    };
    let receipts_unknown = file
        .get("private_receipts")
        .is_some_and(|v| !v.is_boolean());
    for (key, value) in file {
        let mut candidate = serde_json::to_value(&settings).unwrap_or_default();
        if let Some(fields) = candidate.as_object_mut() {
            fields.insert(key, value);
        }
        if let Ok(next) = serde_json::from_value(candidate) {
            settings = next;
        }
    }
    if receipts_unknown {
        settings.private_receipts = true;
    }
    settings
}

fn save_in(path: &std::path::Path, settings: &Settings) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    write_whole(path, &serde_json::to_string_pretty(settings)?).context("write settings")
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

pub fn api_key(provider: GifProvider) -> Option<String> {
    secrets::get(provider.keyring_user()).ok().flatten()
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
    let settings = change(&app, |settings| {
        settings.gif_provider = gif_provider;
        settings.gif_send_mode = gif_send_mode;
        settings.gif_rating = gif_rating;
    })
    .map_err(|e| format!("{e:#}"))?;
    Ok(view(&settings))
}

#[tauri::command]
pub fn update_desktop_settings(
    app: AppHandle,
    notifications: bool,
    close_to_tray: bool,
    notification_text: NotificationText,
) -> CmdResult<SettingsView> {
    let settings = change(&app, |settings| {
        settings.notifications = notifications;
        settings.notification_text = notification_text;
        settings.close_to_tray = close_to_tray;
    })
    .map_err(|e| format!("{e:#}"))?;
    crate::background::update_keep_alive(&app);
    crate::push::sync_filter(&app);
    Ok(view(&settings))
}

/// Whether read receipts are to be sent privately.
pub fn private_receipts(app: &AppHandle) -> bool {
    load(app).private_receipts
}

/// Whether read receipts may be made private: the homeserver must know them,
/// or rooms would stay unread. Going back to public asks nothing.
async fn private_allowed(client: Option<&matrix_sdk::Client>, private: bool) -> CmdResult<()> {
    if !private {
        return Ok(());
    }
    let client = client.ok_or("Not signed in")?;
    let supported = crate::receipts::private_supported(client)
        .await
        .map_err(|e| format!("Could not ask the homeserver: {e}"))?;
    if supported {
        Ok(())
    } else {
        Err("Your homeserver doesn't support private read receipts".into())
    }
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
    let client = auth.client.lock().await.clone();
    private_allowed(client.as_ref(), private).await?;
    let settings = change(&app, |settings| settings.private_receipts = private)
        .map_err(|e| format!("{e:#}"))?;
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
    let settings = change(&app, |settings| {
        let mutes = settings.mutes_mut(&user);
        match until {
            Some(until) => mutes.rooms.insert(room_id, until),
            None => mutes.rooms.remove(&room_id),
        };
        // Forget the mutes that have run out.
        let now = now_ms();
        mutes.rooms.retain(|_, until| *until > now);
    })
    .map_err(|e| format!("{e:#}"))?;
    crate::push::sync_filter(&app);
    Ok(settings.mutes_of(&user).rooms)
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
    let settings = change(&app, |settings| {
        let mutes = settings.mutes_mut(&user);
        if muted {
            mutes.users.insert(user_id);
        } else {
            mutes.users.remove(&user_id);
        }
    })
    .map_err(|e| format!("{e:#}"))?;
    Ok(settings.mutes_of(&user).users)
}

/// Save a provider's API key after checking it works, or remove it (`None`).
#[tauri::command]
pub async fn set_gif_key(
    app: AppHandle,
    provider: GifProvider,
    key: Option<String>,
) -> CmdResult<SettingsView> {
    match key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        Some(key) => {
            let settings = load(&app);
            gifs::check_key(provider, key, &settings).await?;
            secrets::set(provider.keyring_user(), key).map_err(|e| format!("{e:#}"))?;
        }
        None => secrets::delete(provider.keyring_user()).map_err(|e| format!("{e:#}"))?,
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

    #[test]
    fn signing_out_forgets_the_mutes_of_that_account_only() {
        let mut settings = Settings::default();
        for account in ["@a:x", "@b:x"] {
            let mutes = settings.mutes_mut(account);
            mutes.rooms.insert("!room:x".into(), u64::MAX);
            mutes.users.insert("@spam:x".into());
        }
        settings.forget_mutes("@a:x");
        let text = serde_json::to_string(&settings).unwrap();
        assert!(!text.contains("@a:x"));
        assert!(settings.mutes_of("@b:x").rooms.contains_key("!room:x"));
    }

    /// A folder of its own, so no test touches the real settings.
    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "hearth-settings-{name}-{}-{}",
                std::process::id(),
                now_ms()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self) -> std::path::PathBuf {
            self.0.join("settings.json")
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn copies_of_the_file(dir: &TempDir) -> Vec<std::path::PathBuf> {
        std::fs::read_dir(&dir.0)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| {
                p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("settings.json.broken")
            })
            .collect()
    }

    #[test]
    fn a_missing_file_gets_the_defaults_and_keeps_them() {
        let dir = TempDir::new("absent");
        let first = load_in(&dir.file(), &[]);
        assert!(dir.file().exists());
        assert!(!first.private_receipts);
        // The same KLIPY customer ID next time.
        assert_eq!(
            load_in(&dir.file(), &[]).klipy_customer_id,
            first.klipy_customer_id
        );
    }

    /// A file that can't be read (a folder stands in for a locked one) is never
    /// written over, and a change fails instead of saving the defaults.
    #[test]
    fn an_unreadable_file_is_left_alone_and_a_change_fails() {
        let dir = TempDir::new("unreadable");
        std::fs::create_dir(dir.file()).unwrap();
        let mut ran = false;
        let result = change_in(&dir.file(), &[], |s| {
            ran = true;
            s.notifications = false;
        });
        let message = format!("{:#}", result.unwrap_err());
        assert!(
            message.contains("could not read the settings file"),
            "{message}"
        );
        assert!(!ran);
        assert!(dir.file().is_dir(), "nothing was written over it");
        assert!(!dir.0.join("settings.json.tmp").exists());
    }

    /// While the file can't be read, receipts are not sent to the room.
    #[test]
    fn receipts_stay_private_while_the_file_is_unreadable() {
        let dir = TempDir::new("unreadable-receipts");
        std::fs::create_dir(dir.file()).unwrap();
        assert!(load_in(&dir.file(), &[]).private_receipts);
        assert!(dir.file().is_dir());
    }

    #[test]
    fn a_file_that_does_not_fit_keeps_the_fields_that_do() {
        let dir = TempDir::new("partly-valid");
        let text = r##"{
            "private_receipts": true,
            "account_mutes": { "@a:x": { "rooms": { "!r:x": 5 }, "users": ["@spam:x"] } },
            "gif_rating": "not-a-rating",
            "notifications": "yes",
            "close_to_tray": false
        }"##;
        std::fs::write(dir.file(), text).unwrap();

        let settings = load_in(&dir.file(), &[]);
        assert!(settings.private_receipts);
        assert_eq!(settings.mutes_of("@a:x").rooms.get("!r:x"), Some(&5));
        assert!(settings.mutes_of("@a:x").users.contains("@spam:x"));
        assert!(!settings.close_to_tray);
        // The rest is the defaults.
        assert_eq!(settings.gif_rating, GifRating::default());
        assert!(settings.notifications);

        let copies = copies_of_the_file(&dir);
        assert_eq!(copies.len(), 1);
        assert_eq!(std::fs::read_to_string(&copies[0]).unwrap(), text);
        // What is saved now reads back as it is, and no new copy is made.
        let again = load_in(&dir.file(), &[]);
        assert!(again.private_receipts && !again.close_to_tray);
        assert_eq!(copies_of_the_file(&dir).len(), 1);
    }

    /// When the receipts value can't be known, receipts stay private.
    #[test]
    fn receipts_stay_private_when_their_value_cannot_be_known() {
        for text in [
            "",
            "{ \"private_rec",
            "[1, 2]",
            r#"{ "private_receipts": "yes" }"#,
        ] {
            assert!(recover(text.as_bytes()).private_receipts, "{text}");
        }
        // A file of an older version, with another broken field, stays public.
        assert!(!recover(br#"{ "gif_rating": "not-a-rating" }"#).private_receipts);
        assert!(!recover(br#"{ "private_receipts": false }"#).private_receipts);
        assert!(recover(br#"{ "private_receipts": true }"#).private_receipts);
    }

    /// If saving the repaired file keeps failing, one copy is kept, not one per load.
    #[test]
    fn a_failing_save_does_not_pile_up_copies() {
        let dir = TempDir::new("failing-save");
        std::fs::write(dir.file(), "{ \"private_rec").unwrap();
        // A folder where the temporary file goes makes every save fail.
        std::fs::create_dir(dir.0.join("settings.json.tmp")).unwrap();
        for _ in 0..3 {
            load_in(&dir.file(), &[]);
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        assert_eq!(copies_of_the_file(&dir).len(), 1);
    }

    #[test]
    fn a_file_that_is_not_json_is_kept_and_replaced_by_the_defaults() {
        let dir = TempDir::new("garbage");
        std::fs::write(dir.file(), "{ \"private_rec").unwrap();
        let settings = load_in(&dir.file(), &[]);
        assert_eq!(settings.gif_rating, GifRating::default());
        let copies = copies_of_the_file(&dir);
        assert_eq!(copies.len(), 1);
        assert_eq!(
            std::fs::read_to_string(&copies[0]).unwrap(),
            "{ \"private_rec"
        );
        assert!(
            serde_json::from_str::<Settings>(&std::fs::read_to_string(dir.file()).unwrap()).is_ok()
        );
    }

    #[test]
    fn a_change_is_saved_and_kept_with_the_rest() {
        let dir = TempDir::new("change");
        std::fs::write(
            dir.file(),
            r#"{ "gif_rating": "r", "private_receipts": true }"#,
        )
        .unwrap();
        let changed = change_in(&dir.file(), &[], |s| s.close_to_tray = false).unwrap();
        assert!(!changed.close_to_tray);
        let saved = load_in(&dir.file(), &[]);
        assert!(!saved.close_to_tray && saved.private_receipts);
        assert_eq!(saved.gif_rating, GifRating::R);
    }

    /// Two changes at once: both are in the file at the end.
    #[test]
    fn changes_at_the_same_time_are_both_kept() {
        let dir = TempDir::new("concurrent");
        load_in(&dir.file(), &[]);
        let path = dir.file();
        let threads: Vec<_> = (0..16)
            .map(|n| {
                let path = path.clone();
                std::thread::spawn(move || {
                    change_in(&path, &[], |s| {
                        s.mutes_mut("@a:x").users.insert(format!("@user{n}:x"));
                    })
                    .unwrap();
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(load_in(&path, &[]).mutes_of("@a:x").users.len(), 16);
    }

    #[test]
    fn writing_replaces_the_file_and_leaves_no_temp() {
        let dir = TempDir::new("write");
        std::fs::write(dir.file(), "old").unwrap();
        write_whole(&dir.file(), "new").unwrap();
        assert_eq!(std::fs::read_to_string(dir.file()).unwrap(), "new");
        assert!(!dir.0.join("settings.json.tmp").exists());
    }

    /// When the temp file can't be written (a folder is in its place) the file
    /// that is there is not touched.
    #[test]
    fn an_unwritable_temp_leaves_the_old_content() {
        let dir = TempDir::new("write-fails");
        std::fs::write(dir.file(), "old").unwrap();
        std::fs::create_dir(dir.0.join("settings.json.tmp")).unwrap();
        assert!(write_whole(&dir.file(), "new").is_err());
        assert_eq!(std::fs::read_to_string(dir.file()).unwrap(), "old");
    }

    #[test]
    fn writers_at_the_same_time_leave_one_whole_file() {
        let dir = TempDir::new("write-race");
        let path = dir.file();
        let threads: Vec<_> = (0..8)
            .map(|n| {
                let path = path.clone();
                std::thread::spawn(move || {
                    for round in 0..20 {
                        let text = format!(r#"{{ "klipy_customer_id": "{n}-{round}" }}"#);
                        write_whole(&path, &text).unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(serde_json::from_str::<Settings>(&text).is_ok(), "{text}");
        assert!(!dir.0.join("settings.json.tmp").exists());
    }

    async fn client_of_version(
        server: &matrix_sdk::test_utils::mocks::MatrixMockServer,
        version: &'static str,
    ) -> matrix_sdk::Client {
        server
            .mock_versions()
            .with_versions(vec![version])
            .ok()
            .mount()
            .await;
        server.client_builder().no_server_versions().build().await
    }

    #[tokio::test]
    async fn private_receipts_need_a_homeserver_that_knows_them() {
        use matrix_sdk::test_utils::mocks::MatrixMockServer;

        let old = MatrixMockServer::new().await;
        let client = client_of_version(&old, "v1.3").await;
        let refused = private_allowed(Some(&client), true).await.unwrap_err();
        assert!(refused.contains("doesn't support"), "{refused}");

        let new = MatrixMockServer::new().await;
        let client = client_of_version(&new, "v1.4").await;
        assert!(private_allowed(Some(&client), true).await.is_ok());

        assert_eq!(
            private_allowed(None, true).await.unwrap_err(),
            "Not signed in"
        );
    }

    /// Versions that can't be had: nothing is known, so nothing is turned on.
    #[tokio::test]
    async fn a_homeserver_that_cannot_be_asked_refuses() {
        use matrix_sdk::test_utils::mocks::MatrixMockServer;
        use wiremock::{
            Mock, ResponseTemplate,
            matchers::{method, path},
        };

        let server = MatrixMockServer::new().await;
        Mock::given(method("GET"))
            .and(path("/_matrix/client/versions"))
            .respond_with(ResponseTemplate::new(500))
            .mount(server.server())
            .await;
        let client = server.client_builder().no_server_versions().build().await;
        let refused = private_allowed(Some(&client), true).await.unwrap_err();
        assert!(
            refused.starts_with("Could not ask the homeserver"),
            "{refused}"
        );
    }

    /// Back to public asks the server nothing, so it works without one.
    #[tokio::test]
    async fn going_back_to_public_asks_nothing() {
        use matrix_sdk::test_utils::mocks::MatrixMockServer;

        let server = MatrixMockServer::new().await;
        let client = client_of_version(&server, "v1.3").await;
        let before = server.server().received_requests().await.unwrap().len();
        assert!(private_allowed(Some(&client), false).await.is_ok());
        assert!(private_allowed(None, false).await.is_ok());
        assert_eq!(
            server.server().received_requests().await.unwrap().len(),
            before
        );
    }
}
