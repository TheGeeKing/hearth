//! The signed-in account itself: its public name and picture, its password, and
//! the people it ignores.

use matrix_sdk::{
    AuthSession, Client, HttpError,
    config::RequestConfig,
    ruma::{
        UserId,
        api::{
            client::{
                account::change_password,
                discovery::get_authorization_server_metadata::v1::AccountManagementActionData,
                uiaa::{AuthData, AuthType, MatrixUserIdentifier, Password, UserIdentifier},
            },
            error::ErrorKind,
        },
        events::{
            ignored_user_list::{IgnoredUser, IgnoredUserListEventContent},
            room::MediaSource,
        },
    },
};
use mime::Mime;
use percent_encoding::percent_decode_str;
use serde::Serialize;
use tauri::{State, ipc::InvokeBody};
use tokio::sync::Mutex;

use crate::auth::AppState;

type CmdResult<T> = Result<T, String>;

const MAX_AVATAR_BYTES: usize = 10 * 1024 * 1024;
/// What homeservers commonly accept (Synapse stops at 256).
const MAX_NAME_CHARS: usize = 255;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

async fn current_client(auth: &AppState) -> CmdResult<Client> {
    auth.client
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Not signed in".to_owned())
}

/// What the homeserver lets the user change about their account.
#[derive(Serialize)]
pub struct OwnAccount {
    can_change_name: bool,
    can_change_avatar: bool,
    can_change_password: bool,
    /// The account signs in with OAuth: its password and sessions are managed
    /// on the provider's web page.
    provider_managed: bool,
    /// Where that page is.
    management_url: Option<String>,
}

#[tauri::command]
pub async fn own_account(auth: State<'_, AppState>) -> CmdResult<OwnAccount> {
    let client = current_client(&auth).await?;
    let capabilities = client.homeserver_capabilities();
    let provider_managed = matches!(client.session(), Some(AuthSession::OAuth(_)));
    let management_url = if provider_managed {
        client
            .oauth()
            .server_metadata()
            .await
            .ok()
            .and_then(|m| {
                m.account_management_url_with_action(AccountManagementActionData::Profile)
            })
            .map(|u| u.to_string())
    } else {
        None
    };
    // A server that doesn't say allows it; one that can't be reached will
    // answer the change itself.
    Ok(OwnAccount {
        can_change_name: capabilities.can_change_displayname().await.unwrap_or(true),
        can_change_avatar: capabilities.can_change_avatar().await.unwrap_or(true),
        can_change_password: !provider_managed
            && capabilities.can_change_password().await.unwrap_or(true),
        provider_managed,
        management_url,
    })
}

/// The name to save: trimmed, and none at all when it is blank.
fn clean_name(name: &str) -> CmdResult<Option<&str>> {
    let name = name.trim();
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "That name is too long ({MAX_NAME_CHARS} characters at most)"
        ));
    }
    Ok(Some(name).filter(|n| !n.is_empty()))
}

/// Change the name everyone sees, or remove it with a blank one. Returns the
/// name as it was saved.
#[tauri::command]
pub async fn set_own_name(auth: State<'_, AppState>, name: String) -> CmdResult<Option<String>> {
    let name = clean_name(&name)?;
    let client = current_client(&auth).await?;
    client.account().set_display_name(name).await.map_err(err)?;
    Ok(name.map(str::to_owned))
}

/// Change the picture everyone sees. The body is the image; the header `x-mime`
/// says its type. Returns the picture as a JSON `MediaSource`, for `media://`.
#[tauri::command]
pub async fn set_own_avatar(
    auth: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CmdResult<String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the picture's bytes".into());
    };
    if bytes.len() > MAX_AVATAR_BYTES {
        return Err("That picture is too large (10 MB at most)".into());
    }
    let mime: Mime = request
        .headers()
        .get("x-mime")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| percent_decode_str(v).decode_utf8_lossy().parse().ok())
        .ok_or("Missing picture type")?;
    if mime.type_() != mime::IMAGE {
        return Err("Your picture must be an image".into());
    }
    let client = current_client(&auth).await?;
    let url = client
        .account()
        .upload_avatar(&mime, bytes.clone())
        .await
        .map_err(err)?;
    serde_json::to_string(&MediaSource::Plain(url)).map_err(err)
}

#[tauri::command]
pub async fn remove_own_avatar(auth: State<'_, AppState>) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    client.account().set_avatar_url(None).await.map_err(err)
}

// ---------------------------------------------------------------------------
// Password
// ---------------------------------------------------------------------------

