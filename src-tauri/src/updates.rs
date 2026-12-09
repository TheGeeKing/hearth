//! Whether this install can replace itself with an update.

/// Tauri's updater can only replace an AppImage on Linux. A `.deb` or `.rpm`
/// is owned by the package manager, so those installs are told to use it.
/// AppImages set `APPIMAGE`; other desktops always self-update. Phones update
/// through their store.
#[tauri::command]
pub fn can_self_update() -> bool {
    cfg!(desktop) && (!cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some())
}
