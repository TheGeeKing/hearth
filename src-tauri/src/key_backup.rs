//! Key backup and recovery management: what is backed up, a new recovery key,
//! and turning recovery off. First-time setup and unlocking live in `crypto`.

use matrix_sdk::{
    Client,
    encryption::{backups::BackupState, recovery::RecoveryState},
};
use serde::Serialize;
use tauri::State;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
pub struct KeyBackupStatus {
    /// enabled | disabled | incomplete | unknown
    recovery: &'static str,
    /// This device is uploading its room keys to the backup.
    backup_active: bool,
    /// A backup exists on the homeserver (it may not be usable here).
    backup_on_server: bool,
    /// Keys are being uploaded or downloaded right now.
    busy: bool,
}

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

async fn status(client: &Client) -> KeyBackupStatus {
    let encryption = client.encryption();
    let backups = encryption.backups();
    let backup_on_server = backups.fetch_exists_on_server().await.unwrap_or(false);
    KeyBackupStatus {
        recovery: match encryption.recovery().state() {
            RecoveryState::Enabled => "enabled",
            RecoveryState::Disabled => "disabled",
            RecoveryState::Incomplete => "incomplete",
            _ => "unknown",
        },
        backup_active: backups.are_enabled().await,
        backup_on_server,
        busy: matches!(
            backups.state(),
            BackupState::Creating | BackupState::Enabling | BackupState::Downloading
        ),
    }
}

/// Changing recovery needs this device's cross-signing keys.
async fn verified_client(auth: &AppState) -> CmdResult<Client> {
    let client = current_client(auth).await?;
    match client.encryption().get_own_device().await {
        Ok(Some(device)) if device.is_verified() => Ok(client),
        _ => Err("Verify this session first".into()),
    }
}

#[tauri::command]
pub async fn key_backup_status(auth: State<'_, AppState>) -> CmdResult<KeyBackupStatus> {
    Ok(status(&current_client(&auth).await?).await)
}

/// Start backing up room keys when recovery is on but the backup is missing.
#[tauri::command]
pub async fn enable_key_backup(auth: State<'_, AppState>) -> CmdResult<KeyBackupStatus> {
    let client = verified_client(&auth).await?;
    client
        .encryption()
        .recovery()
        .enable_backup()
        .await
        .map_err(err)?;
    Ok(status(&client).await)
}

/// Replace the recovery key. The old one stops working; returns the new one.
#[tauri::command]
pub async fn reset_recovery_key(auth: State<'_, AppState>) -> CmdResult<String> {
    let client = verified_client(&auth).await?;
    client
        .encryption()
        .recovery()
        .reset_key()
        .await
        .map_err(err)
}

/// Delete the backup and secret storage from the server. Messages that are
/// only in the backup can no longer be recovered on a new session.
#[tauri::command]
pub async fn turn_off_recovery(auth: State<'_, AppState>) -> CmdResult<KeyBackupStatus> {
    let client = verified_client(&auth).await?;
    client
        .encryption()
        .recovery()
        .disable()
        .await
        .map_err(err)?;
    Ok(status(&client).await)
}
