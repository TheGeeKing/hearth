// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// WebKitGTK's DMA-BUF renderer gives a blank or flickering window on some
/// NVIDIA setups. Turn it off when the proprietary driver is loaded, unless the
/// user already chose.
#[cfg(target_os = "linux")]
fn work_around_nvidia_dmabuf() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::path::Path::new("/proc/driver/nvidia").exists()
    {
        // SAFETY: this runs first in main(), before Tauri, GTK or any thread of
        // ours starts, so nothing else can read or write the environment.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    work_around_nvidia_dmabuf();
    hearth_lib::run()
}
