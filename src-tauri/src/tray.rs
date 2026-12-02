//! System tray icon, and keeping the app running in it when the window closes.
//!
//! Left-clicking the icon shows the window; the menu has "Open" and "Quit".
//! With the `close_to_tray` setting on, closing the window only hides it, so
//! notifications keep arriving. "Quit" in the tray menu is the way out.

use tauri::{
    AppHandle, Manager, Window, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::settings;

const TRAY_ID: &str = "main";
const WINDOW_LABEL: &str = "main";

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Hearth", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Hearth")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Bring the window back from the tray (or from minimized) and focus it.
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// `Builder::on_window_event` handler: hide instead of closing when asked to.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event
        && settings::load(window.app_handle()).close_to_tray
    {
        api.prevent_close();
        let _ = window.hide();
    }
}

/// Show the unread count in the tray icon's tooltip.
#[tauri::command]
pub fn set_tray_unread(app: AppHandle, count: u64) {
    let tooltip = match count {
        0 => "Hearth".to_owned(),
        1 => "Hearth: 1 unread".to_owned(),
        n => format!("Hearth: {n} unread"),
    };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip));
    }
}
