//! Media: the `media://` protocol that serves (and decrypts) images and files
//! to the webview, saving files to disk, and sending attachments.
//!
//! The frontend builds URLs as `convertFileSrc(<MediaSource JSON>, "media")`,
//! plus an optional query: `thumb=1` asks for a server-side thumbnail and
//! `mime=<type>` sets the response content type.

use std::{
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{Arc, Mutex},
    time::Duration,
};

use matrix_sdk::{
    Client, SharedObservable, TransmissionProgress,
    attachment::{AttachmentInfo, BaseFileInfo, BaseImageInfo},
    config::RequestConfig,
    media::{
        DefaultMediaFetcher, MediaFetcher, MediaFormat, MediaRequestParameters,
        MediaThumbnailSettings,
    },
    ruma::{
        EventId, MxcUri, UInt,
        events::room::{MediaSource, message::TextMessageEventContent},
    },
};
use matrix_sdk_ui::timeline::{AttachmentConfig, AttachmentSource, Timeline};
use mime::Mime;
use percent_encoding::percent_decode_str;
use tauri::{
    AppHandle, DragDropEvent, Manager, State, WindowEvent,
    http::{Request, Response, StatusCode, header, response},
};
#[cfg(not(target_os = "android"))]
use tauri_plugin_opener::OpenerExt;

use crate::{
    auth::AppState,
    raw_body::file_bytes,
    rooms::{ChatState, timeline_for, timeline_in},
};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Size requested for server-side image thumbnails when the frontend doesn't
/// give one (`thumb=1`): timeline images.
const THUMBNAIL_SIZE: (u32, u32) = (800, 600);
/// Smallest and largest box a `thumb=<px>` request may ask for.
const THUMBNAIL_PX_RANGE: (u32, u32) = (16, 4096);
/// Images with more pixels than this are not decoded here (memory): they are
/// served as they are.
const MAX_DECODE_PIXELS: u64 = 80_000_000;
/// Largest slice answered to an open-ended `Range` request, so the webview
/// never has to hold a whole video at once.
const MAX_RANGE_CHUNK: usize = 4 * 1024 * 1024;

/// `thumb` query value: `1` for the default size, or the edge in pixels of the
/// square box the image must fit in (avatars, icons, stickers). Small boxes
/// keep decoded bitmaps small in the webview.
fn thumbnail_size(value: &str) -> Option<(u32, u32)> {
    match value.parse::<u32>().ok()? {
        0 => None,
        1 => Some(THUMBNAIL_SIZE),
        px => {
            let px = px.clamp(THUMBNAIL_PX_RANGE.0, THUMBNAIL_PX_RANGE.1);
            Some((px, px))
        }
    }
}

async fn current_client(app: &AppHandle) -> Option<Client> {
    app.state::<AppState>().client.lock().await.clone()
}

/// Tries for one picture or file: the SDK's own default retries a 5xx for up to
/// 15 minutes, which only keeps a dead remote server busy.
const MEDIA_TRIES: usize = 3;

/// The SDK's downloader, with [`MEDIA_TRIES`] tries instead of 15 minutes of them.
#[derive(Debug)]
pub(crate) struct FewRetries;

impl MediaFetcher for FewRetries {
    fn fetch_media_content<'a>(
        &'a self,
        client: &'a Client,
        request: &'a MediaRequestParameters,
        progress: Option<SharedObservable<TransmissionProgress>>,
    ) -> Pin<Box<dyn Future<Output = matrix_sdk::Result<Vec<u8>>> + Send + 'a>> {
        // No timeout, as the SDK does: a file takes as long as the network needs.
        let config = client
            .request_config()
            .timeout(Some(Duration::MAX))
            .retry_limit(MEDIA_TRIES);
        DefaultMediaFetcher.fetch_media_content_with_config(client, request, config, progress)
    }

    fn fetch_media_content_with_config<'a>(
        &'a self,
        client: &'a Client,
        request: &'a MediaRequestParameters,
        config: RequestConfig,
        progress: Option<SharedObservable<TransmissionProgress>>,
    ) -> Pin<Box<dyn Future<Output = matrix_sdk::Result<Vec<u8>>> + Send + 'a>> {
        DefaultMediaFetcher.fetch_media_content_with_config(client, request, config, progress)
    }
}

/// JSON `MediaSource` for a picture named by its `mxc://` address, or `None`
/// when the address is not one: events from other clients may hold any text.
pub(crate) fn plain_source(url: &MxcUri) -> Option<String> {
    url.is_valid()
        .then(|| serde_json::to_string(&MediaSource::Plain(url.to_owned())).ok())
        .flatten()
}

/// A source the media server can be asked for.
fn askable(source: &MediaSource) -> bool {
    match source {
        MediaSource::Plain(url) => url.is_valid(),
        MediaSource::Encrypted(file) => file.url.is_valid(),
    }
}

/// The server answered that it can't make this thumbnail (a 4xx): the file may
/// still come. Not when it is down or unreachable: the file would fail the same
/// way.
fn thumbnail_refused(e: &matrix_sdk::Error) -> bool {
    e.as_client_api_error()
        .is_some_and(|api| api.status_code.is_client_error())
}

