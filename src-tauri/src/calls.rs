//! Voice and video calls (MatrixRTC) through Element Call.
//!
//! Element Call is a web app we ship unmodified and serve from its own origin.
//! It is shown in a frame and talks to Matrix only through the SDK's widget
//! driver: the frame posts widget messages to the main window, which hands them
//! to [`call_from_widget`]; the driver's replies come back as `call-to-widget`
//! events. The frame itself has no access to any Tauri command, and the driver
//! only grants the permissions in [`allowed`].
//!
//! Keeping the frame away from Tauri commands depends on how it is served. On
//! Windows, WebView2 runs Tauri's IPC scripts in every frame, and Tauri trusts
//! any custom protocol the app registers. So the files come from a WebView2
//! virtual host there ([`init`]): to Tauri that is a remote site, and no
//! capability lets a remote site call anything. On Linux the scripts stay in
//! the main frame, and the files are served on the `ecall` scheme ([`serve`]).
//!
//! Android's webview also runs the scripts in every frame. The files are served
//! on the `ecall` scheme there too, but from `ecall.hearth.localhost`: wry
//! hands any `ecall.*` address to [`serve`], while Tauri only trusts exactly
//! `ecall.localhost`, so this one is a remote site to it. [`serve`] refuses the
//! trusted address. This needs a webview that reports which frame sent a
//! message; calls are refused on one that can't.

#[cfg(not(target_os = "android"))]
use std::path::PathBuf;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use matrix_sdk::{
    Client, Room,
    ruma::RoomId,
    widget::{
        Capabilities, CapabilitiesProvider, ClientProperties, EncryptionSystem, Filter, Intent,
        MessageLikeEventFilter, StateEventFilter, VirtualElementCallWidgetConfig,
        VirtualElementCallWidgetProperties, WidgetDriver, WidgetDriverHandle, WidgetSettings,
    },
};
use serde::Serialize;
#[cfg(not(windows))]
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Virtual host the Element Call files are served on (Windows). `.example` is
/// reserved, so no real site can have this name.
#[cfg(windows)]
const HOST: &str = "call.hearth.example";

/// Origin of the call frame.
#[cfg(windows)]
const ORIGIN: &str = "https://call.hearth.example";
#[cfg(target_os = "android")]
const ORIGIN: &str = "http://ecall.hearth.localhost";
#[cfg(not(any(windows, target_os = "android")))]
const ORIGIN: &str = "ecall://localhost";

/// Whether a request is for [`ORIGIN`] on Android, where it reaches [`serve`]
/// as `ecall://hearth.localhost`. The files must not load anywhere else: on
/// `ecall.localhost` the frame could call Tauri commands.
#[cfg(any(target_os = "android", test))]
fn is_call_host(uri: &tauri::http::Uri) -> bool {
    uri.host() == Some("hearth.localhost")
}

/// Whether the Element Call build is there to serve.
fn installed(app: &AppHandle) -> bool {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        crate::android_bridge::read_asset("element-call/index.html")
            .ok()
            .flatten()
            .is_some()
    }
    #[cfg(not(target_os = "android"))]
    {
        call_dir(app).is_some()
    }
}

/// Folder holding the Element Call build (see `scripts/fetch-element-call.mjs`).
#[cfg(not(target_os = "android"))]
fn call_dir(app: &AppHandle) -> Option<PathBuf> {
    let installed = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("element-call"));
    // Fallback for `cargo run` and other unbundled runs from a source checkout.
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("element-call");
    [installed, Some(dev)]
        .into_iter()
        .flatten()
        .find(|d| d.join("index.html").is_file())
}

