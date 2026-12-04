//! WebKitGTK setup for calls.
//!
//! Element Call needs WebRTC and `getUserMedia`. WebKitGTK ships with WebRTC
//! and media streams off, and denies every camera/mic/screen request unless
//! the app answers the `permission-request` signal. Whether WebRTC exists at
//! all still depends on how the distro built WebKitGTK; the frontend checks
//! for that and tells the user (see `CallFrame.tsx`).
//!
//! `ecall` needs no secure-context registration here: wry already registers
//! every custom scheme as secure.

use tauri::{AppHandle, Manager};
use webkit2gtk::{
    PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt,
    WebViewExt, glib::object::Cast,
};

use crate::calls;

/// Turns on what calls need and installs the permission handler.
pub fn init(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let result = window.with_webview(|platform| {
        let webview = platform.inner();
        if let Some(settings) = webview.settings() {
            settings.set_enable_webrtc(true);
            settings.set_enable_media_stream(true);
            settings.set_enable_mediasource(true);
            tracing::info!("webkitgtk: WebRTC and media streams enabled");
        }
        webview.connect_permission_request(|_, request| {
            // Not a camera/mic/screen request: return false so wry's and
            // WebKit's default handling applies (denied).
            let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else {
                return false;
            };
            let audio = media.is_for_audio_device();
            let video = media.is_for_video_device();
            // This WebKitGTK API cannot tell which frame is asking (it has no
            // display-capture query before 2.42 either: neither audio nor
            // video means screen share). So the rule is: only while a call is
            // running. The only page that can ask for media is the call frame,
            // since the app's own CSP allows no other frames or scripts.
            if calls::is_active() {
                tracing::info!("webkitgtk: media allowed (audio {audio}, video {video})");
                request.allow();
            } else {
                tracing::warn!("webkitgtk: media refused, no call is running");
                request.deny();
            }
            true
        });
    });
    if let Err(e) = result {
        tracing::warn!("could not set up the webview for calls: {e}");
    }
}