async fn fetch(
    client: &Client,
    source: MediaSource,
    thumbnail: Option<(u32, u32)>,
) -> matrix_sdk::Result<Vec<u8>> {
    // Encrypted media can't be thumbnailed by the server.
    let format = match (&source, thumbnail) {
        (MediaSource::Plain(_), Some((width, height))) => MediaFormat::Thumbnail(
            MediaThumbnailSettings::new(UInt::from(width), UInt::from(height)),
        ),
        _ => MediaFormat::File,
    };
    let request = MediaRequestParameters {
        source: source.clone(),
        format,
    };
    match client.media().get_media_content(&request, true).await {
        Ok(bytes) => Ok(bytes),
        // Some servers can't thumbnail some formats: fall back to the file.
        Err(e) if matches!(request.format, MediaFormat::Thumbnail(_)) && thumbnail_refused(&e) => {
            let request = MediaRequestParameters {
                source,
                format: MediaFormat::File,
            };
            client.media().get_media_content(&request, true).await
        }
        Err(e) => Err(e),
    }
}

fn text_response(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain")
        .body(message.as_bytes().to_vec())
        .unwrap_or_default()
}

/// The content type to serve for a requested `mime`. It comes from the
/// sender's event, so only plain image, video and audio types are honored:
/// anything else (`text/html`, junk) is served as opaque bytes.
fn served_mime(requested: Option<&str>) -> String {
    requested
        .and_then(|m| m.parse::<Mime>().ok())
        .filter(|m| {
            m.params().next().is_none()
                && [mime::IMAGE, mime::VIDEO, mime::AUDIO].contains(&m.type_())
        })
        .map_or_else(|| "application/octet-stream".to_owned(), |m| m.to_string())
}

/// The last media file served in ranges (a video being played), so seeking
/// doesn't fetch and decrypt it again for every slice.
static RANGE_CACHE: Mutex<Option<(String, Arc<Vec<u8>>)>> = Mutex::new(None);

/// An inclusive byte range from a `Range: bytes=...` header, for a body of
/// `len` bytes. `None` when it is malformed or unsatisfiable.
fn parse_range(header: &str, len: usize) -> Option<(usize, usize)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    // Only the first range: players never ask for several.
    let (start, end) = spec.split(',').next()?.split_once('-')?;
    if len == 0 {
        return None;
    }
    let (start, end) = if start.trim().is_empty() {
        // Suffix: the last N bytes.
        let n: usize = end.trim().parse().ok()?;
        (len.saturating_sub(n), len - 1)
    } else {
        let start: usize = start.trim().parse().ok()?;
        let end = match end.trim() {
            "" => start.saturating_add(MAX_RANGE_CHUNK - 1),
            e => e.parse().ok()?,
        };
        (start, end.min(len - 1))
    };
    (start <= end && start < len).then_some((start, end))
}

/// An image shrunk to fit a box, or reduced to its first frame.
struct Rendered {
    bytes: Vec<u8>,
    mime: &'static str,
}

/// Decode `bytes` and re-encode them no larger than `bound` (and as a single
/// frame when `still`). `None` leaves the original as it is: not an image we
/// can decode, already small enough, or too big to decode safely.
fn render_image(bytes: &[u8], bound: Option<(u32, u32)>, still: bool) -> Option<Rendered> {
    use image::{ImageEncoder, codecs::jpeg::JpegEncoder, codecs::png::PngEncoder};

    let dims = imagesize::blob_size(bytes).ok()?;
    let (w, h) = (dims.width as u64, dims.height as u64);
    if w * h > MAX_DECODE_PIXELS {
        return None;
    }
    let too_big = bound.is_some_and(|(bw, bh)| w > u64::from(bw) || h > u64::from(bh));
    if !too_big && !still {
        return None;
    }
    let mut img = image::load_from_memory(bytes).ok()?;
    if let (true, Some((bw, bh))) = (too_big, bound) {
        img = img.thumbnail(bw, bh);
    }
    let mut out = Vec::new();
    if img.color().has_alpha() {
        let rgba = img.to_rgba8();
        PngEncoder::new(&mut out)
            .write_image(
                rgba.as_raw(),
                rgba.width(),
                rgba.height(),
                image::ExtendedColorType::Rgba8,
            )
            .ok()?;
        Some(Rendered {
            bytes: out,
            mime: "image/png",
        })
    } else {
        let rgb = img.to_rgb8();
        JpegEncoder::new_with_quality(&mut out, 85)
            .write_image(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                image::ExtendedColorType::Rgb8,
            )
            .ok()?;
        Some(Rendered {
            bytes: out,
            mime: "image/jpeg",
        })
    }
}

/// Headers common to every served media body.
fn media_headers(builder: response::Builder, mime: &str) -> response::Builder {
    builder
        .header(header::CONTENT_TYPE, mime)
        // Whatever the content type says is what it is, and if it is ever
        // opened as a page it gets no scripts and no origin.
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox; default-src 'none'")
        .header(header::ACCEPT_RANGES, "bytes")
        // Matrix media never changes for a given source.
        .header(
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        )
}