/// Change the account's password. This session stays signed in and keeps its
/// encryption keys; the others are signed out only when asked to.
///
/// The passwords go to the homeserver and nowhere else: they are not logged,
/// stored, or repeated in an error.
#[tauri::command]
pub async fn change_password(
    auth: State<'_, AppState>,
    current_password: String,
    new_password: String,
    sign_out_others: bool,
) -> CmdResult<()> {
    let client = current_client(&auth).await?;
    replace_password(&client, &current_password, &new_password, sign_out_others).await
}

async fn replace_password(
    client: &Client,
    current: &str,
    new: &str,
    sign_out_others: bool,
) -> CmdResult<()> {
    if current.is_empty() || new.is_empty() {
        return Err("Type your current password and the new one".into());
    }
    if matches!(client.session(), Some(AuthSession::OAuth(_))) {
        return Err("This account's password is managed by its provider".into());
    }
    let user = client.user_id().ok_or("Not signed in")?;
    let send = async |auth: Option<AuthData>| {
        let mut request = change_password::v3::Request::new(new.to_owned());
        // The SDK's own helper always signs the other sessions out.
        request.logout_devices = sign_out_others;
        request.auth = auth;
        client
            .send(request)
            // Sent again after a lost answer, the old password would be refused.
            .with_request_config(RequestConfig::new().disable_retry())
            .await
    };

    let Err(asked) = send(None).await else {
        return Ok(());
    };
    let Some(info) = asked.as_uiaa_response() else {
        return Err(refusal(&asked, &[current, new]));
    };
    if !info
        .flows
        .iter()
        .any(|flow| flow.stages == [AuthType::Password])
    {
        return Err(
            "Your homeserver wants a confirmation Hearth can't give. Change the password on its web page."
                .into(),
        );
    }
    let mut proof = Password::new(
        UserIdentifier::Matrix(MatrixUserIdentifier::new(user.to_string())),
        current.to_owned(),
    );
    proof.session = info.session.clone();
    send(Some(AuthData::Password(proof)))
        .await
        .map(|_| ())
        .map_err(|e| match e.as_uiaa_response() {
            Some(_) => "Your current password is not right".to_owned(),
            None => refusal(&e, &[current, new]),
        })
}

/// Why the homeserver said no, in its own words, unless they repeat a password.
fn refusal(e: &HttpError, secrets: &[&str]) -> String {
    let text = match e.client_api_error_kind() {
        Some(ErrorKind::WeakPassword) => format!("That password is too weak: {e}"),
        _ => e.to_string(),
    };
    if secrets.iter().any(|s| text.contains(s)) {
        return "The homeserver refused to change the password".into();
    }
    text
}

// ---------------------------------------------------------------------------
// Ignored people
// ---------------------------------------------------------------------------

/// Serializes read-modify-write of the ignore list, for every way of changing it.
static IGNORE_LIST: Mutex<()> = Mutex::const_new(());

/// The list as the server has it: the local copy only follows with the next sync.
async fn fetch_ignored(client: &Client) -> CmdResult<IgnoredUserListEventContent> {
    client
        .account()
        .fetch_account_data_static::<IgnoredUserListEventContent>()
        .await
        .map_err(err)?
        .map(|raw| raw.deserialize().map_err(err))
        .transpose()
        .map(|list| list.unwrap_or_else(|| IgnoredUserListEventContent::new(Default::default())))
}

fn user_ids(list: &IgnoredUserListEventContent) -> Vec<String> {
    list.ignored_users.keys().map(|id| id.to_string()).collect()
}

/// Everyone this account ignores.
#[tauri::command]
pub async fn ignored_users(auth: State<'_, AppState>) -> CmdResult<Vec<String>> {
    let client = current_client(&auth).await?;
    Ok(user_ids(&fetch_ignored(&client).await?))
}

/// Show this person's messages again. Returns who is still ignored.
#[tauri::command]
pub async fn stop_ignoring(auth: State<'_, AppState>, user_id: String) -> CmdResult<Vec<String>> {
    let client = current_client(&auth).await?;
    let user_id = <&UserId>::try_from(user_id.trim())
        .map_err(|_| format!("\"{user_id}\" is not a valid user ID"))?;
    change_ignored(&client, user_id, false).await
}

/// Put a person on the ignore list, or take them off it, starting from the list
/// the server has, and one change at a time so none is lost. Returns who is
/// ignored afterwards.
pub(crate) async fn change_ignored(
    client: &Client,
    user_id: &UserId,
    ignore: bool,
) -> CmdResult<Vec<String>> {
    if ignore && client.user_id() == Some(user_id) {
        return Err("You can't ignore yourself".to_owned());
    }
    let _guard = IGNORE_LIST.lock().await;
    let mut list = fetch_ignored(client).await?;
    let changed = if ignore {
        list.ignored_users
            .insert(user_id.to_owned(), IgnoredUser::new())
            .is_none()
    } else {
        list.ignored_users.remove(user_id).is_some()
    };
    let now = user_ids(&list);
    if changed {
        client.account().set_account_data(list).await.map_err(err)?;
    }
    Ok(now)
}

