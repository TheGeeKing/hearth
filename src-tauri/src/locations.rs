//! Sharing a place: sending a location message, reading the places in the
//! timeline, and turning what a person types or pastes (coordinates, a map
//! link) into a point.

use matrix_sdk::ruma::events::{
    AnyMessageLikeEventContent,
    room::message::{LocationMessageEventContent, MessageType, RoomMessageEventContent},
};
use serde::Serialize;
use tauri::State;

use crate::rooms::{ChatState, timeline_in};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// A place on Earth.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct GeoPoint {
    pub lat: f64,
    pub lon: f64,
    /// Metres, when the sender said how sure the position is.
    pub accuracy: Option<f64>,
}

pub(crate) fn point(lat: f64, lon: f64, accuracy: Option<f64>) -> Option<GeoPoint> {
    ((-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon)).then_some(GeoPoint {
        lat,
        lon,
        accuracy: accuracy.filter(|a| a.is_finite() && *a >= 0.0),
    })
}

/// `geo:48.8566,2.3522;u=20` (RFC 5870): the point, and its uncertainty.
pub fn parse_geo_uri(uri: &str) -> Option<GeoPoint> {
    let rest = uri.trim().strip_prefix("geo:")?;
    let mut parts = rest.split(';');
    let mut coords = parts.next()?.split(',');
    let lat = coords.next()?.trim().parse().ok()?;
    let lon = coords.next()?.trim().parse().ok()?;
    let accuracy = parts
        .find_map(|p| p.trim().strip_prefix("u="))
        .and_then(|u| u.parse().ok());
    point(lat, lon, accuracy)
}

fn number(s: &str) -> Option<f64> {
    s.trim().parse().ok()
}

/// The value of `key=` in a URL's query or fragment.
fn param<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let at = text.find(&format!("{key}="))? + key.len() + 1;
    let rest = &text[at..];
    Some(rest.split(['&', '#', ' ']).next().unwrap_or(rest))
}

/// A point from what was typed or pasted: `48.8566, 2.3522`, a `geo:` URI, or
/// a link from OpenStreetMap or Google Maps.
pub fn parse_coordinates(text: &str) -> Option<GeoPoint> {
    let text = text.trim();
    if let Some(p) = parse_geo_uri(text) {
        return Some(p);
    }
    // OpenStreetMap: ?mlat=..&mlon=.. , or #map=zoom/lat/lon
    if let (Some(lat), Some(lon)) = (
        param(text, "mlat").and_then(number),
        param(text, "mlon").and_then(number),
    ) {
        return point(lat, lon, None);
    }
    if let Some(at) = text.find("#map=") {
        let mut it = text[at + 5..].split('/');
        let _zoom = it.next()?;
        let lat = number(it.next()?)?;
        let lon = number(it.next()?.split(['&', ' ']).next()?)?;
        return point(lat, lon, None);
    }
    // Google Maps: ...!3d<lat>!4d<lon> , @<lat>,<lon>,zoom , ?q= / ?ll= <lat>,<lon>
    if let (Some(a), Some(b)) = (text.find("!3d"), text.find("!4d")) {
        let lat = number(text[a + 3..].split('!').next()?)?;
        let lon = number(text[b + 3..].split(['!', '?', '&']).next()?)?;
        return point(lat, lon, None);
    }
    if let Some(at) = text.find('@') {
        let mut it = text[at + 1..].split(',');
        if let (Some(lat), Some(lon)) = (it.next().and_then(number), it.next().and_then(number)) {
            return point(lat, lon, None);
        }
    }
    for key in ["ll", "q"] {
        if let Some(v) = param(text, key) {
            let mut it = v.split(',');
            if let (Some(lat), Some(lon)) = (it.next().and_then(number), it.next().and_then(number))
            {
                return point(lat, lon, None);
            }
        }
    }
    // Plain "lat, lon" or "lat lon", and nothing else.
    let plain: Vec<&str> = text
        .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .collect();
    if let [lat, lon] = plain.as_slice() {
        return point(number(lat)?, number(lon)?, None);
    }
    None
}

/// The location of a location message, when its geo URI is readable.
pub fn location_of(msgtype: &MessageType) -> Option<GeoPoint> {
    match msgtype {
        MessageType::Location(l) => parse_geo_uri(&l.geo_uri),
        _ => None,
    }
}