/// Handler for the `media://` URI scheme.
pub async fn serve(app: AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = request.uri();
    let path = uri.path().trim_start_matches('/');
    let json = percent_decode_str(path).decode_utf8_lossy().into_owned();
    let Ok(source) = serde_json::from_str::<MediaSource>(&json) else {
        return text_response(StatusCode::BAD_REQUEST, "invalid media source");
    };
    if !askable(&source) {
        return text_response(StatusCode::NOT_FOUND, "not a Matrix media address");
    }

    let mut thumbnail = None;
    let mut mime = None;
    let mut still = false;
    for pair in uri.query().unwrap_or_default().split('&') {
        match pair.split_once('=') {
            Some(("thumb", value)) => thumbnail = thumbnail_size(value),
            Some(("still", "1")) => still = true,
            Some(("mime", value)) => {
                mime = Some(percent_decode_str(value).decode_utf8_lossy().into_owned())
            }
            _ => {}
        }
    }
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let served = served_mime(mime.as_deref());

    let Some(client) = current_client(&app).await else {
        return text_response(StatusCode::UNAUTHORIZED, "not signed in");
    };

    // A video or audio file: answer in slices, keeping the file in Rust
    // instead of handing the webview the whole of it at once.
    if (served.starts_with("video/") || served.starts_with("audio/")) && thumbnail.is_none() {
        let cached = RANGE_CACHE.lock().ok().and_then(|c| {
            c.as_ref()
                .filter(|(k, _)| *k == json)
                .map(|(_, b)| b.clone())
        });
        let bytes = match cached {
            Some(bytes) => bytes,
            None => match fetch(&client, source, None).await {
                Ok(bytes) => {
                    let bytes = Arc::new(bytes);
                    if let Ok(mut cache) = RANGE_CACHE.lock() {
                        *cache = Some((json, bytes.clone()));
                    }
                    bytes
                }
                Err(e) => {
                    tracing::warn!("media download failed: {e}");
                    return text_response(StatusCode::BAD_GATEWAY, "download failed");
                }
            },
        };
        let total = bytes.len();
        let builder = media_headers(Response::builder(), &served);
        return match range.as_deref().map(|r| parse_range(r, total)) {
            Some(Some((start, end))) => builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total}"),
                )
                .body(bytes[start..=end].to_vec())
                .unwrap_or_default(),
            Some(None) => Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                .body(Vec::new())
                .unwrap_or_default(),
            None => builder
                .status(StatusCode::OK)
                .body(bytes.as_ref().clone())
                .unwrap_or_default(),
        };
    }

    match fetch(&client, source, thumbnail).await {
        Ok(bytes) => {
            // Shrink big pictures here, whether or not the server could: the
            // webview keeps a decoded bitmap per image, and a 4K photo shown
            // in a small box would cost tens of MB.
            let (bytes, mime_out) =
                if served.starts_with("image/") && (thumbnail.is_some() || still) {
                    let bound = thumbnail.or(still.then_some(THUMBNAIL_SIZE));
                    let input = bytes.clone();
                    let rendered = tauri::async_runtime::spawn_blocking(move || {
                        render_image(&input, bound, still)
                    })
                    .await
                    .ok()
                    .flatten();
                    match rendered {
                        Some(r) => (r.bytes, r.mime.to_owned()),
                        None => (bytes, served),
                    }
                } else {
                    (bytes, served)
                };
            media_headers(Response::builder(), &mime_out)
                .body(bytes)
                .unwrap_or_default()
        }
        Err(e) => {
            tracing::warn!("media download failed: {e}");
            text_response(StatusCode::BAD_GATEWAY, "download failed")
        }
    }
}

/// Keep a safe file name: no path separators or characters Windows rejects.
fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if r#"<>:"/\|?*"#.contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    // Windows silently drops trailing dots and spaces, so none may be left.
    let cleaned = cleaned
        .trim_matches(|c: char| c == '.' || c.is_whitespace())
        .to_owned();
    if cleaned.is_empty() {
        return "download".to_owned();
    }
    let mut name = cleaned;
    // Device names (`CON`, `NUL.txt`, ...) can't be created as files.
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let is_device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|p| {
            stem.strip_prefix(p)
                .is_some_and(|n| n.len() == 1 && ("1"..="9").contains(&n))
        });
    if is_device {
        name.insert(0, '_');
    }
    // A file sent by someone else must not run when double-clicked.
    if has_runnable_extension(&name) {
        name.push_str(".download");
    }
    name
}

/// Extensions Windows will run or load when the file is opened.
const RUNNABLE_EXTENSIONS: &[&str] = &[
    "exe",
    "com",
    "scr",
    "pif",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "msi",
    "msp",
    "msix",
    "appx",
    "lnk",
    "url",
    "scf",
    "cpl",
    "jar",
    "reg",
    "dll",
    "inf",
    "chm",
    "application",
    "gadget",
    // Scripts an installed interpreter runs.
    "py",
    "pyw",
    "pyz",
    "pyzw",
    "rb",
    "pl",
    "ahk",
    "jnlp",
    // Other Windows files that can start programs or change settings.
    "msc",
    "ws",
    "wsc",
    "sct",
    "ps1xml",
    "psd1",
    "library-ms",
    "search-ms",
    "appref-ms",
    "settingcontent-ms",
    "website",
    "diagcab",
    "ppkg",
    "xll",
    "rdp",
    "theme",
    "themepack",
];

