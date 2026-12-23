//! Link previews: the homeserver fetches the page and returns its Open Graph
//! data, so the linked site never sees this client's IP address.

use matrix_sdk::{
    Client,
    config::RequestConfig,
    ruma::{
        OwnedMxcUri,
        api::client::{authenticated_media, media},
    },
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
    /// MIME type of that image, so the frontend knows a GIF from a still.
    pub image_type: Option<String>,
    pub image_width: Option<u64>,
    pub image_height: Option<u64>,
}

fn text(data: &Value, key: &str) -> Option<String> {
    let s = data.get(key)?.as_str()?.trim();
    (!s.is_empty()).then(|| s.to_owned())
}

/// Tries for each preview request: a link preview is not worth more than one
/// retry.
const PREVIEW_TRIES: usize = 2;

/// Preview of `url`, or `None` when the server has nothing to show for it.
#[tauri::command]
pub async fn link_preview(
    state: State<'_, AppState>,
    url: String,
) -> Result<Option<LinkPreview>, String> {
    let client = state.client.lock().await.clone().ok_or("not signed in")?;
    preview_of(&client, url).await
}

#[allow(deprecated)]
async fn preview_of(client: &Client, url: String) -> Result<Option<LinkPreview>, String> {
    let config = RequestConfig::new().retry_limit(PREVIEW_TRIES);

    // Authenticated media endpoint first (Matrix 1.11+), the legacy one for older servers.
    let raw = match client
        .send(authenticated_media::get_media_preview::v1::Request::new(
            url.clone(),
        ))
        .with_request_config(config)
        .await
    {
        Ok(r) => r.data,
        // Only when the server is too old to have it: one that fails for another
        // reason would fail the same way on the legacy endpoint.
        Err(e) if e.is_endpoint_not_implemented() => {
            client
                .send(media::get_media_preview::v3::Request::new(url))
                .with_request_config(config)
                .await
                .map_err(|e| e.to_string())?
                .data
        }
        Err(e) => return Err(e.to_string()),
    };
    let Some(raw) = raw else { return Ok(None) };
    let data: Value = serde_json::from_str(raw.get()).map_err(|e| e.to_string())?;

    let title = text(&data, "og:title");
    let description = text(&data, "og:description");
    let image = text(&data, "og:image")
        .map(OwnedMxcUri::from)
        .and_then(|u| crate::media::plain_source(&u));
    if title.is_none() && description.is_none() && image.is_none() {
        return Ok(None);
    }
    Ok(Some(LinkPreview {
        title,
        description,
        site: text(&data, "og:site_name"),
        image,
        image_type: text(&data, "og:image:type"),
        image_width: data.get("og:image:width").and_then(Value::as_u64),
        image_height: data.get("og:image:height").and_then(Value::as_u64),
    }))
}

#[cfg(test)]
mod tests {
    use matrix_sdk::test_utils::mocks::MatrixMockServer;
    use serde_json::json;
    use wiremock::ResponseTemplate;

    use super::*;

    #[tokio::test]
    async fn a_failing_server_is_not_asked_on_the_legacy_endpoint_too() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server
            .mock_authed_media_preview()
            .respond_with(ResponseTemplate::new(502).set_body_string("<html>"))
            .expect(u64::try_from(PREVIEW_TRIES).unwrap())
            .mount()
            .await;
        server
            .mock_media_preview()
            .ok_json(json!({}))
            .expect(0)
            .mount()
            .await;
        assert!(
            preview_of(&client, "https://example.org".into())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_server_without_the_new_endpoint_is_asked_on_the_legacy_one() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server
            .mock_authed_media_preview()
            .respond_with(ResponseTemplate::new(404).set_body_json(json!({
                "errcode": "M_UNRECOGNIZED",
                "error": "Unrecognized request",
            })))
            .expect(1)
            .mount()
            .await;
        server
            .mock_media_preview()
            .ok_json(json!({ "og:title": "Seeds" }))
            .expect(1)
            .mount()
            .await;
        let preview = preview_of(&client, "https://example.org".into())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(preview.title.as_deref(), Some("Seeds"));
    }

    #[tokio::test]
    async fn a_link_to_a_gif_says_its_image_is_one() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        server
            .mock_authed_media_preview()
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "og:image": "mxc://example.org/gif",
                "og:image:type": "image/gif",
                "og:image:width": 480,
                "og:image:height": 264,
            })))
            .mount()
            .await;
        let preview = preview_of(&client, "https://example.org/a.gif".into())
            .await
            .unwrap()
            .unwrap();
        assert!(preview.image.is_some());
        assert_eq!(preview.image_type.as_deref(), Some("image/gif"));
    }
}
