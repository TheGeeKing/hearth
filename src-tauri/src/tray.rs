//! System tray icon, and keeping the app running in it when the window closes.
//!
//! Left-clicking the icon shows the window (not on Linux, where Tauri sends no
//! tray click events); the menu has "Open" and "Quit" everywhere.
//! With the `close_to_tray` setting on, closing the window only hides it, so
//! notifications keep arriving. "Quit" in the tray menu is the way out.

use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{
    AppHandle, Manager, UserAttentionType, Window, WindowEvent,
    image::Image,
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

/// Rooms needing attention, and the unread pings (mentions and unread DMs).
///
/// The tray icon gets a dot while anything is unread and its tooltip says how
/// much. Pings put a number badge on the taskbar/dock icon (an overlay on
/// Windows) and flash the taskbar when a new one arrives in the background.
#[tauri::command]
pub fn set_tray_unread(app: AppHandle, count: u64, pings: u64) {
    let tooltip = match (count, pings) {
        (0, _) => "Hearth".to_owned(),
        (n, 0) => format!("Hearth: {n} unread"),
        (n, p) => format!("Hearth: {n} unread, {p} for you"),
    };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip));
        if let Some(base) = app.default_window_icon() {
            let icon = if count > 0 {
                with_dot(base)
            } else {
                base.clone().to_owned()
            };
            let _ = tray.set_icon(Some(icon));
        }
    }

    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    #[cfg(windows)]
    {
        let overlay = (pings > 0).then(|| badge(pings));
        let _ = window.set_overlay_icon(overlay);
    }
    #[cfg(not(windows))]
    {
        let _ = window.set_badge_count((pings > 0).then_some(pings.min(i64::MAX as u64) as i64));
    }
    if pings > LAST_PINGS.swap(pings, Ordering::Relaxed) && !window.is_focused().unwrap_or(true) {
        let _ = window.request_user_attention(Some(UserAttentionType::Critical));
    }
}

static LAST_PINGS: AtomicU64 = AtomicU64::new(0);

const RED: [u8; 4] = [0xe5, 0x39, 0x35, 0xff];

/// The app icon with a red dot in its top-right corner.
fn with_dot(base: &Image<'_>) -> Image<'static> {
    let (w, h) = (base.width(), base.height());
    let mut rgba = base.rgba().to_vec();
    let r = (w.min(h) as f32 * 0.22).max(3.0);
    let (cx, cy) = (w as f32 - r - 1.0, r + 1.0);
    let ring = r + (r * 0.25).max(1.0);
    for y in 0..h {
        for x in 0..w {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            let px = &mut rgba[((y * w + x) * 4) as usize..][..4];
            if d <= r {
                px.copy_from_slice(&RED);
            } else if d <= ring {
                px.copy_from_slice(&[0xff, 0xff, 0xff, 0xff]);
            }
        }
    }
    Image::new_owned(rgba, w, h)
}

/// 3x5 digit glyphs, one row per entry, the low three bits being the pixels.
#[cfg(windows)]
const DIGITS: [[u8; 5]; 10] = [
    [0b111, 0b101, 0b101, 0b101, 0b111],
    [0b010, 0b110, 0b010, 0b010, 0b111],
    [0b111, 0b001, 0b111, 0b100, 0b111],
    [0b111, 0b001, 0b111, 0b001, 0b111],
    [0b101, 0b101, 0b111, 0b001, 0b001],
    [0b111, 0b100, 0b111, 0b001, 0b111],
    [0b111, 0b100, 0b111, 0b101, 0b111],
    [0b111, 0b001, 0b001, 0b001, 0b001],
    [0b111, 0b101, 0b111, 0b101, 0b111],
    [0b111, 0b101, 0b111, 0b001, 0b111],
];

/// A red round badge with the number (capped at 99) in white, 32x32.
#[cfg(windows)]
fn badge(count: u64) -> Image<'static> {
    const SIZE: u32 = 32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    let c = SIZE as f32 / 2.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let d = ((x as f32 + 0.5 - c).powi(2) + (y as f32 + 0.5 - c).powi(2)).sqrt();
            if d <= c - 0.5 {
                rgba[((y * SIZE + x) * 4) as usize..][..4].copy_from_slice(&RED);
            }
        }
    }
    let text = count.min(99).to_string();
    let scale: u32 = if text.len() == 1 { 4 } else { 3 };
    let glyph_w = 3 * scale;
    let width = glyph_w * text.len() as u32 + scale * (text.len() as u32 - 1);
    let (x0, y0) = ((SIZE - width) / 2, (SIZE - 5 * scale) / 2);
    for (i, ch) in text.bytes().enumerate() {
        let glyph = DIGITS[(ch - b'0') as usize];
        let gx = x0 + i as u32 * (glyph_w + scale);
        for (row, bits) in glyph.iter().enumerate() {
            for col in 0..3u32 {
                if bits >> (2 - col) & 1 == 0 {
                    continue;
                }
                for dy in 0..scale {
                    for dx in 0..scale {
                        let (px, py) = (gx + col * scale + dx, y0 + row as u32 * scale + dy);
                        rgba[((py * SIZE + px) * 4) as usize..][..4]
                            .copy_from_slice(&[0xff, 0xff, 0xff, 0xff]);
                    }
                }
            }
        }
    }
    Image::new_owned(rgba, SIZE, SIZE)
}
