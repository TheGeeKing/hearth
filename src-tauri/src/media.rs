//! Media: the `media://` protocol that serves (and decrypts) images and files
//! to the webview, saving files to disk, and sending attachments.
//!
//! The frontend builds URLs as `convertFileSrc(<MediaSource JSON>, "media")`,
//! plus an optional query: `thumb=1` asks for a server-side thumbnail and
//! `mime=<type>` sets the response content type.

use std::path::{Path, PathBuf};

use matrix_sdk::{
    Client,
    attachment::{AttachmentInfo, BaseFileInfo, BaseImageInfo},
    media::{MediaFormat, MediaRequestParameters, MediaThumbnailSettings},
    ruma::{
        EventId, UInt,
        events::room::{MediaSource, message::TextMessageEventContent},
    },
};
use matrix_sdk_ui::timeline::{AttachmentConfig, AttachmentSource, Timeline};
use mime::Mime;
use percent_encoding::percent_decode_str;
use tauri::{
    AppHandle, Manager, State,
    http::{Request, Response, StatusCode, header},
    ipc::InvokeBody,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::{
    auth::AppState,
    rooms::{ChatState, timeline_for},
};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Size requested for server-side image thumbnails when the frontend doesn't
/// give one (`thumb=1`): timeline images.
const THUMBNAIL_SIZE: (u32, u32) = (800, 600);
/// Smallest and largest box a `thumb=<px>` request may ask for.
const THUMBNAIL_PX_RANGE: (u32, u32) = (16, 1024);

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
        Err(_) if matches!(request.format, MediaFormat::Thumbnail(_)) => {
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

/// Handler for the `media://` URI scheme.
pub async fn serve(app: AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = request.uri();
    let path = uri.path().trim_start_matches('/');
    let json = percent_decode_str(path).decode_utf8_lossy();
    let Ok(source) = serde_json::from_str::<MediaSource>(&json) else {
        return text_response(StatusCode::BAD_REQUEST, "invalid media source");
    };

    let mut thumbnail = None;
    let mut mime = None;
    for pair in uri.query().unwrap_or_default().split('&') {
        match pair.split_once('=') {
            Some(("thumb", value)) => thumbnail = thumbnail_size(value),
            Some(("mime", value)) => {
                mime = Some(percent_decode_str(value).decode_utf8_lossy().into_owned())
            }
            _ => {}
        }
    }

    let Some(client) = current_client(&app).await else {
        return text_response(StatusCode::UNAUTHORIZED, "not signed in");
    };
    match fetch(&client, source, thumbnail).await {
        Ok(bytes) => Response::builder()
            .header(header::CONTENT_TYPE, served_mime(mime.as_deref()))
            // Whatever the content type says is what it is, and if it is ever
            // opened as a page it gets no scripts and no origin.
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", "sandbox; default-src 'none'")
            // Matrix media never changes for a given source.
            .header(
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable",
            )
            .body(bytes)
            .unwrap_or_default(),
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
];

fn has_runnable_extension(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| RUNNABLE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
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

/// Download a file into the Downloads folder and show it in Explorer.
/// Returns the saved path.
#[tauri::command]
pub async fn save_media(app: AppHandle, src: String, filename: String) -> CmdResult<String> {
    let source: MediaSource = serde_json::from_str(&src).map_err(err)?;
    let client = current_client(&app).await.ok_or("Not signed in")?;
    let bytes = fetch(&client, source, None)
        .await
        .map_err(|e| format!("Download failed: {e}"))?;

    let dir = app.path().download_dir().map_err(err)?;
    let path = unique_path(&dir, &sanitize_filename(&filename));
    // `create_new`: never replace a file that appeared since the name was chosen.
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
    let _ = app.opener().reveal_item_in_dir(&path);
    Ok(path.to_string_lossy().into_owned())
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

/// Send files from disk (the frontend's drag-and-drop gives paths). The
/// optional caption goes on the first file.
#[tauri::command]
pub async fn send_files(
    chat: State<'_, ChatState>,
    room_id: String,
    paths: Vec<String>,
    reply_to: Option<String>,
    caption: Option<String>,
) -> CmdResult<()> {
    let timeline = timeline_for(&chat, &room_id).await?;
    let options = SendOptions::new(reply_to.as_deref(), caption.as_deref());
    for (i, path) in paths.iter().enumerate() {
        send_path(&timeline, Path::new(path), options.for_index(i)).await?;
    }
    Ok(())
}

/// Open the system file picker and send the chosen files.
#[tauri::command]
pub async fn pick_and_send_files(
    app: AppHandle,
    chat: State<'_, ChatState>,
    room_id: String,
    reply_to: Option<String>,
    caption: Option<String>,
) -> CmdResult<()> {
    let timeline = timeline_for(&chat, &room_id).await?;
    let options = SendOptions::new(reply_to.as_deref(), caption.as_deref());
    let picked =
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_files())
            .await
            .map_err(err)?;
    for (i, file) in picked.unwrap_or_default().into_iter().enumerate() {
        let path = file.into_path().map_err(err)?;
        send_path(&timeline, &path, options.for_index(i)).await?;
    }
    Ok(())
}

fn header_value(request: &tauri::ipc::Request<'_>, name: &str) -> Option<String> {
    let value = request.headers().get(name)?.to_str().ok()?;
    Some(percent_decode_str(value).decode_utf8_lossy().into_owned())
}

/// Send raw bytes (pasted images). The body is the file; headers carry
/// `x-room-id`, `x-filename`, `x-mime` and optionally `x-reply-to` and
/// `x-caption`, all percent-encoded.
#[tauri::command]
pub async fn send_file_bytes(
    chat: State<'_, ChatState>,
    request: tauri::ipc::Request<'_>,
) -> CmdResult<()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw file bytes".into());
    };
    let room_id = header_value(&request, "x-room-id").ok_or("Missing room")?;
    let filename =
        header_value(&request, "x-filename").unwrap_or_else(|| "pasted-image.png".into());
    let mime: Mime = header_value(&request, "x-mime")
        .and_then(|m| m.parse().ok())
        .unwrap_or(mime::APPLICATION_OCTET_STREAM);
    let reply_to = header_value(&request, "x-reply-to");
    let caption = header_value(&request, "x-caption");

    let dims = if mime.type_() == mime::IMAGE {
        imagesize::blob_size(bytes).ok()
    } else {
        None
    };
    let info = attachment_info(&mime, bytes.len(), dims);
    let timeline = timeline_for(&chat, &room_id).await?;
    let source = AttachmentSource::Data {
        bytes: bytes.clone(),
        filename,
    };
    let options = SendOptions::new(reply_to.as_deref(), caption.as_deref());
    send(&timeline, source, mime, info, options).await
}

#[cfg(test)]
mod tests {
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
        assert_eq!(sanitize_filename("photo.png"), "photo.png");
        assert_eq!(sanitize_filename("archive.zip"), "archive.zip");
    }

    #[test]
    fn parses_thumbnail_sizes() {
        assert_eq!(thumbnail_size("1"), Some(THUMBNAIL_SIZE));
        assert_eq!(thumbnail_size("96"), Some((96, 96)));
        assert_eq!(thumbnail_size("4"), Some((16, 16)));
        assert_eq!(thumbnail_size("99999"), Some((1024, 1024)));
        assert_eq!(thumbnail_size("0"), None);
        assert_eq!(thumbnail_size("yes"), None);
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
}