fn has_runnable_extension(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| RUNNABLE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// The name to open a picture under: the sender's, with the extension of what
/// the bytes actually are. The system picks the app from the extension, so the
/// sender must not choose it. `None` when this isn't a picture.
fn picture_filename(name: &str, bytes: &[u8]) -> Option<String> {
    use image::ImageFormat;

    let extension = match image::guess_format(bytes).ok()? {
        ImageFormat::Png => "png",
        ImageFormat::Jpeg => "jpg",
        ImageFormat::Gif => "gif",
        ImageFormat::WebP => "webp",
        ImageFormat::Bmp => "bmp",
        ImageFormat::Tiff => "tif",
        ImageFormat::Ico => "ico",
        ImageFormat::Avif => "avif",
        _ => return None,
    };
    let name = sanitize_filename(name);
    // Drop what defused a runnable name: the extension is replaced anyway.
    let name = name.strip_suffix(".download").unwrap_or(&name);
    let stem = Path::new(name).file_stem()?.to_str()?;
    Some(format!("{stem}.{extension}"))
}

/// Mark a downloaded file as coming from the internet (the "Mark of the Web"),
/// so SmartScreen and Office treat it as they would a browser download. A
/// no-op on file systems without alternate data streams.
#[cfg(windows)]
async fn mark_from_internet(path: &Path) {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let _ = tokio::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n").await;
}

#[cfg(not(windows))]
async fn mark_from_internet(_path: &Path) {}

/// `name.ext`, or `name (1).ext`, ... if that file already exists.
fn unique_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename);
    let ext = path.extension().and_then(|e| e.to_str());
    (1..)
        .map(|n| match ext {
            Some(ext) => dir.join(format!("{stem} ({n}).{ext}")),
            None => dir.join(format!("{stem} ({n})")),
        })
        .find(|p| !p.exists())
        .expect("an unused file name exists")
}

/// Download a file into the Downloads folder and show it in Explorer (on
/// Android, say so instead). Returns the saved path.
#[tauri::command]
pub async fn save_media(app: AppHandle, src: String, filename: String) -> CmdResult<String> {
    let source: MediaSource = serde_json::from_str(&src).map_err(err)?;
    let client = current_client(&app).await.ok_or("Not signed in")?;
    let bytes = fetch(&client, source, None)
        .await
        .map_err(|e| format!("Download failed: {e}"))?;

    write_download(&app, &sanitize_filename(&filename), &bytes).await
}

/// The app's own "Downloads" folder is out of the user's reach on Android, so
/// the file goes to the shared one through the system.
#[cfg(target_os = "android")]
async fn write_download(_app: &AppHandle, filename: &str, bytes: &[u8]) -> CmdResult<String> {
    crate::android_bridge::save_to_downloads(filename, bytes).map_err(err)
}

#[cfg(not(target_os = "android"))]
async fn write_download(app: &AppHandle, filename: &str, bytes: &[u8]) -> CmdResult<String> {
    let dir = app.path().download_dir().map_err(err)?;
    let path = unique_path(&dir, filename);
    // `create_new`: never replace a file that appeared since the name was chosen.
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .await
        .map_err(err)?;
    tokio::io::AsyncWriteExt::write_all(&mut file, bytes)
        .await
        .map_err(err)?;
    drop(file);
    mark_from_internet(&path).await;
    let _ = app.opener().reveal_item_in_dir(&path);
    Ok(path.to_string_lossy().into_owned())
}

/// Where [`open_media`] puts the files it opens.
fn opened_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    // Android's FileProvider only hands out files from the app's cache.
    #[cfg(target_os = "android")]
    let base = app.path().app_cache_dir()?;
    #[cfg(not(target_os = "android"))]
    let base = app.path().temp_dir()?;
    Ok(base.join("hearth-open"))
}

/// Delete the decrypted copies [`open_media`] made, at startup and on
/// sign-out. A file another app still holds open stays until next time.
pub fn clear_opened_files(app: &AppHandle) {
    if let Ok(dir) = opened_dir(app) {
        remove_files_in(&dir);
    }
}

fn remove_files_in(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let _ = std::fs::remove_file(entry.path());
    }
}

/// Download a picture to a temporary folder and open it with the system's
/// default app (a browser or photo viewer). Media needs the account's access
/// token (and decryption), so a browser can't open it from its address.
/// Anything but a picture is refused: opening it could run it. With `browser`,
/// it opens in the default browser whatever the default app for pictures is
/// (not on Android).
#[tauri::command]
pub async fn open_media(
    app: AppHandle,
    src: String,
    filename: String,
    browser: Option<bool>,
) -> CmdResult<()> {
    let source: MediaSource = serde_json::from_str(&src).map_err(err)?;
    let client = current_client(&app).await.ok_or("Not signed in")?;
    let bytes = fetch(&client, source, None)
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    let filename = picture_filename(&filename, &bytes)
        .ok_or("This file isn't a picture, so it can't be opened. Save it instead.")?;

    let dir = opened_dir(&app).map_err(err)?;
    tokio::fs::create_dir_all(&dir).await.map_err(err)?;
    // Files opened earlier are not needed any more once a day has passed.
    if let Ok(mut entries) = tokio::fs::read_dir(&dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let old = entry
                .metadata()
                .await
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > std::time::Duration::from_secs(24 * 3600));
            if old {
                let _ = tokio::fs::remove_file(entry.path()).await;
            }
        }
    }
    let path = unique_path(&dir, &filename);
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .await
        .map_err(err)?;
    tokio::io::AsyncWriteExt::write_all(&mut file, &bytes)
        .await
        .map_err(err)?;
    drop(file);
    mark_from_internet(&path).await;
    if browser.unwrap_or(false) {
        return tauri::async_runtime::spawn_blocking(move || show_in_browser(&path))
            .await
            .map_err(err)?;
    }
    show_file(&app, &path)
}

