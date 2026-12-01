//! Ask WebView2 to use less memory while the window is minimized.
//!
//! With the "low" memory target, WebView2 trims its caches and pages out what
//! it can; it returns to normal when the window is restored. Other platforms
//! have no equivalent, so this does nothing there.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{Runtime, Window, WindowEvent};

/// Whether the low memory target is currently set (the app has one window).
static LOW: AtomicBool = AtomicBool::new(false);

/// `Builder::on_window_event` handler. Minimizing and restoring both resize
/// the window, so `Resized` is when to check; ordinary resizes change nothing.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::Resized(_) = event {
        let minimized = window.is_minimized().unwrap_or(false);
        if LOW.swap(minimized, Ordering::Relaxed) != minimized {
            set_low_memory(window, minimized);
        }
    }
}

#[cfg(windows)]
fn set_low_memory<R: Runtime>(window: &Window<R>, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        ICoreWebView2_19,
    };
    use windows_core::Interface;

    let level = if low {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    for webview in window.webviews() {
        let result = webview.with_webview(move |platform| {
            // SAFETY: plain COM calls on the live controller, on the thread
            // Tauri runs `with_webview` callbacks on (the main thread).
            // ICoreWebView2_19 needs WebView2 runtime 114+: older ones skip.
            unsafe {
                let Ok(core) = platform.controller().CoreWebView2() else {
                    return;
                };
                if let Ok(core) = core.cast::<ICoreWebView2_19>() {
                    let _ = core.SetMemoryUsageTargetLevel(level);
                }
            }
        });
        if let Err(e) = result {
            tracing::debug!("could not set the webview memory target: {e}");
        }
    }
}

#[cfg(not(windows))]
fn set_low_memory<R: Runtime>(_window: &Window<R>, _low: bool) {}
