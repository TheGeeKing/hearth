mod account;
#[cfg(target_os = "android")]
mod android_bridge;
mod auth;
mod background;
mod calls;
mod crypto;
mod devices;
mod diff;
#[cfg(feature = "e2e")]
mod e2e;
mod focused;
mod gifs;
mod key_backup;
mod knocking;
mod links;
#[cfg(target_os = "linux")]
mod linux_webview;
mod live_location;
mod locations;
mod maths;
mod media;
mod membership;
mod notifications;
mod pack_store;
mod people;
mod polls;
mod presence;
mod previews;
mod private_data;
mod profile;
mod push;
mod push_settings;
mod raw_body;
mod receipts;
mod relogin;
mod retry;
mod room_aliases;
mod room_menu;
mod room_names;
mod room_permissions;
mod room_preview;
mod room_settings;
mod room_state;
mod room_upgrade;
mod rooms;
mod search;
mod search_index;
mod secrets;
mod session;
mod settings;
mod spaces;
mod spoilers;
mod stickers;
mod threads;
mod timeline_view;
#[cfg(desktop)]
mod tray;
#[cfg(mobile)]
#[path = "tray_mobile.rs"]
mod tray;
mod updates;
mod vault;
mod webview_memory;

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

#[cfg(all(feature = "e2e", not(debug_assertions)))]
compile_error!("the e2e feature is for debug builds only");

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_logging();

    // The e2e build moves the app into its own folders before anything uses them.
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    #[cfg(feature = "e2e")]
    e2e::isolate(&mut context);

    let builder = tauri::Builder::default();
    // Must be registered first so a second launch exits before doing anything else.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        tray::show_main_window(app);
    }));
    // Serves the Element Call web app, which runs in the call frame. Windows
    // uses a virtual host instead (see `calls`).
    #[cfg(not(windows))]
    let builder = builder.register_uri_scheme_protocol("ecall", |ctx, request| {
        calls::serve(ctx.app_handle(), &request)
    });
    #[cfg(feature = "e2e")]
    let builder = builder.plugin(e2e::plugin());
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init());
    // Has no Android support: see `updates` for how phones do it.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .setup(|app| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                android_bridge::init_tls();
                secrets::init(app.path().app_data_dir()?.join("secrets"));
            }
            tray::init(app.handle())?;
            #[cfg(feature = "e2e")]
            {
                tauri::Manager::manage(app, e2e::Shown::default());
                e2e::keep_off_screen(app.handle());
            }
            notifications::on_click(app.handle());
            media::clear_opened_files(app.handle());
            #[cfg(windows)]
            calls::init(app.handle());
            #[cfg(target_os = "linux")]
            linux_webview::init(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            media::on_window_event(window, event);
            webview_memory::on_window_event(window, event);
            tray::on_window_event(window, event);
            #[cfg(feature = "e2e")]
            e2e::on_window_event(window, event);
        })
        // Serves Matrix media (decrypting it if needed) to <img> and friends.
        .register_asynchronous_uri_scheme_protocol("media", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(media::serve(app, request).await);
            });
        })
        .manage(calls::CallState::default())
        .manage(media::DroppedFiles::default())
        .manage(auth::AppState::default())
        .manage(rooms::ChatState::default())
        .manage(notifications::PendingOpen::default())
        .manage(spaces::SpaceHomes::default())
        .manage(search_index::SearchState::default())
        .manage(crypto::CryptoState::default())
        .manage(profile::NotesLock::default())
        .invoke_handler(tauri::generate_handler![
            calls::start_call,
            calls::call_from_widget,
            calls::stop_call,
            #[cfg(feature = "e2e")]
            e2e::e2e_popups,
            #[cfg(feature = "e2e")]
            e2e::e2e_click_popup,
            #[cfg(feature = "e2e")]
            e2e::e2e_quit,
            #[cfg(feature = "e2e")]
            e2e::e2e_window,
            #[cfg(feature = "e2e")]
            retry::e2e_send_queue_enabled,
            #[cfg(feature = "e2e")]
            e2e::e2e_to_screen,
            #[cfg(feature = "e2e")]
            e2e::e2e_off_screen,
            #[cfg(feature = "e2e")]
            e2e::e2e_problem,
            auth::check_homeserver,
            auth::login_password,
            auth::login_oauth,
            relogin::sign_in_again_password,
            relogin::sign_in_again_oauth,
            private_data::load_private_data,
            private_data::save_private_data,
            auth::restore_session,
            auth::logout,
            auth::list_accounts,
            auth::switch_account,
            rooms::start_sync,
            rooms::open_room,
            rooms::paginate_back,
            rooms::open_thread,
            rooms::close_thread,
            focused::open_focused,
            focused::paginate_focused,
            focused::close_focused,
            rooms::send_message,
            profile::list_room_members,
            profile::list_room_people,
            rooms::mark_read,
            rooms::typing_notice,
            locations::read_coordinates,
            locations::send_location,
            live_location::live_share_status,
            live_location::start_live_share,
            live_location::send_live_position,
            live_location::stop_live_share,
            // Own account and privacy
            account::own_account,
            account::set_own_name,
            account::set_own_avatar,
            account::remove_own_avatar,
            account::change_password,
            account::ignored_users,
            account::stop_ignoring,
            settings::set_private_receipts,
            devices::list_devices,
            devices::rename_device,
            devices::sign_out_devices,
            devices::verify_device,
            polls::create_poll,
            polls::vote_poll,
            polls::end_poll,
            search_index::start_search_index,
            search_index::search_messages,
            search_index::search_status,
            room_settings::room_settings,
            room_settings::update_room_settings,
            room_settings::set_room_avatar,
            room_settings::remove_room_avatar,
            room_settings::room_access,
            room_settings::set_room_join_rule,
            room_settings::set_room_history,
            room_settings::encrypt_room,
            room_settings::room_listing,
            room_settings::set_room_listing,
            rooms::set_room_unread,
            rooms::set_room_tag,
            rooms::retry_decryption,
            rooms::event_source,
            presence::user_presence,
            knocking::knock_room,
            knocking::knock_requests,
            knocking::answer_knock,
            knocking::cancel_knock,
            notifications::take_open_request,
            notifications::room_reachable,
            rooms::mark_unread_from,
            rooms::edit_message,
            rooms::delete_message,
            retry::retry_send,
            rooms::room_permissions,
            rooms::report_message,
            rooms::forward_message,
            rooms::pinned_events,
            rooms::pinned_messages,
            rooms::set_pinned,
            rooms::toggle_reaction,
            media::save_media,
            media::open_media,
            previews::link_preview,
            media::send_files,
            media::send_file_bytes,
            media::send_saved_gif,
            crypto::start_encryption,
            crypto::verify_this_device,
            crypto::verify_user,
            crypto::accept_verification,
            crypto::start_emoji_verification,
            crypto::confirm_verification,
            crypto::reject_verification,
            crypto::cancel_verification,
            crypto::recover_with_key,
            crypto::setup_recovery,
            key_backup::key_backup_status,
            key_backup::enable_key_backup,
            key_backup::reset_recovery_key,
            key_backup::turn_off_recovery,
            push_settings::push_settings,
            push_settings::set_push_switch,
            push_settings::set_push_default,
            push_settings::add_push_keyword,
            push_settings::remove_push_keyword,
            push_settings::room_push_mode,
            push_settings::set_room_push_mode,
            room_aliases::room_aliases,
            room_aliases::add_room_alias,
            room_aliases::set_main_alias,
            room_aliases::remove_room_alias,
            room_permissions::room_requirements,
            room_permissions::update_room_permissions,
            room_menu::room_menu_info,
            room_menu::set_room_direct,
            room_menu::set_space_child,
            room_menu::leave_info,
            // --- Spaces ---
            spaces::space_home,
            spaces::join_space_child,
            spaces::knock_space_child,
            spaces::remove_space_child,
            spaces::create_space,
            spaces::leave_space_preview,
            spaces::leave_space,
            room_permissions::ranked_members,
            room_permissions::set_member_rank,
            room_upgrade::room_upgrade_info,
            room_upgrade::upgrade_room,
            membership::invite_details,
            membership::accept_invite,
            membership::decline_invite,
            // --- People picker ---
            people::search_people,
            people::known_people,
            people::invite_candidates,
            people::invite_users,
            links::room_link,
            links::message_link,
            room_preview::room_preview,
            membership::leave_room,
            membership::join_room,
            membership::search_public_rooms,
            membership::start_dm,
            membership::create_room,
            membership::user_permissions,
            membership::set_user_rank,
            membership::kick_user,
            membership::ban_user,
            membership::unban_user,
            membership::cancel_invitation,
            membership::list_banned,
            membership::remove_recent_messages,
            membership::set_user_ignored,
            settings::get_settings,
            settings::update_settings,
            settings::set_gif_key,
            settings::update_desktop_settings,
            settings::get_muted_rooms,
            settings::set_room_mute,
            settings::get_muted_users,
            settings::set_user_muted,
            tray::set_tray_unread,
            updates::can_self_update,
            updates::check_apk_update,
            updates::install_apk_update,
            push::push_status,
            push::enable_push,
            push::disable_push,
            gifs::search_gifs,
            gifs::gif_categories,
            gifs::send_gif,
            stickers::sticker_packs,
            stickers::send_sticker,
            pack_store::browse_pack_store,
            pack_store::get_pack_spaces,
            pack_store::join_pack_space,
            pack_store::search_pack_directory,
            pack_store::set_pack_spaces,
            pack_store::preview_pack,
            pack_store::add_pack,
            pack_store::remove_pack,
            profile::get_user_profile,
            profile::member_names,
            profile::get_user_notes,
            profile::set_user_note,
        ])
        .run(context)
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use crate::auth::check_homeserver;

    #[test]
    fn only_secure_homeservers_are_accepted() {
        use crate::auth::{ensure_secure, ensure_secure_input};
        let url = |s: &str| matrix_sdk::reqwest::Url::parse(s).unwrap();
        assert!(ensure_secure(&url("https://matrix.example.org")).is_ok());
        assert!(ensure_secure(&url("http://localhost:8008")).is_ok());
        assert!(ensure_secure(&url("http://127.0.0.1:8008")).is_ok());
        assert!(ensure_secure(&url("http://[::1]:8008")).is_ok());
        assert!(ensure_secure(&url("http://matrix.example.org")).is_err());
        assert!(ensure_secure(&url("http://localhost.evil.com")).is_err());
        assert!(ensure_secure_input("matrix.org").is_ok());
        assert!(ensure_secure_input(" https://matrix.org ").is_ok());
        assert!(ensure_secure_input("http://matrix.org").is_err());
        assert!(ensure_secure_input("ftp://matrix.org").is_err());
    }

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
