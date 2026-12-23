//! GIF search with GIPHY or KLIPY, and sending a chosen GIF.
//!
//! The API keys stay here (see `settings`). Both providers ask that requests
//! come from the user's own app, which this is: there is no server in
//! between. Previews are loaded by the webview straight from the providers'
//! media URLs, unchanged, as their terms require.

use std::{sync::OnceLock, time::Duration};

use matrix_sdk::{
    reqwest,
    ruma::{
        EventId,
        events::room::message::{
            MessageType, RoomMessageEventContent, RoomMessageEventContentWithoutRelation,
        },
    },
};
use matrix_sdk_ui::timeline::AttachmentSource;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::{
    media,
    rooms::{ChatState, timeline_in},
    settings::{self, GifProvider, GifRating, GifSendMode, Settings},
};

type CmdResult<T> = Result<T, String>;

/// GIFs per page of results.
const PAGE_SIZE: u32 = 24;
/// Largest rendition we upload when sending; bigger ones fall back to a
/// smaller rendition.
const MAX_SEND_BYTES: u64 = 6 * 1024 * 1024;
/// Hard cap on what we download, whatever the API claimed.
const MAX_DOWNLOAD_BYTES: usize = 20 * 1024 * 1024;
/// Redirects followed per request.
const MAX_REDIRECTS: usize = 5;

fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            // A redirect must stay on the providers' hosts, or an open redirect
            // there could make this client fetch from anywhere (a LAN address).
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= MAX_REDIRECTS {
                    attempt.error("too many redirects")
                } else if is_provider_media(attempt.url().as_str()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .build()
            .expect("HTTP client")
    })
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Rendition {
    pub url: String,
    pub width: Option<u64>,
    pub height: Option<u64>,
    pub size: Option<u64>,
}

#[derive(Serialize, Debug)]
pub struct Gif {
    id: String,
    title: String,
    /// Small animated preview for the picker grid.
    preview: Rendition,
    /// What gets sent.
    full: Rendition,
}

#[derive(Serialize, Debug)]
pub struct GifPage {
    provider: GifProvider,
    gifs: Vec<Gif>,
    /// Pass back to get the next page; null at the end.
    next: Option<u32>,
}

/// A theme to browse GIFs by.
#[derive(Serialize, Debug)]
pub struct GifCategory {
    name: String,
    /// What to search for to get its GIFs.
    query: String,
    preview_url: Option<String>,
}

/// Numbers that GIPHY sends as strings ("320") and KLIPY as numbers.
fn num(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.parse().ok())
}

fn rendition(v: &Value, url_field: &str) -> Option<Rendition> {
    let url = v.get(url_field)?.as_str().filter(|u| !u.is_empty())?;
    let size_field = if url_field == "url" {
        "size"
    } else {
        "webp_size"
    };
    Some(Rendition {
        url: url.to_owned(),
        width: num(&v["width"]),
        height: num(&v["height"]),
        size: num(&v[size_field]),
    })
}

fn small_enough(r: &Rendition) -> bool {
    r.size.is_none_or(|s| s <= MAX_SEND_BYTES)
}

// ---------------------------------------------------------------------------
// GIPHY: https://developers.giphy.com/docs/api/endpoint/
// ---------------------------------------------------------------------------

fn giphy_rating(rating: GifRating) -> &'static str {
    match rating {
        GifRating::G => "g",
        GifRating::Pg => "pg",
        GifRating::Pg13 => "pg-13",
        GifRating::R => "r",
    }
}

