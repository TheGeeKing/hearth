//! Phones have no tray and no window to hide: these stand in for `tray` so the
//! rest of the app doesn't need to know.

use tauri::{AppHandle, Window, WindowEvent};

pub fn init(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

pub fn on_window_event(_window: &Window, _event: &WindowEvent) {}

/// The unread counts are only shown by the desktop tray and taskbar badge.
#[tauri::command]
pub fn set_tray_unread(_count: u64, _pings: u64) {}