/// Open a file in the default browser. The system picks an app by the type of
/// the file, so the browser has to be found and started by name.
#[cfg(windows)]
fn show_in_browser(path: &Path) -> CmdResult<()> {
    let browser = default_browser().ok_or("Could not find your default browser")?;
    std::process::Command::new(browser)
        .arg(file_url(path)?)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not start your browser: {e}"))
}

#[cfg(target_os = "linux")]
fn show_in_browser(path: &Path) -> CmdResult<()> {
    use std::process::Command;

    let found = Command::new("xdg-settings")
        .args(["get", "default-web-browser"])
        .output()
        .map_err(|e| format!("Could not find your default browser: {e}"))?;
    let browser = String::from_utf8_lossy(&found.stdout).trim().to_owned();
    if browser.is_empty() {
        return Err("Could not find your default browser".into());
    }
    let started = Command::new("gtk-launch")
        .arg(browser)
        .arg(file_url(path)?)
        .status()
        .map_err(|e| format!("Could not start your browser: {e}"))?;
    if !started.success() {
        return Err("Could not start your browser".into());
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn show_in_browser(_path: &Path) -> CmdResult<()> {
    Err("Opening in the browser isn't supported on this system".into())
}

#[cfg(any(windows, target_os = "linux"))]
fn file_url(path: &Path) -> CmdResult<String> {
    tauri::Url::from_file_path(path)
        .map(String::from)
        .map_err(|()| "This file has no address".to_owned())
}

/// The program that opens `https` links.
#[cfg(windows)]
fn default_browser() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_core::w;
    use windows_sys::Win32::UI::Shell::{
        ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE, AssocQueryStringW,
    };

    let mut buffer = [0u16; 1024];
    let mut len = buffer.len() as u32;
    // SAFETY: the strings end with a zero, and `len` is the size of `buffer`.
    let result = unsafe {
        AssocQueryStringW(
            // The browser this user chose, not just any registered for `https`.
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_EXECUTABLE,
            w!("https").as_ptr(),
            w!("open").as_ptr(),
            buffer.as_mut_ptr(),
            &mut len,
        )
    };
    if result != 0 {
        return None;
    }
    // `len` counts the zero at the end.
    let path = buffer.get(..(len as usize).checked_sub(1)?)?;
    Some(PathBuf::from(std::ffi::OsString::from_wide(path))).filter(|p| p.is_file())
}

/// The opener plugin only takes web addresses on Android, not file paths.
#[cfg(target_os = "android")]
fn show_file(_app: &AppHandle, path: &Path) -> CmdResult<()> {
    crate::android_bridge::view_file(&path.to_string_lossy()).map_err(err)
}

#[cfg(not(target_os = "android"))]
fn show_file(app: &AppHandle, path: &Path) -> CmdResult<()> {
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(err)
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/// Image dimensions and file size, so other clients can lay out the image
/// before it has downloaded.
pub(crate) fn attachment_info(
    mime: &Mime,
    size: usize,
    dims: Option<imagesize::ImageSize>,
) -> Option<AttachmentInfo> {
    let size = UInt::try_from(size as u64).ok();
    if mime.type_() == mime::IMAGE {
        let dims = dims?;
        return Some(AttachmentInfo::Image(BaseImageInfo {
            width: UInt::try_from(dims.width as u64).ok(),
            height: UInt::try_from(dims.height as u64).ok(),
            size,
            ..Default::default()
        }));
    }
    if mime.type_() == mime::VIDEO || mime.type_() == mime::AUDIO {
        return None;
    }
    Some(AttachmentInfo::File(BaseFileInfo { size }))
}

/// What goes with an attachment besides the file itself.
#[derive(Default, Clone, Copy)]
pub(crate) struct SendOptions<'a> {
    pub reply_to: Option<&'a str>,
    /// Markdown text shown with the file (a Matrix media caption).
    pub caption: Option<&'a str>,
}

impl<'a> SendOptions<'a> {
    pub fn new(reply_to: Option<&'a str>, caption: Option<&'a str>) -> Self {
        let caption = caption.map(str::trim).filter(|c| !c.is_empty());
        Self { reply_to, caption }
    }

    /// Options for a batch: the reply and the caption go on the first file
    /// only, so the batch reads as one message followed by more pictures.
    fn for_index(self, index: usize) -> Self {
        if index == 0 { self } else { Self::default() }
    }
}

pub(crate) async fn send(
    timeline: &Timeline,
    source: AttachmentSource,
    mime: Mime,
    info: Option<AttachmentInfo>,
    options: SendOptions<'_>,
) -> CmdResult<()> {
    let in_reply_to = options
        .reply_to
        .map(EventId::parse)
        .transpose()
        .map_err(err)?;
    let config = AttachmentConfig {
        info,
        in_reply_to,
        caption: options.caption.map(TextMessageEventContent::markdown),
        ..Default::default()
    };
    timeline
        .send_attachment(source, mime, config)
        .await
        .map_err(|e| format!("Could not send the file: {e}"))
}

/// The type of a picture that can move, from its bytes. `None` for anything else.
fn animated_mime(bytes: &[u8]) -> Option<Mime> {
    use image::ImageFormat;

    let format = image::guess_format(bytes).ok()?;
    // PNG: an APNG has the same signature.
    matches!(
        format,
        ImageFormat::Gif | ImageFormat::WebP | ImageFormat::Png
    )
    .then(|| format.to_mime_type().parse().ok())
    .flatten()
}

/// Send again a GIF that was posted as a file, in any room: a favourite. It is
/// uploaded anew, so it is encrypted for the room it goes to.
#[tauri::command]
pub async fn send_saved_gif(
    app: AppHandle,
    chat: State<'_, ChatState>,
    room_id: String,
    src: String,
    filename: String,
    reply_to: Option<String>,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let source: MediaSource = serde_json::from_str(&src).map_err(err)?;
    if !askable(&source) {
        return Err("This GIF has no valid address".into());
    }
    let client = current_client(&app).await.ok_or("Not signed in")?;
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    let bytes = fetch(&client, source, None)
        .await
        .map_err(|e| format!("Could not get this GIF, it may have been deleted: {e}"))?;
    let mime = animated_mime(&bytes).ok_or("This file isn't a GIF")?;
    let filename = picture_filename(&filename, &bytes).ok_or("This file isn't a GIF")?;
    let info = attachment_info(&mime, bytes.len(), imagesize::blob_size(&bytes).ok());
    let source = AttachmentSource::Data { bytes, filename };
    let options = SendOptions::new(reply_to.as_deref(), None);
    send(&timeline, source, mime, info, options).await
}

async fn send_path(timeline: &Timeline, path: &Path, options: SendOptions<'_>) -> CmdResult<()> {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let size = tokio::fs::metadata(path).await.map_err(err)?.len() as usize;
    let dims = if mime.type_() == mime::IMAGE {
        imagesize::size(path).ok()
    } else {
        None
    };
    let info = attachment_info(&mime, size, dims);
    send(
        timeline,
        AttachmentSource::File(path.to_owned()),
        mime,
        info,
        options,
    )
    .await
}

/// The files of the last drag-and-drop on the window: the only paths
/// [`send_files`] reads. Otherwise the webview could name any file on disk.
#[derive(Default)]
pub struct DroppedFiles(Mutex<Vec<PathBuf>>);

impl DroppedFiles {
    fn set(&self, paths: Vec<PathBuf>) {
        if let Ok(mut dropped) = self.0.lock() {
            *dropped = paths;
        }
    }

    /// `paths`, if the user dropped every one of them. Each can be taken once.
    fn take(&self, paths: &[String]) -> CmdResult<Vec<PathBuf>> {
        let mut dropped = self.0.lock().map_err(err)?;
        let mut left = dropped.clone();
        let mut taken = Vec::with_capacity(paths.len());
        for path in paths {
            let index = left
                .iter()
                .position(|p| p == Path::new(path))
                .ok_or("Only files dropped on the window can be sent this way")?;
            taken.push(left.remove(index));
        }
        *dropped = left;
        Ok(taken)
    }
}

/// `Builder::on_window_event` handler: remembers what was dropped. It sees the
/// system's own event, which the webview can't fake.
pub fn on_window_event<R: tauri::Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
        window.state::<DroppedFiles>().set(paths.clone());
    }
}