/// Maps [`HOST`] to the Element Call build in the main webview.
#[cfg(windows)]
pub fn init(app: &AppHandle) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS, ICoreWebView2_3,
    };
    use windows_core::{HSTRING, Interface};

    let (Some(dir), Some(window)) = (call_dir(app), app.get_webview_window("main")) else {
        return;
    };
    // WebView2 doesn't take the `\\?\` form of a path.
    let dir = dir.to_string_lossy();
    let folder = HSTRING::from(dir.strip_prefix(r"\\?\").unwrap_or(&dir));
    let result = window.with_webview(move |platform| {
        // SAFETY: plain COM calls on the live controller, on the thread Tauri
        // runs `with_webview` callbacks on (the main thread).
        let mapped = unsafe {
            platform
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_3>())
                .and_then(|core| {
                    core.SetVirtualHostNameToFolderMapping(
                        &HSTRING::from(HOST),
                        &folder,
                        COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS,
                    )
                })
        };
        if let Err(e) = mapped {
            tracing::warn!("could not serve Element Call: {e}");
        }
    });
    if let Err(e) = result {
        tracing::warn!("could not set up the webview for calls: {e}");
    }
}

#[cfg(not(windows))]
fn plain(status: StatusCode, text: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain")
        .body(text.as_bytes().to_vec())
        .expect("static response")
}

/// Handler for the `ecall://` scheme: files of the Element Call build, nothing else.
#[cfg(target_os = "android")]
pub fn serve(_app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if !is_call_host(request.uri()) {
        return plain(StatusCode::FORBIDDEN, "forbidden");
    }
    let path = request.uri().path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    // Stay inside the build: no `..`, no absolute paths.
    if path.split('/').any(|part| part == ".." || part.is_empty()) {
        return plain(StatusCode::FORBIDDEN, "forbidden");
    }
    let Ok(Some(bytes)) = crate::android_bridge::read_asset(&format!("element-call/{path}")) else {
        return plain(StatusCode::NOT_FOUND, "not found");
    };
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    Response::builder()
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CACHE_CONTROL, "no-store")
        .body(bytes)
        .expect("static response")
}

#[cfg(not(any(windows, target_os = "android")))]
pub fn serve(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(root) = call_dir(app) else {
        return plain(StatusCode::NOT_FOUND, "Element Call is not installed");
    };
    let path = request.uri().path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let file = root.join(path);
    // Stay inside the build: no `..`, no absolute paths.
    let inside = match (file.canonicalize(), root.canonicalize()) {
        (Ok(f), Ok(r)) => f.starts_with(r),
        _ => false,
    };
    let Ok(bytes) = std::fs::read(&file) else {
        return plain(StatusCode::NOT_FOUND, "not found");
    };
    if !inside {
        return plain(StatusCode::FORBIDDEN, "forbidden");
    }
    let mime = mime_guess::from_path(&file).first_or_octet_stream();
    Response::builder()
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CACHE_CONTROL, "no-store")
        .body(bytes)
        .expect("static response")
}

/// Whether a widget may use an event type. The call needs the MatrixRTC
/// membership and notification events, the keys it exchanges with other
/// devices, and a few things about the room; nothing else.
fn type_allowed(kind: &str, event_type: &str) -> bool {
    const RTC: &[&str] = &[
        "org.matrix.msc3401.call",
        "org.matrix.msc4143",
        "org.matrix.msc4075",
        "org.matrix.msc4310",
        "m.call",
        "m.rtc",
        "io.element.call",
    ];
    const STATE: &[&str] = &[
        "m.room.member",
        "m.room.create",
        "m.room.encryption",
        "m.room.power_levels",
        "m.room.name",
        "m.room.join_rules",
    ];
    if RTC.iter().any(|p| event_type.starts_with(p)) {
        return true;
    }
    kind == "state" && STATE.contains(&event_type)
}

/// Whether a widget filter is within what a call may do.
pub(crate) fn allowed(filter: &Filter) -> bool {
    match filter {
        Filter::MessageLike(MessageLikeEventFilter::WithType(t)) => {
            type_allowed("message", &t.to_string())
        }
        Filter::MessageLike(MessageLikeEventFilter::RoomMessageWithMsgtype(_)) => false,
        Filter::State(StateEventFilter::WithType(t))
        | Filter::State(StateEventFilter::WithTypeAndStateKey(t, _)) => {
            type_allowed("state", &t.to_string())
        }
        Filter::ToDevice(f) => type_allowed("to_device", &f.event_type.to_string()),
        #[allow(unreachable_patterns)]
        _ => false,
    }
}