#[cfg(test)]
mod tests {
    use matrix_sdk::{
        ruma::{events::GlobalAccountDataEventType, owned_user_id},
        test_utils::mocks::MatrixMockServer,
    };
    use serde_json::{Value, json};
    use std::sync::Arc;
    use wiremock::{
        Mock, Request, ResponseTemplate,
        matchers::{method, path, path_regex},
    };

    use super::*;

    const OLD: &str = "old-test-password";
    const NEW: &str = "new-test-password";

    /// A homeserver that asks for the current password, as Synapse does.
    async fn password_server(flows: Value) -> MatrixMockServer {
        let server = MatrixMockServer::new().await;
        Mock::given(method("POST"))
            .and(path("/_matrix/client/v3/account/password"))
            .respond_with(move |request: &Request| {
                let body: Value = request.body_json().unwrap();
                let ask = json!({ "session": "s1", "flows": flows, "params": {} });
                if body["auth"].is_null() {
                    return ResponseTemplate::new(401).set_body_json(ask);
                }
                if body["auth"]["password"] != OLD {
                    let mut no = ask;
                    no["errcode"] = "M_FORBIDDEN".into();
                    no["error"] = "Invalid password".into();
                    return ResponseTemplate::new(401).set_body_json(no);
                }
                match body["new_password"].as_str().unwrap() {
                    "short" => ResponseTemplate::new(400).set_body_json(
                        json!({ "errcode": "M_WEAK_PASSWORD", "error": "Use 8 characters" }),
                    ),
                    "echoed" => ResponseTemplate::new(400).set_body_json(
                        json!({ "errcode": "M_UNKNOWN", "error": "bad value echoed" }),
                    ),
                    _ => ResponseTemplate::new(200).set_body_json(json!({})),
                }
            })
            .mount(server.server())
            .await;
        server
    }

    fn password_flow() -> Value {
        json!([{ "stages": ["m.login.password"] }])
    }