/// Send files that were dragged onto the window (the frontend's drop event
/// gives their paths). The optional caption goes on the first file.
#[tauri::command]
pub async fn send_files(
    chat: State<'_, ChatState>,
    dropped: State<'_, DroppedFiles>,
    room_id: String,
    paths: Vec<String>,
    reply_to: Option<String>,
    caption: Option<String>,
) -> CmdResult<()> {
    let paths = dropped.take(&paths)?;
    let timeline = timeline_for(&chat, &room_id).await?;
    let options = SendOptions::new(reply_to.as_deref(), caption.as_deref());
    for (i, path) in paths.iter().enumerate() {
        send_path(&timeline, path, options.for_index(i)).await?;
    }
    Ok(())
}

fn header_value(request: &tauri::ipc::Request<'_>, name: &str) -> Option<String> {
    let value = request.headers().get(name)?.to_str().ok()?;
    Some(percent_decode_str(value).decode_utf8_lossy().into_owned())
}

/// Send in-memory data (pasted images, files picked in the composer). The body
/// is the file (see raw_body.rs); headers carry
/// `x-room-id`, `x-filename`, `x-mime` and optionally `x-reply-to`, `x-thread-id` and
/// `x-caption`, all percent-encoded.
#[tauri::command]
pub async fn send_file_bytes(
    chat: State<'_, ChatState>,
    request: tauri::ipc::Request<'_>,
) -> CmdResult<()> {
    let bytes = file_bytes(request.body()).ok_or("Could not read the file")?;
    let room_id = header_value(&request, "x-room-id").ok_or("Missing room")?;
    let filename =
        header_value(&request, "x-filename").unwrap_or_else(|| "pasted-image.png".into());
    let mime: Mime = header_value(&request, "x-mime")
        .and_then(|m| m.parse().ok())
        .unwrap_or(mime::APPLICATION_OCTET_STREAM);
    let reply_to = header_value(&request, "x-reply-to");
    let caption = header_value(&request, "x-caption");
    let thread_id = header_value(&request, "x-thread-id");

    let dims = if mime.type_() == mime::IMAGE {
        imagesize::blob_size(&bytes).ok()
    } else {
        None
    };
    let info = attachment_info(&mime, bytes.len(), dims);
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    let source = AttachmentSource::Data {
        bytes: bytes.into_owned(),
        filename,
    };
    let options = SendOptions::new(reply_to.as_deref(), caption.as_deref());
    send(&timeline, source, mime, info, options).await
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{ruma::media::Method, test_utils::mocks::MatrixMockServer};
    use serde_json::json;
    use wiremock::ResponseTemplate;

    use super::*;

    #[test]
    fn sanitizes_file_names() {
        assert_eq!(sanitize_filename("a/b\\c:d.png"), "a_b_c_d.png");
        assert_eq!(sanitize_filename("  ..  "), "download");
        assert_eq!(sanitize_filename("report.pdf"), "report.pdf");
        assert_eq!(sanitize_filename("a .  "), "a");
    }

    #[test]
    fn avoids_windows_device_names() {
        assert_eq!(sanitize_filename("CON"), "_CON");
        assert_eq!(sanitize_filename("nul.txt"), "_nul.txt");
        assert_eq!(sanitize_filename("com3.png"), "_com3.png");
        assert_eq!(sanitize_filename("com10.png"), "com10.png");
        assert_eq!(sanitize_filename("console.log"), "console.log");
    }

    #[test]
    fn defuses_runnable_files() {
        assert_eq!(sanitize_filename("invoice.EXE"), "invoice.EXE.download");
        assert_eq!(sanitize_filename("run.ps1"), "run.ps1.download");
        assert_eq!(sanitize_filename("photo.py"), "photo.py.download");
        assert_eq!(
            sanitize_filename("a.settingcontent-ms"),
            "a.settingcontent-ms.download"
        );
        assert_eq!(sanitize_filename("photo.png"), "photo.png");
        assert_eq!(sanitize_filename("archive.zip"), "archive.zip");
    }

    #[test]
    fn opened_pictures_get_the_extension_of_their_content() {
        let png = b"\x89PNG\r\n\x1a\n";
        let name = |n| picture_filename(n, png);
        assert_eq!(name("photo.png").as_deref(), Some("photo.png"));
        assert_eq!(name("photo.py").as_deref(), Some("photo.png"));
        assert_eq!(name("photo").as_deref(), Some("photo.png"));
        assert_eq!(name("../x.hta").as_deref(), Some("_x.png"));
        // A GIF header that is also valid Python is still opened as a GIF.
        assert_eq!(
            picture_filename("x.py", b"GIF89a=1\nimport os").as_deref(),
            Some("x.gif")
        );
        assert_eq!(picture_filename("photo.png", b"import os"), None);
        assert_eq!(picture_filename("a.svg", b"<svg xmlns='x'/>"), None);
    }

    #[test]
    fn only_pictures_that_can_move_are_sent_again() {
        let mime = |bytes: &[u8]| animated_mime(bytes).map(|m| m.to_string());
        assert_eq!(mime(b"GIF89a....").as_deref(), Some("image/gif"));
        assert_eq!(mime(b"RIFF\0\0\0\0WEBPVP8X").as_deref(), Some("image/webp"));
        assert_eq!(mime(b"\xff\xd8\xff\xe0"), None);
        assert_eq!(mime(b"%PDF-1.7"), None);
    }

    #[test]
    fn only_dropped_files_can_be_sent() {
        let dropped = DroppedFiles::default();
        let paths = |p: &[&str]| p.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(dropped.take(&paths(&["a.txt"])).is_err());
        dropped.set(vec!["a.txt".into(), "b.txt".into()]);
        // One path that wasn't dropped refuses the whole batch.
        assert!(dropped.take(&paths(&["a.txt", "secret"])).is_err());
        assert_eq!(dropped.take(&paths(&["a.txt", "b.txt"])).unwrap().len(), 2);
        assert!(dropped.take(&paths(&["a.txt"])).is_err());
        // A new drop replaces the last one.
        dropped.set(vec!["c.txt".into()]);
        dropped.set(vec!["d.txt".into()]);
        assert!(dropped.take(&paths(&["c.txt"])).is_err());
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn file_addresses_escape_the_name() {
        let path = std::env::temp_dir().join("a b#1.png");
        let url = file_url(&path).unwrap();
        assert!(url.starts_with("file:///"), "{url}");
        assert!(url.ends_with("/a%20b%231.png"), "{url}");
    }

    #[test]
    fn removes_opened_files() {
        let dir = std::env::temp_dir().join(format!("hearth-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.png"), b"x").unwrap();
        std::fs::write(dir.join("b.jpg"), b"x").unwrap();
        remove_files_in(&dir);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        std::fs::remove_dir(&dir).unwrap();
        // A missing folder is fine.
        remove_files_in(&dir);
    }

    #[test]
    fn parses_thumbnail_sizes() {
        assert_eq!(thumbnail_size("1"), Some(THUMBNAIL_SIZE));
        assert_eq!(thumbnail_size("96"), Some((96, 96)));
        assert_eq!(thumbnail_size("4"), Some((16, 16)));
        assert_eq!(thumbnail_size("99999"), Some((4096, 4096)));
        assert_eq!(thumbnail_size("0"), None);
        assert_eq!(thumbnail_size("yes"), None);
    }

    #[test]
    fn parses_ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=900-", 1000), Some((900, 999)));
        assert_eq!(
            parse_range("bytes=0-", 10_000_000),
            Some((0, MAX_RANGE_CHUNK - 1))
        );
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=500-5000", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("bytes=9-3", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=0-1", 0), None);
    }

    #[test]
    fn leaves_small_images_alone() {
        // A 1x1 PNG.
        let png = [
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
            0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
        ];
        assert!(render_image(&png, Some((800, 600)), false).is_none());
    }

    #[test]
    fn shrinks_big_images_and_stills() {
        use image::{ImageEncoder, codecs::png::PngEncoder};
        let (w, h) = (2000u32, 1500u32);
        let pixels = vec![200u8; (w * h * 3) as usize];
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(&pixels, w, h, image::ExtendedColorType::Rgb8)
            .unwrap();

        let small = render_image(&png, Some((800, 600)), false).expect("shrunk");
        assert_eq!(small.mime, "image/jpeg");
        let dims = imagesize::blob_size(&small.bytes).unwrap();
        assert!(dims.width <= 800 && dims.height <= 600);

        // A still of a small picture is re-encoded as it is, not enlarged.
        let still = render_image(&png, None, true).expect("still");
        let dims = imagesize::blob_size(&still.bytes).unwrap();
        assert_eq!((dims.width, dims.height), (2000, 1500));

        assert!(render_image(b"not an image", Some((800, 600)), true).is_none());
    }

    #[test]
    fn serves_only_media_types() {
        assert_eq!(served_mime(Some("image/png")), "image/png");
        assert_eq!(served_mime(Some("video/mp4")), "video/mp4");
        assert_eq!(served_mime(Some("audio/ogg")), "audio/ogg");
        assert_eq!(served_mime(Some("text/html")), "application/octet-stream");
        assert_eq!(
            served_mime(Some("image/png\r\nX: y")),
            "application/octet-stream"
        );
        assert_eq!(
            served_mime(Some("image/png; charset=x")),
            "application/octet-stream"
        );
        assert_eq!(served_mime(Some("nonsense")), "application/octet-stream");
        assert_eq!(served_mime(None), "application/octet-stream");
    }

    #[test]
    fn media_source_round_trips_through_json() {
        let json = r#"{"url":"mxc://example.org/abc"}"#;
        let source: MediaSource = serde_json::from_str(json).unwrap();
        assert!(matches!(source, MediaSource::Plain(_)));
    }

    #[test]
    fn only_mxc_addresses_are_asked_for() {
        let web = <&MxcUri>::from("https://example.org/a.png");
        let mxc = <&MxcUri>::from("mxc://example.org/abc");
        assert_eq!(plain_source(web), None);
        assert!(plain_source(mxc).is_some());
        assert!(!askable(&MediaSource::Plain(web.to_owned())));
        assert!(askable(&MediaSource::Plain(mxc.to_owned())));
    }

    /// The thumbnail endpoint answering `status` `tries` times, and the whole
    /// file asked for `files` times.
    async fn dead_thumbnail(
        status: u16,
        tries: u64,
        files: u64,
    ) -> (MatrixMockServer, Client, MediaSource) {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server
            .mock_authed_media_thumbnail(Method::Scale, 32, 32, false)
            .respond_with(ResponseTemplate::new(status).set_body_json(json!({
                "errcode": "M_UNKNOWN",
                "error": "no thumbnail",
            })))
            .expect(tries)
            .mount()
            .await;
        server
            .mock_authed_media_download()
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"file".to_vec()))
            .expect(files)
            .mount()
            .await;
        let source = MediaSource::Plain(<&MxcUri>::from("mxc://example.org/abc").to_owned());
        (server, client, source)
    }

    #[tokio::test]
    async fn a_dead_server_is_not_asked_for_the_whole_file_too() {
        let (_server, client, source) = dead_thumbnail(502, 1, 0).await;
        assert!(fetch(&client, source, Some((32, 32))).await.is_err());
    }

    #[tokio::test]
    async fn a_refused_thumbnail_falls_back_to_the_file() {
        let (_server, client, source) = dead_thumbnail(400, 1, 1).await;
        let bytes = fetch(&client, source, Some((32, 32))).await.unwrap();
        assert_eq!(bytes, b"file");
    }

    #[tokio::test]
    async fn a_download_gives_up_after_a_few_tries() {
        let (_server, client, source) = dead_thumbnail(502, MEDIA_TRIES as u64, 0).await;
        client.set_media_fetcher(Arc::new(FewRetries)).await;
        assert!(fetch(&client, source, Some((32, 32))).await.is_err());
    }
}