/// Grants a call the permissions in [`allowed`] and logs what it was refused.
struct CallPermissions;

impl CapabilitiesProvider for CallPermissions {
    async fn acquire_capabilities(&self, requested: Capabilities) -> Capabilities {
        let keep = |filters: &[Filter], what: &str| -> Vec<Filter> {
            filters
                .iter()
                .filter(|f| {
                    let ok = allowed(f);
                    if !ok {
                        tracing::warn!("call: refused {what} permission {f:?}");
                    }
                    ok
                })
                .cloned()
                .collect()
        };
        tracing::info!("call: asked for {requested:?}");
        Capabilities {
            read: keep(&requested.read, "read"),
            send: keep(&requested.send, "send"),
            download_file: false,
            ..requested
        }
    }
}

/// Whether a call is running. Readable from any thread, unlike [`CallState`]:
/// the Linux webview asks it when the call frame wants the camera or mic.
static ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "linux")]
pub fn is_active() -> bool {
    ACTIVE.load(Ordering::Relaxed)
}

/// The call running now. One at a time.
#[derive(Default)]
pub struct CallState {
    running: Mutex<Option<Running>>,
}

struct Running {
    room_id: String,
    handle: Arc<WidgetDriverHandle>,
    tasks: Vec<tauri::async_runtime::JoinHandle<()>>,
}

impl Running {
    fn stop(self) {
        for task in self.tasks {
            task.abort();
        }
    }
}

#[derive(Serialize)]
pub struct CallStart {
    /// Page to show in the call frame.
    url: String,
    /// Origin of that page: where widget messages are sent to and accepted from.
    origin: String,
}

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

fn get_room(client: &Client, room_id: &str) -> CmdResult<Room> {
    let room_id = RoomId::parse(room_id).map_err(err)?;
    client
        .get_room(&room_id)
        .ok_or_else(|| "Unknown room".to_owned())
}

/// Starts (or joins) the call of a room and returns the page to show.
/// `intent` is `start` or `join`; `dark` follows the app theme.
#[tauri::command]
pub async fn start_call(
    app: AppHandle,
    auth: State<'_, AppState>,
    calls: State<'_, CallState>,
    room_id: String,
    intent: String,
    dark: bool,
) -> CmdResult<CallStart> {
    if !installed(&app) {
        return Err("Element Call is not installed. Run `pnpm fetch:call`.".to_owned());
    }
    #[cfg(target_os = "android")]
    if !crate::android_bridge::can_identify_frames().map_err(err)? {
        return Err("Update Android System WebView to make calls.".to_owned());
    }
    let client = current_client(&auth).await?;
    let room = get_room(&client, &room_id)?;
    let is_dm = room.is_direct().await.unwrap_or(false);

    let intent = match (intent.as_str(), is_dm) {
        ("join", true) => Intent::JoinExistingDm,
        ("join", false) => Intent::JoinExisting,
        (_, true) => Intent::StartCallDm,
        (_, false) => Intent::StartCall,
    };
    let encryption = if room.encryption_state().is_encrypted() {
        EncryptionSystem::PerParticipantKeys
    } else {
        EncryptionSystem::Unencrypted
    };
    let parent = app
        .get_webview_window("main")
        .and_then(|w| w.url().ok())
        .map(|u| u.origin().ascii_serialization())
        .ok_or("No main window")?;

    let props = VirtualElementCallWidgetProperties {
        element_call_url: format!("{ORIGIN}/index.html"),
        widget_id: format!("hearth-call-{}", uuid_like()),
        parent_url: Some(parent),
        encryption,
        // No analytics, error reporting or rageshakes: nothing leaves the app
        // except to the homeserver and its call server.
        ..Default::default()
    };
    // Hearth draws the room header itself, so Element Call's is hidden.
    #[allow(deprecated)]
    let config = VirtualElementCallWidgetConfig {
        intent: Some(intent),
        hide_header: Some(true),
        ..Default::default()
    };
    let settings = WidgetSettings::new_virtual_element_call_widget(props, config).map_err(err)?;
    let url = settings
        .generate_webview_url(
            &room,
            ClientProperties::new(
                "io.github.thegeeking.hearth",
                None,
                Some(if dark { "dark" } else { "light" }.to_owned()),
            ),
        )
        .await
        .map_err(err)?;

    let mut running = calls.running.lock().await;
    if let Some(old) = running.take() {
        old.stop();
    }
    let (driver, handle) = WidgetDriver::new(settings);
    let handle = Arc::new(handle);
    let driver_task = tauri::async_runtime::spawn(async move {
        let result = driver.run(room, CallPermissions).await;
        tracing::info!("call: widget driver ended: {result:?}");
    });
    let forward_task = tauri::async_runtime::spawn({
        let handle = handle.clone();
        let app = app.clone();
        async move {
            while let Some(message) = handle.recv().await {
                let _ = app.emit_to("main", "call-to-widget", message);
            }
        }
    });
    *running = Some(Running {
        room_id,
        handle,
        tasks: vec![driver_task, forward_task],
    });
    ACTIVE.store(true, Ordering::Relaxed);
    Ok(CallStart {
        url: url.to_string(),
        origin: ORIGIN.to_owned(),
    })
}