    async fn bodies(server: &MatrixMockServer) -> Vec<Value> {
        server
            .server()
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| r.url.path().ends_with("/account/password"))
            .map(|r| r.body_json().unwrap())
            .collect()
    }

    #[tokio::test]
    async fn changing_the_password_keeps_the_other_sessions_unless_asked() {
        let server = password_server(password_flow()).await;
        let client = server.client_builder().build().await;
        let keys = client.encryption().ed25519_key().await;
        assert!(keys.is_some());

        replace_password(&client, OLD, NEW, false).await.unwrap();
        let sent = bodies(&server).await;
        assert_eq!(sent.len(), 2);
        for body in &sent {
            assert_eq!(body["logout_devices"], false);
        }
        assert_eq!(sent[1]["auth"]["session"], "s1");
        assert_eq!(
            sent[1]["auth"]["identifier"]["user"],
            client.user_id().unwrap().as_str()
        );

        // This session goes on as it was, with the same keys.
        assert!(client.session().is_some());
        assert_eq!(client.encryption().ed25519_key().await, keys);

        // Left out means true, as the specification has it.
        replace_password(&client, OLD, NEW, true).await.unwrap();
        let sent = bodies(&server).await;
        assert_ne!(sent[3]["logout_devices"], false);
    }

    #[tokio::test]
    async fn a_refused_password_is_explained_without_repeating_it() {
        let server = password_server(password_flow()).await;
        let client = server.client_builder().build().await;

        let wrong = replace_password(&client, "wrong-one", NEW, false).await;
        assert_eq!(wrong.unwrap_err(), "Your current password is not right");
        let weak = replace_password(&client, OLD, "short", false)
            .await
            .unwrap_err();
        assert!(weak.starts_with("That password is too weak"), "{weak}");
        assert!(weak.contains("Use 8 characters"), "{weak}");
        let echoed = replace_password(&client, OLD, "echoed", false)
            .await
            .unwrap_err();
        assert!(!echoed.contains("echoed"), "{echoed}");
        assert!(replace_password(&client, OLD, "", false).await.is_err());
    }

    #[tokio::test]
    async fn a_confirmation_other_than_the_password_is_not_attempted() {
        let server = password_server(json!([{ "stages": ["m.login.email.identity"] }])).await;
        let client = server.client_builder().build().await;
        let refused = replace_password(&client, OLD, NEW, false).await;
        assert!(refused.unwrap_err().contains("web page"));
        // The current password was never sent.
        assert_eq!(bodies(&server).await.len(), 1);
    }

    #[tokio::test]
    async fn stopping_to_ignore_starts_from_the_servers_list() {
        let server = MatrixMockServer::new().await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap();
        let kind = GlobalAccountDataEventType::IgnoredUserList;
        let (spam, troll) = (owned_user_id!("@spam:x"), owned_user_id!("@troll:x"));
        // Nothing was synced yet: the local copy of the list is empty.
        server
            .mock_get_global_account_data(me, &kind)
            .ok(IgnoredUserListEventContent::users([
                spam.clone(),
                troll.clone(),
            ]))
            .mount()
            .await;
        server
            .mock_set_global_account_data(me, &kind)
            .expect_account_data(IgnoredUserListEventContent::users([troll]))
            .ok()
            .expect(1)
            .mount()
            .await;
        assert_eq!(
            change_ignored(&client, &spam, false).await.unwrap(),
            ["@troll:x"]
        );
        // Someone who isn't on the list changes nothing.
        let nobody = owned_user_id!("@nobody:x");
        assert_eq!(
            change_ignored(&client, &nobody, false).await.unwrap().len(),
            2
        );
    }

    /// A homeserver that keeps the ignore list, and is slow to give it.
    async fn ignore_server(
        start: &[&str],
    ) -> (MatrixMockServer, Arc<std::sync::Mutex<Vec<String>>>) {
        let server = MatrixMockServer::new().await;
        let stored = Arc::new(std::sync::Mutex::new(
            start.iter().map(|id| (*id).to_owned()).collect::<Vec<_>>(),
        ));
        let on_get = stored.clone();
        Mock::given(method("GET"))
            .and(path_regex(r"/account_data/m\.ignored_user_list$"))
            .respond_with(move |_: &Request| {
                let users: serde_json::Map<String, Value> = on_get
                    .lock()
                    .unwrap()
                    .iter()
                    .map(|id| (id.clone(), json!({})))
                    .collect();
                ResponseTemplate::new(200)
                    .set_body_json(json!({ "ignored_users": users }))
                    .set_delay(std::time::Duration::from_millis(50))
            })
            .mount(server.server())
            .await;
        let on_put = stored.clone();
        Mock::given(method("PUT"))
            .and(path_regex(r"/account_data/m\.ignored_user_list$"))
            .respond_with(move |request: &Request| {
                let body: Value = request.body_json().unwrap();
                *on_put.lock().unwrap() = body["ignored_users"]
                    .as_object()
                    .unwrap()
                    .keys()
                    .cloned()
                    .collect();
                ResponseTemplate::new(200).set_body_json(json!({}))
            })
            .mount(server.server())
            .await;
        (server, stored)
    }

    #[tokio::test]
    async fn ignoring_keeps_who_was_ignored_on_another_device() {
        let (server, stored) = ignore_server(&["@spam:x"]).await;
        // This device has not synced: its own copy of the list is empty.
        let client = server.client_builder().build().await;
        let troll = owned_user_id!("@troll:x");
        let now = change_ignored(&client, &troll, true).await.unwrap();
        assert_eq!(now, ["@spam:x", "@troll:x"]);
        assert_eq!(*stored.lock().unwrap(), ["@spam:x", "@troll:x"]);
        // Already there: nothing to send.
        let puts = |r: &Request| r.method.as_str() == "PUT";
        let before = server
            .server()
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| puts(r))
            .count();
        change_ignored(&client, &troll, true).await.unwrap();
        let after = server
            .server()
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| puts(r))
            .count();
        assert_eq!(before, after);
    }

    #[tokio::test]
    async fn two_changes_at_the_same_time_both_stay() {
        let (server, stored) = ignore_server(&[]).await;
        let client = server.client_builder().build().await;
        let (a, b) = (owned_user_id!("@a:x"), owned_user_id!("@b:x"));
        let (first, second) = tokio::join!(
            change_ignored(&client, &a, true),
            change_ignored(&client, &b, true)
        );
        first.unwrap();
        second.unwrap();
        let mut list = stored.lock().unwrap().clone();
        list.sort();
        assert_eq!(list, ["@a:x", "@b:x"]);
        change_ignored(&client, &a, false).await.unwrap();
        assert_eq!(*stored.lock().unwrap(), ["@b:x"]);
    }

    #[tokio::test]
    async fn you_cannot_ignore_yourself() {
        let (server, stored) = ignore_server(&[]).await;
        let client = server.client_builder().build().await;
        let me = client.user_id().unwrap().to_owned();
        assert!(change_ignored(&client, &me, true).await.is_err());
        assert!(stored.lock().unwrap().is_empty());
    }

    #[test]
    fn names_are_trimmed_and_a_blank_one_removes_the_name() {
        assert_eq!(clean_name("  Alex "), Ok(Some("Alex")));
        assert_eq!(clean_name("   "), Ok(None));
        assert!(clean_name(&"é".repeat(255)).is_ok());
        assert!(clean_name(&"é".repeat(256)).is_err());
    }
}
