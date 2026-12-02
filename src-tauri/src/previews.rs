//! Link previews: the homeserver fetches the page and returns its Open Graph
//! data, so the linked site never sees this client's IP address.

use matrix_sdk::ruma::{
    OwnedMxcUri,
    api::client::{authenticated_media, media},
    events::room::MediaSource,
};
use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::auth::AppState;

#[derive(Serialize)]
pub struct LinkPreview {
    pub title: Option<String>,
    pub description: Option<String>,
    pub site: Option<String>,
    /// JSON-encoded MediaSource of the preview image (see `mediaUrl`).
    pub image: Option<String>,
    pub image_width: Option<u64>,
    pub image_height: Option<u64>,
}

fn text(data: &Value, key: &str) -> Option<String> {
    let s = data.get(key)?.as_str()?.trim();
    (!s.is_empty()).then(|| s.to_owned())
}

/// Preview of `url`, or `None` when the server has nothing to show for it.
#[tauri::command]
#[allow(deprecated)]
pub async fn link_preview(
    state: State<'_, AppState>,
    url: String,
) -> Result<Option<LinkPreview>, String> {
    let client = state.client.lock().await.clone().ok_or("not signed in")?;

    // Authenticated media endpoint first (Matrix 1.11+), the legacy one for older servers.
    let raw = match client
        .send(authenticated_media::get_media_preview::v1::Request::new(
            url.clone(),
        ))
        .await
    {
        Ok(r) => r.data,
        Err(_) => {
            client
                .send(media::get_media_preview::v3::Request::new(url))
                .await
                .map_err(|e| e.to_string())?
                .data
        }
    };
    let Some(raw) = raw else { return Ok(None) };
    let data: Value = serde_json::from_str(raw.get()).map_err(|e| e.to_string())?;

    let title = text(&data, "og:title");
    let description = text(&data, "og:description");
    let image = text(&data, "og:image")
        .map(OwnedMxcUri::from)
        .filter(|u| u.is_valid())
        .and_then(|u| serde_json::to_string(&MediaSource::Plain(u)).ok());
    if title.is_none() && description.is_none() && image.is_none() {
        return Ok(None);
    }
    Ok(Some(LinkPreview {
        title,
        description,
        site: text(&data, "og:site_name"),
        image,
        image_width: data.get("og:image:width").and_then(Value::as_u64),
        image_height: data.get("og:image:height").and_then(Value::as_u64),
    }))
}