fn uuid_like() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let n = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    format!("{n:x}")
}

/// A widget message from the call frame, for the driver.
#[tauri::command]
pub async fn call_from_widget(calls: State<'_, CallState>, message: String) -> CmdResult<()> {
    let running = calls.running.lock().await;
    let Some(running) = running.as_ref() else {
        return Err("No call is running".to_owned());
    };
    if running.handle.send(message) {
        Ok(())
    } else {
        Err("The call has ended".to_owned())
    }
}

/// Which room has the call running here, if any.
#[tauri::command]
pub async fn current_call(calls: State<'_, CallState>) -> CmdResult<Option<String>> {
    Ok(calls
        .running
        .lock()
        .await
        .as_ref()
        .map(|r| r.room_id.clone()))
}

/// Ends the call on this device.
#[tauri::command]
pub async fn stop_call(calls: State<'_, CallState>) -> CmdResult<()> {
    if let Some(running) = calls.running.lock().await.take() {
        running.stop();
    }
    ACTIVE.store(false, Ordering::Relaxed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_origin_is_allowed_by_the_csp() {
        let config = if cfg!(target_os = "android") {
            include_str!("../tauri.android.conf.json")
        } else {
            include_str!("../tauri.conf.json")
        };
        assert_eq!(config.matches(ORIGIN).count(), 2, "csp and devCsp");
        #[cfg(windows)]
        assert_eq!(ORIGIN, format!("https://{HOST}"));
    }

    #[test]
    fn android_serves_the_call_only_where_tauri_does_not_trust_it() {
        let uri = |s: &str| s.parse::<tauri::http::Uri>().unwrap();
        assert!(is_call_host(&uri("ecall://hearth.localhost/index.html")));
        assert!(!is_call_host(&uri("ecall://localhost/index.html")));
        assert!(!is_call_host(&uri("ecall://a.hearth.localhost/index.html")));
    }

    #[test]
    fn call_events_are_allowed() {
        assert!(type_allowed("state", "org.matrix.msc3401.call.member"));
        assert!(type_allowed("message", "m.rtc.notification"));
        assert!(type_allowed("to_device", "io.element.call.encryption_keys"));
        assert!(type_allowed("state", "m.room.member"));
    }

    #[test]
    fn everything_else_is_refused() {
        assert!(!type_allowed("message", "m.room.message"));
        assert!(!type_allowed("message", "m.room.member"));
        assert!(!type_allowed("to_device", "m.room_key"));
        assert!(!type_allowed("state", "m.room.topic"));
    }
}