/// `48.8566` rather than `48.856600`.
fn trimmed(v: f64) -> String {
    let s = format!("{v:.6}");
    s.trim_end_matches('0').trim_end_matches('.').to_owned()
}

/// What clients that can't show a map see.
fn fallback_body(label: &str, lat: f64, lon: f64) -> String {
    let coords = format!("{}, {}", trimmed(lat), trimmed(lon));
    match label.trim() {
        "" => format!("Location: {coords}"),
        l => format!("{l} ({coords})"),
    }
}

#[tauri::command]
pub fn read_coordinates(text: String) -> Option<GeoPoint> {
    parse_coordinates(&text)
}

/// Send a place to the room: our position, or any point the person picked.
#[tauri::command]
pub async fn send_location(
    chat: State<'_, ChatState>,
    room_id: String,
    lat: f64,
    lon: f64,
    accuracy: Option<f64>,
    label: Option<String>,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let p = point(lat, lon, accuracy).ok_or("Those coordinates are not on Earth")?;
    let mut geo_uri = format!("geo:{},{}", trimmed(p.lat), trimmed(p.lon));
    if let Some(u) = p.accuracy {
        geo_uri.push_str(&format!(";u={}", u.round()));
    }
    let body = fallback_body(label.as_deref().unwrap_or(""), p.lat, p.lon);
    let content = RoomMessageEventContent::new(MessageType::Location(
        LocationMessageEventContent::new(body, geo_uri),
    ));
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    timeline
        .send(AnyMessageLikeEventContent::RoomMessage(content))
        .await
        .map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(lat: f64, lon: f64) -> Option<GeoPoint> {
        Some(GeoPoint {
            lat,
            lon,
            accuracy: None,
        })
    }

    #[test]
    fn reads_geo_uris() {
        assert_eq!(
            parse_geo_uri("geo:48.8566,2.3522;u=20"),
            Some(GeoPoint {
                lat: 48.8566,
                lon: 2.3522,
                accuracy: Some(20.0)
            })
        );
        assert_eq!(parse_geo_uri("geo:-33.9,151.2"), p(-33.9, 151.2));
        assert_eq!(parse_geo_uri("geo:91,0"), None);
        assert_eq!(parse_geo_uri("https://x.org"), None);
    }

    #[test]
    fn reads_typed_coordinates() {
        assert_eq!(parse_coordinates("48.8566, 2.3522"), p(48.8566, 2.3522));
        assert_eq!(parse_coordinates("  -33.86 151.21 "), p(-33.86, 151.21));
        assert_eq!(parse_coordinates("48.8566;2.3522"), p(48.8566, 2.3522));
        assert_eq!(parse_coordinates("hello"), None);
        assert_eq!(parse_coordinates("1, 2, 3"), None);
        assert_eq!(parse_coordinates("200, 10"), None);
    }

    #[test]
    fn reads_map_links() {
        assert_eq!(
            parse_coordinates(
                "https://www.openstreetmap.org/?mlat=48.8566&mlon=2.3522#map=16/48.8566/2.3522"
            ),
            p(48.8566, 2.3522)
        );
        assert_eq!(
            parse_coordinates("https://www.openstreetmap.org/#map=17/51.5007/-0.1246"),
            p(51.5007, -0.1246)
        );
        assert_eq!(
            parse_coordinates("https://www.google.com/maps/@48.8584,2.2945,17z"),
            p(48.8584, 2.2945)
        );
        assert_eq!(
            parse_coordinates(
                "https://www.google.com/maps/place/Eiffel/data=!3d48.8584!4d2.2945?x=1"
            ),
            p(48.8584, 2.2945)
        );
        assert_eq!(
            parse_coordinates("https://maps.google.com/?q=48.8584,2.2945"),
            p(48.8584, 2.2945)
        );
    }

    #[test]
    fn writes_readable_fallbacks() {
        assert_eq!(
            fallback_body("", 48.8566, 2.3522),
            "Location: 48.8566, 2.3522"
        );
        assert_eq!(
            fallback_body("The office", 48.8566, 2.3522),
            "The office (48.8566, 2.3522)"
        );
        assert_eq!(trimmed(10.0), "10");
    }
}
