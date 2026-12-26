//! Whether this install can replace itself with an update, and the Android
//! side of doing so.
//!
//! Desktop builds use Tauri's updater. It has no Android support, so there the
//! app reads the same release feed, downloads the new APK and hands it to the
//! system's installer. The installer asks the user, and refuses an APK that is
//! older or not signed with the key of the installed one.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use matrix_sdk::reqwest;
use semver::Version;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

type CmdResult<T> = Result<T, String>;

const RELEASES: &str = "https://github.com/TheGeeKing/hearth/releases";

/// The CPU name in this build's APK file name, as release.yml writes it.
/// `None` where no APK is published, which includes every desktop.
const APK_ARCH: Option<&str> = if !cfg!(target_os = "android") {
    None
} else if cfg!(target_arch = "aarch64") {
    Some("arm64")
} else if cfg!(target_arch = "x86_64") {
    Some("x86_64")
} else {
    None
};

/// Tauri's updater can only replace an AppImage on Linux. A `.deb` or `.rpm`
/// is owned by the package manager, so those installs are told to use it.
/// AppImages set `APPIMAGE`; other desktops always self-update. Android has its
/// own way, see [`check_apk_update`].
#[tauri::command]
pub fn can_self_update() -> bool {
    cfg!(desktop) && (!cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some())
}

/// The part of the release feed (`latest.json`) that is not about one platform.
#[derive(Deserialize)]
struct Feed {
    version: Version,
}

fn http() -> CmdResult<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        // Per read, not in total: an APK takes a while on a slow connection.
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

async fn latest_version(http: &reqwest::Client, feed: &str) -> CmdResult<Version> {
    let feed: Feed = http
        .get(feed)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    Ok(feed.version)
}

fn apk_name(version: &Version, arch: &str) -> String {
    format!("Hearth_{version}_android_{arch}.apk")
}

/// Android's FileProvider only hands out files from the app's cache.
fn apk_dir(app: &AppHandle) -> CmdResult<PathBuf> {
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    Ok(cache.join("hearth-update"))
}

/// The version of a newer APK for this phone, if there is one.
#[tauri::command]
pub async fn check_apk_update(app: AppHandle) -> CmdResult<Option<String>> {
    if APK_ARCH.is_none() {
        return Ok(None);
    }
    let latest =
        latest_version(&http()?, &format!("{RELEASES}/latest/download/latest.json")).await?;
    if latest > app.package_info().version {
        return Ok(Some(latest.to_string()));
    }
    // Up to date: the APK this version was installed from is of no more use.
    let _ = tokio::fs::remove_dir_all(apk_dir(&app)?).await;
    Ok(None)
}

/// Download the APK of `version` and open the system's installer on it. Emits
/// `apk-update-progress` with the percentage downloaded. Returns once the
/// installer is up: Android closes the app if the user goes through with it.
#[tauri::command]
pub async fn install_apk_update(app: AppHandle, version: String) -> CmdResult<()> {
    let arch = APK_ARCH.ok_or("There is no Android package for this device.")?;
    // Parsed, so that only a version ends up in the address and the file name.
    let version = Version::parse(&version).map_err(|e| e.to_string())?;
    let name = apk_name(&version, arch);
    let dir = apk_dir(&app)?;
    let apk = dir.join(&name);
    // Still there when the user backed out of the installer, or had to allow
    // Hearth to install apps first.
    if !tokio::fs::try_exists(&apk).await.unwrap_or(false) {
        let _ = tokio::fs::remove_dir_all(&dir).await;
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| e.to_string())?;
        let url = format!("{RELEASES}/download/hearth-v{version}/{name}");
        download(&http()?, &url, &apk, |percent| {
            let _ = app.emit("apk-update-progress", percent);
        })
        .await?;
    }
    open_installer(&apk)
}

/// Download `url` to `path`, which only exists once the file is complete.
async fn download(
    http: &reqwest::Client,
    url: &str,
    path: &Path,
    mut progress: impl FnMut(u64),
) -> CmdResult<()> {
    let mut response = http
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())?;
    let total = response.content_length().filter(|n| *n > 0);
    let part = path.with_extension("part");
    let mut file = tokio::fs::File::create(&part)
        .await
        .map_err(|e| e.to_string())?;
    let (mut done, mut shown) = (0, None);
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        let percent = total.map(|total| done * 100 / total);
        if percent != shown {
            shown = percent;
            percent.into_iter().for_each(&mut progress);
        }
    }
    file.sync_all().await.map_err(|e| e.to_string())?;
    drop(file);
    tokio::fs::rename(&part, path)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "android")]
fn open_installer(apk: &Path) -> CmdResult<()> {
    crate::android_bridge::view_file(&apk.to_string_lossy()).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn open_installer(_apk: &Path) -> CmdResult<()> {
    Err("Only Android installs an APK.".into())
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};

    use super::*;

    async fn server(route: &str, answer: ResponseTemplate) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(path(route))
            .respond_with(answer)
            .mount(&server)
            .await;
        server
    }

    #[tokio::test]
    async fn reads_the_version_from_the_release_feed() {
        let feed = json!({ "version": "1.20.0", "notes": "", "platforms": {} });
        let server = server(
            "/latest.json",
            ResponseTemplate::new(200).set_body_json(feed),
        )
        .await;
        let latest = latest_version(
            &reqwest::Client::new(),
            &format!("{}/latest.json", server.uri()),
        )
        .await
        .unwrap();
        // By number, not by letter.
        assert!(latest > Version::new(1, 9, 0));
        assert_eq!(
            apk_name(&latest, "arm64"),
            "Hearth_1.20.0_android_arm64.apk"
        );
    }

    #[tokio::test]
    async fn downloads_a_whole_file_or_none() {
        let dir = std::env::temp_dir().join(format!("hearth-update-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let apk = dir.join("a.apk");
        let server = server(
            "/a.apk",
            ResponseTemplate::new(200).set_body_bytes(vec![7; 5000]),
        )
        .await;
        let http = reqwest::Client::new();

        let missing = format!("{}/missing.apk", server.uri());
        assert!(download(&http, &missing, &apk, |_| ()).await.is_err());
        assert!(!apk.exists());

        let mut last = 0;
        download(&http, &format!("{}/a.apk", server.uri()), &apk, |p| {
            last = p
        })
        .await
        .unwrap();
        assert_eq!(last, 100);
        assert_eq!(std::fs::read(&apk).unwrap(), vec![7; 5000]);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
