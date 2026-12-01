mod auth;
mod crypto;
mod diff;
mod membership;
mod rooms;
mod session;

#[cfg(test)]
mod tests {
    use crate::auth::check_homeserver;

    /// Hits the real matrix.org server: run with `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore = "needs network"]
    async fn check_matrix_org() {
        let info = check_homeserver("matrix.org".into()).await.unwrap();
        println!("{}", serde_json::to_string_pretty(&info).unwrap());
        assert!(info.homeserver.starts_with("https://"));
    }

    /// Registers the app with matrix.org's OAuth server and builds the sign-in
    /// URL, without opening it. Run with `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore = "needs network"]
    async fn oauth_url_matrix_org() {
        let client = matrix_sdk::Client::builder()
            .server_name_or_homeserver_url("matrix.org")
            .build()
            .await
            .unwrap();
        let redirect = matrix_sdk::reqwest::Url::parse("http://127.0.0.1:12345/").unwrap();
        let registration = crate::auth::client_metadata(redirect.clone()).unwrap();
        let data = client
            .oauth()
            .login(redirect, None, Some(registration), None)
            .build()
            .await
            .unwrap();
        println!("sign-in URL host: {:?}", data.url.host_str());
        assert!(data.url.as_str().starts_with("https://"));
    }
}

/// Default log level `info`, minus the per-event "unable to decrypt" warnings
/// that flood the terminal until key backup is set up. `RUST_LOG` overrides.
fn init_logging() {
    use tracing_subscriber::EnvFilter;
    const DEFAULT_FILTER: &str =
        "info,matrix_sdk_crypto::machine=error,matrix_sdk::event_cache::redecryptor=error";
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(DEFAULT_FILTER));
    tracing_subscriber::fmt().with_env_filter(filter).init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_logging();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(auth::AppState::default())
        .manage(rooms::ChatState::default())
        .manage(crypto::CryptoState::default())
        .invoke_handler(tauri::generate_handler![
            auth::check_homeserver,
            auth::login_password,
            auth::login_oauth,
            auth::restore_session,
            auth::logout,
            rooms::start_sync,
            rooms::open_room,
            rooms::paginate_back,
            rooms::send_message,
            rooms::mark_read,
            crypto::start_encryption,
            crypto::verify_this_device,
            crypto::accept_verification,
            crypto::start_emoji_verification,
            crypto::confirm_verification,
            crypto::reject_verification,
            crypto::cancel_verification,
            crypto::recover_with_key,
            crypto::setup_recovery,
            membership::invite_details,
            membership::accept_invite,
            membership::decline_invite,
            membership::invite_user,
            membership::leave_room,
            membership::join_room,
            membership::search_public_rooms,
            membership::start_dm,
            membership::create_room,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
