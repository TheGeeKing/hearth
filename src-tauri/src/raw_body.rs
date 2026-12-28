//! The bytes of a file the frontend sends as the body of a command.
//!
//! On desktop they arrive raw. Android's webview does not let Tauri read a
//! request's body, so everything goes through JSON there: the frontend sends
//! `{ "base64": "..." }` instead (`fileBody` in src/lib/api.ts). Tauri also falls
//! back to JSON on desktop when its own protocol fails, as an array of numbers.

use std::borrow::Cow;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use tauri::ipc::InvokeBody;

/// The bytes in `body`, or `None` when it holds no file.
pub fn file_bytes(body: &InvokeBody) -> Option<Cow<'_, [u8]>> {
    match body {
        InvokeBody::Raw(bytes) => Some(Cow::Borrowed(bytes)),
        InvokeBody::Json(value) => match value.get("base64") {
            Some(text) => STANDARD.decode(text.as_str()?).ok().map(Cow::Owned),
            None => Vec::<u8>::deserialize(value).ok().map(Cow::Owned),
        },
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn bytes(body: InvokeBody) -> Option<Vec<u8>> {
        file_bytes(&body).map(Cow::into_owned)
    }

    #[test]
    fn reads_a_file_however_it_travelled() {
        let file = vec![0, 255, 137, 80];
        assert_eq!(bytes(InvokeBody::Raw(file.clone())), Some(file.clone()));
        assert_eq!(
            bytes(InvokeBody::Json(json!({ "base64": "AP+JUA==" }))),
            Some(file.clone())
        );
        assert_eq!(
            bytes(InvokeBody::Json(json!([0, 255, 137, 80]))),
            Some(file)
        );
    }

    #[test]
    fn refuses_a_body_without_a_file() {
        for body in [
            json!({}),
            json!(null),
            json!([256]),
            json!({ "base64": 1 }),
            json!({ "base64": "not base64!" }),
        ] {
            assert_eq!(bytes(InvokeBody::Json(body)), None);
        }
    }
}
