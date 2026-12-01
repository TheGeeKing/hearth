mod auth;
mod diff;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt::init();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(auth::AppState::default())
        .manage(rooms::ChatState::default())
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