fn parse_giphy(body: &Value) -> Vec<Gif> {
    let items = body["data"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    items
        .iter()
        .filter_map(|item| {
            let images = &item["images"];
            let preview = rendition(&images["fixed_width"], "webp")
                .or_else(|| rendition(&images["fixed_width"], "url"))?;
            let full = ["original", "downsized_medium", "downsized"]
                .iter()
                .filter_map(|name| rendition(&images[*name], "url"))
                .find(small_enough)?;
            Some(Gif {
                id: item["id"].as_str()?.to_owned(),
                title: item["title"].as_str().unwrap_or_default().to_owned(),
                preview,
                full,
            })
        })
        .collect()
}

async fn giphy_search(
    key: &str,
    query: &str,
    offset: u32,
    settings: &Settings,
    limit: u32,
) -> CmdResult<(Vec<Gif>, Option<u32>)> {
    let endpoint = if query.is_empty() {
        "trending"
    } else {
        "search"
    };
    let mut params = vec![
        ("api_key", key.to_owned()),
        ("limit", limit.to_string()),
        ("offset", offset.to_string()),
        ("rating", giphy_rating(settings.gif_rating).to_owned()),
        ("bundle", "messaging_non_clips".to_owned()),
    ];
    if !query.is_empty() {
        params.push(("q", query.chars().take(50).collect()));
    }
    let body = get_json(
        &format!("https://api.giphy.com/v1/gifs/{endpoint}"),
        &params,
    )
    .await?;
    let gifs = parse_giphy(&body);
    let count = num(&body["pagination"]["count"]).unwrap_or(0) as u32;
    let total = num(&body["pagination"]["total_count"]);
    let next = offset + count;
    // Trending stops at offset 499, search at 4999.
    let max_offset = if query.is_empty() { 499 } else { 4999 };
    let more = count > 0 && total.is_none_or(|t| u64::from(next) < t) && next <= max_offset;
    Ok((gifs, more.then_some(next)))
}

fn parse_giphy_categories(body: &Value) -> Vec<GifCategory> {
    let items = body["data"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    items
        .iter()
        .filter_map(|item| {
            let name = item["name"].as_str().filter(|n| !n.is_empty())?;
            let image = &item["gif"]["images"]["fixed_width"];
            let preview = rendition(image, "webp").or_else(|| rendition(image, "url"));
            Some(GifCategory {
                name: name.to_owned(),
                query: name.to_owned(),
                preview_url: preview.map(|r| r.url),
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// KLIPY: https://docs.klipy.com/gifs-api
// ---------------------------------------------------------------------------

fn klipy_filter(rating: GifRating) -> &'static str {
    match rating {
        GifRating::G => "high",
        GifRating::Pg => "medium",
        GifRating::Pg13 => "low",
        GifRating::R => "off",
    }
}

fn parse_klipy(body: &Value) -> Vec<Gif> {
    let items = body["data"]["data"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    items
        .iter()
        .filter_map(|item| {
            let file = &item["file"];
            let preview = rendition(&file["sm"]["webp"], "url")
                .or_else(|| rendition(&file["sm"]["gif"], "url"))?;
            let full = ["hd", "md", "sm"]
                .iter()
                .filter_map(|size| rendition(&file[*size]["gif"], "url"))
                .find(small_enough)?;
            Some(Gif {
                // The slug is what KLIPY's share endpoint takes.
                id: item["slug"].as_str()?.to_owned(),
                title: item["title"].as_str().unwrap_or_default().to_owned(),
                preview,
                full,
            })
        })
        .collect()
}

async fn klipy_search(
    key: &str,
    query: &str,
    page: u32,
    settings: &Settings,
    limit: u32,
) -> CmdResult<(Vec<Gif>, Option<u32>)> {
    let endpoint = if query.is_empty() {
        "trending"
    } else {
        "search"
    };
    let mut params = vec![
        ("page", page.max(1).to_string()),
        ("per_page", limit.to_string()),
        ("customer_id", settings.klipy_customer_id.clone()),
        (
            "content_filter",
            klipy_filter(settings.gif_rating).to_owned(),
        ),
        ("format_filter", "gif,webp".to_owned()),
    ];
    if !query.is_empty() {
        params.push(("q", query.to_owned()));
    }
    let url = format!(
        "https://api.klipy.com/api/v1/{}/gifs/{endpoint}",
        url_segment(key)
    );
    let body = get_json(&url, &params).await?;
    if body["result"].as_bool() == Some(false) {
        return Err("KLIPY refused the request (check the API key)".into());
    }
    let more = body["data"]["has_next"].as_bool().unwrap_or(false);
    Ok((parse_klipy(&body), more.then_some(page.max(1) + 1)))
}

fn parse_klipy_categories(body: &Value) -> Vec<GifCategory> {
    let items = body["data"]["categories"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let field = |item: &Value, key: &str| {
        let s = item[key].as_str().filter(|s| !s.is_empty())?;
        Some(s.to_owned())
    };
    items
        .iter()
        .filter_map(|item| {
            let name = field(item, "category")?;
            Some(GifCategory {
                query: field(item, "query").unwrap_or_else(|| name.clone()),
                name,
                preview_url: field(item, "preview_url"),
            })
        })
        .collect()
}

/// The key goes in the URL path: keep it from changing the path.
fn url_segment(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

/// Tell KLIPY a GIF was sent, as its integration guide asks.
async fn klipy_share(key: &str, slug: &str, customer_id: &str) {
    let url = format!(
        "https://api.klipy.com/api/v1/{}/gifs/share/{}",
        url_segment(key),
        url_segment(slug)
    );
    let body = serde_json::json!({ "customer_id": customer_id });
    let result = http()
        .post(url)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await;
    if let Err(e) = result {
        tracing::debug!("KLIPY share trigger failed: {e}");
    }
}

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

async fn get_json(url: &str, params: &[(&str, String)]) -> CmdResult<Value> {
    let url = reqwest::Url::parse_with_params(url, params).map_err(|e| e.to_string())?;
    let response = http()
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Could not reach the GIF service: {}", e.without_url()))?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("The GIF service rejected the API key".into());
    }
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("Too many GIF searches for now: the API key's rate limit was reached".into());
    }
    if !status.is_success() {
        return Err(format!("The GIF service answered {status}"));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| e.without_url().to_string())?;
    serde_json::from_slice(&bytes).map_err(|_| "The GIF service sent an unexpected answer".into())
}

async fn search(
    provider: GifProvider,
    key: &str,
    query: &str,
    cursor: u32,
    settings: &Settings,
    limit: u32,
) -> CmdResult<(Vec<Gif>, Option<u32>)> {
    match provider {
        GifProvider::Giphy => giphy_search(key, query, cursor, settings, limit).await,
        GifProvider::Klipy => klipy_search(key, query, cursor, settings, limit).await,
    }
}

/// Used when saving a key: a one-item trending request.
pub async fn check_key(provider: GifProvider, key: &str, settings: &Settings) -> CmdResult<()> {
    search(provider, key, "", 0, settings, 8).await.map(|_| ())
}

/// Search GIFs, or get trending ones with an empty query.
/// `provider` null means the default one.
#[tauri::command]
pub async fn search_gifs(
    app: AppHandle,
    provider: Option<GifProvider>,
    query: String,
    cursor: Option<u32>,
) -> CmdResult<GifPage> {
    let settings = settings::load(&app);
    let provider = provider.unwrap_or(settings.gif_provider);
    let key = settings::api_key(provider).ok_or("No API key for this GIF service")?;
    let (gifs, next) = search(
        provider,
        &key,
        query.trim(),
        cursor.unwrap_or(0),
        &settings,
        PAGE_SIZE,
    )
    .await?;
    Ok(GifPage {
        provider,
        gifs,
        next,
    })
}

/// The themes a provider sorts its GIFs into.
#[tauri::command]
pub async fn gif_categories(provider: GifProvider) -> CmdResult<Vec<GifCategory>> {
    let key = settings::api_key(provider).ok_or("No API key for this GIF service")?;
    match provider {
        GifProvider::Giphy => {
            let url = "https://api.giphy.com/v1/gifs/categories";
            let body = get_json(url, &[("api_key", key)]).await?;
            Ok(parse_giphy_categories(&body))
        }
        GifProvider::Klipy => {
            let url = format!(
                "https://api.klipy.com/api/v1/{}/gifs/categories",
                url_segment(&key)
            );
            let body = get_json(&url, &[]).await?;
            if body["result"].as_bool() == Some(false) {
                return Err("KLIPY refused the request (check the API key)".into());
            }
            Ok(parse_klipy_categories(&body))
        }
    }
}

/// Only fetch from the providers' own media hosts.
fn is_provider_media(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https"
        && ["giphy.com", "klipy.com"]
            .iter()
            .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

async fn download(url: &str) -> CmdResult<(Vec<u8>, Option<String>)> {
    let response = http()
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Could not download the GIF: {}", e.without_url()))?;
    // A redirect off the providers' hosts is stopped, not followed (see `http`).
    if !response.status().is_success() {
        return Err(format!(
            "Could not download the GIF: the service answered {}",
            response.status()
        ));
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    if response
        .content_length()
        .is_some_and(|n| n as usize > MAX_DOWNLOAD_BYTES)
    {
        return Err("This GIF is too big to send".into());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if bytes.len() > MAX_DOWNLOAD_BYTES {
        return Err("This GIF is too big to send".into());
    }
    Ok((bytes.to_vec(), mime))
}

/// File name for the upload: the title, made safe, plus `.gif`.
fn gif_filename(title: &str) -> String {
    let stem: String = title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(60)
        .collect();
    let stem = stem.trim();
    if stem.is_empty() {
        "gif.gif".into()
    } else {
        format!("{stem}.gif")
    }
}

/// Send a GIF from the picker, as an upload or as a link depending on the
/// settings.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn send_gif(
    app: AppHandle,
    chat: State<'_, ChatState>,
    room_id: String,
    provider: GifProvider,
    id: String,
    title: String,
    url: String,
    reply_to: Option<String>,
    thread_id: Option<String>,
) -> CmdResult<()> {
    if !is_provider_media(&url) {
        return Err("Not a GIF from a supported provider".into());
    }
    let settings = settings::load(&app);
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;

    match settings.gif_send_mode {
        GifSendMode::Upload => {
            let (bytes, mime) = download(&url).await?;
            let mime: mime::Mime = mime
                .and_then(|m| m.parse().ok())
                .filter(|m: &mime::Mime| m.type_() == mime::IMAGE)
                .unwrap_or(mime::IMAGE_GIF);
            let dims = imagesize::blob_size(&bytes).ok();
            let info = media::attachment_info(&mime, bytes.len(), dims);
            let source = AttachmentSource::Data {
                bytes,
                filename: gif_filename(&title),
            };
            media::send(
                &timeline,
                source,
                mime,
                info,
                media::SendOptions::new(reply_to.as_deref(), None),
            )
            .await?;
        }
        GifSendMode::Link => {
            let message = MessageType::text_plain(url.clone());
            match reply_to {
                Some(event_id) => {
                    let event_id = EventId::parse(&event_id).map_err(|e| e.to_string())?;
                    let content = RoomMessageEventContentWithoutRelation::new(message);
                    timeline
                        .send_reply(content, event_id)
                        .await
                        .map_err(|e| e.to_string())?;
                }
                None => {
                    timeline
                        .send(RoomMessageEventContent::new(message).into())
                        .await
                        .map_err(|e| e.to_string())?;
                }
            }
        }
    }

    if provider == GifProvider::Klipy
        && let Some(key) = settings::api_key(provider)
    {
        tauri::async_runtime::spawn(async move {
            klipy_share(&key, &id, &settings.klipy_customer_id).await;
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_giphy_items() {
        let body = serde_json::json!({
            "data": [{
                "id": "abc",
                "title": "Hello GIF",
                "images": {
                    "fixed_width": { "url": "https://media.giphy.com/a/200w.gif", "width": "200", "height": "150", "webp": "https://media.giphy.com/a/200w.webp" },
                    "original": { "url": "https://media.giphy.com/a/giphy.gif", "width": "480", "height": "360", "size": "99999999" },
                    "downsized_medium": { "url": "https://media.giphy.com/a/med.gif", "width": "480", "height": "360", "size": "3000000" }
                }
            }],
            "pagination": { "count": 1, "offset": 0, "total_count": 10 }
        });
        let gifs = parse_giphy(&body);
        assert_eq!(gifs.len(), 1);
        assert_eq!(gifs[0].preview.url, "https://media.giphy.com/a/200w.webp");
        assert_eq!(gifs[0].preview.width, Some(200));
        // The original is too big: the medium rendition is sent instead.
        assert_eq!(gifs[0].full.url, "https://media.giphy.com/a/med.gif");
    }

    #[test]
    fn parses_klipy_items() {
        let r = |name: &str, size: u64| serde_json::json!({ "url": format!("https://static.klipy.com/{name}"), "width": 498, "height": 498, "size": size });
        let body = serde_json::json!({
            "result": true,
            "data": {
                "data": [{
                    "id": 1, "slug": "hello-hi-662", "title": "Hello", "type": "gif",
                    "file": {
                        "hd": { "gif": r("hd.gif", 4_000_000) },
                        "sm": { "gif": r("sm.gif", 300_000), "webp": r("sm.webp", 80_000) }
                    }
                }],
                "has_next": true
            }
        });
        let gifs = parse_klipy(&body);
        assert_eq!(gifs[0].id, "hello-hi-662");
        assert_eq!(gifs[0].preview.url, "https://static.klipy.com/sm.webp");
        assert_eq!(gifs[0].full.url, "https://static.klipy.com/hd.gif");
    }

    #[test]
    fn parses_giphy_categories() {
        let body = serde_json::json!({ "data": [
            { "name": "actions", "name_encoded": "actions", "subcategories": [], "gif": { "images": {
                "fixed_width": { "url": "https://media.giphy.com/a/200w.gif", "webp": "https://media.giphy.com/a/200w.webp" }
            } } },
            { "name": "tv & movies", "name_encoded": "tv-movies" },
            { "name": "" }
        ] });
        let categories = parse_giphy_categories(&body);
        assert_eq!(categories.len(), 2);
        assert_eq!(
            categories[0].preview_url.as_deref(),
            Some("https://media.giphy.com/a/200w.webp")
        );
        // Searched by its name as people read it, and shown even without a picture.
        assert_eq!(categories[1].query, "tv & movies");
        assert_eq!(categories[1].preview_url, None);
    }

    #[test]
    fn parses_klipy_categories() {
        let body = serde_json::json!({ "result": true, "data": { "locale": "en_US", "categories": [
            { "category": "high five", "query": "high five gif", "preview_url": "https://static.klipy.com/ii/a.gif" },
            { "category": "aww" }
        ] } });
        let categories = parse_klipy_categories(&body);
        assert_eq!(categories[0].name, "high five");
        assert_eq!(categories[0].query, "high five gif");
        assert_eq!(
            categories[0].preview_url.as_deref(),
            Some("https://static.klipy.com/ii/a.gif")
        );
        assert_eq!(categories[1].query, "aww");
    }

    #[test]
    fn only_provider_hosts_are_fetched() {
        assert!(is_provider_media(
            "https://media2.giphy.com/media/x/giphy.gif?cid=1"
        ));
        assert!(is_provider_media("https://static.klipy.com/ii/a.gif"));
        assert!(!is_provider_media("http://media.giphy.com/x.gif"));
        assert!(!is_provider_media("https://evilgiphy.com/x.gif"));
        assert!(!is_provider_media("https://127.0.0.1/x.gif"));
    }

    #[test]
    fn makes_safe_gif_names() {
        assert_eq!(gif_filename("Hello / World?"), "Hello _ World_.gif");
        assert_eq!(gif_filename(""), "gif.gif");
    }
}
