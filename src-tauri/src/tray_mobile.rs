//! Phones have no tray and no window to hide: these stand in for `tray` so the
//! rest of the app doesn't need to know.

use tauri::{AppHandle, Window, WindowEvent};

pub fn init(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

pub fn on_window_event(_window: &Window, _event: &WindowEvent) {}

/// The unread counts are only shown by the desktop tray and taskbar badge.
#[tauri::command]
pub fn set_tray_unread(count: u64, pings: u64) {
    let _ = (count, pings);
}

/// The one window is always the one in front.
pub fn show_main_window(_app: &AppHandle) {}
