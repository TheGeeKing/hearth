//! Isolation for end-to-end runs of the real app (`--features e2e`).
//!
//! A test instance must never touch the installed Hearth: it gets its own
//! identifier (so its own single-instance lock), its own app directories and
//! WebView2 profile, its own temporary folder, and a credential store kept in
//! plain files instead of the system keyring. Everything lives under one root
//! folder that the test run creates and deletes.

use std::any::Any;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use keyring::credential::{Credential, CredentialApi, CredentialBuilderApi, CredentialPersistence};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use tauri::{AppHandle, State, utils::config::AppDirectoriesOverride};

use crate::notifications::{self, Popup};

/// Marker file the test run puts in the root. Stops a mistyped path (a home
/// folder, say) from being taken for a test root.
pub const ROOT_MARKER: &str = ".hearth-e2e";

const IDENTIFIER_PREFIX: &str = "io.github.thegeeking.hearth.e2e";

/// The updater must not be able to reach the real release feed: a test run
/// could otherwise install an update over the user's Hearth.
const UPDATER_ENDPOINT: &str = "https://127.0.0.1:9/none.json";

/// Where one test instance lives.
#[derive(Debug, PartialEq, Eq)]
struct Isolation {
    root: PathBuf,
    instance: String,
}

/// Check the environment a test run was started with. Pure, so it can be
/// tested: `temp` is where the process's temporary folder points.
fn read(
    root: Option<OsString>,
    instance: Option<OsString>,
    temp: &Path,
) -> Result<Isolation, String> {
    let root = PathBuf::from(root.ok_or("HEARTH_E2E_ROOT is not set")?);
    let instance = instance
        .ok_or("HEARTH_E2E_INSTANCE is not set")?
        .into_string()
        .map_err(|_| "HEARTH_E2E_INSTANCE is not text")?;
    if instance.is_empty()
        || !instance
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err(format!(
            "HEARTH_E2E_INSTANCE must be lowercase letters, digits and dashes, got {instance:?}"
        ));
    }
    if !root.is_absolute() {
        return Err(format!("HEARTH_E2E_ROOT must be absolute, got {root:?}"));
    }
    if !root.join(ROOT_MARKER).is_file() {
        return Err(format!(
            "HEARTH_E2E_ROOT {root:?} has no {ROOT_MARKER} file: not a test root"
        ));
    }
    // Hearth empties `<temp>/hearth-open` at startup. That is the installed
    // app's folder too unless the temporary folder was moved.
    let (root_real, temp_real) = (
        root.canonicalize().map_err(|e| e.to_string())?,
        temp.canonicalize()
            .map_err(|e| format!("temporary folder {temp:?}: {e}"))?,
    );
    if !temp_real.starts_with(&root_real) {
        return Err(format!(
            "the temporary folder {temp:?} is outside HEARTH_E2E_ROOT {root:?}: set TEMP and TMP (TMPDIR on Linux)"
        ));
    }
    Ok(Isolation { root, instance })
}

/// Extra arguments for the web view (Windows), from the test run. WebView2 reads
/// `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` itself, but not on every machine (a CI runner ignored it),
/// so the window is also given them through its configuration.
const BROWSER_ARGS_ENV: &str = "HEARTH_E2E_BROWSER_ARGS";

/// What wry passes when no arguments are set (and drops when some are): the "mini menu" and the
/// SmartScreen are off.
const WRY_DISABLED_FEATURES: &str = "msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// The arguments to give the window: `args` with wry's own defaults kept, since setting any
/// arguments replaces them. A second `--disable-features` would win over the first, so the
/// defaults go into the test's own list.
fn browser_args(args: &str) -> String {
    const FLAG: &str = "--disable-features=";
    let mut words: Vec<String> = args.split_whitespace().map(String::from).collect();
    match words.iter_mut().find(|w| w.starts_with(FLAG)) {
        Some(w) => *w = format!("{FLAG}{WRY_DISABLED_FEATURES},{}", &w[FLAG.len()..]),
        None => words.insert(0, format!("{FLAG}{WRY_DISABLED_FEATURES}")),
    }
    words.join(" ")
}

/// Move the app into its own corner before anything is built from the
/// context. Panics when the environment is wrong: a test run that cannot be
/// isolated must not start.
pub fn isolate(context: &mut tauri::Context) {
    let isolation = read(
        std::env::var_os("HEARTH_E2E_ROOT"),
        std::env::var_os("HEARTH_E2E_INSTANCE"),
        &std::env::temp_dir(),
    )
    .unwrap_or_else(|e| panic!("e2e isolation: {e}"));

    let config = context.config_mut();
    config.identifier = format!("{IDENTIFIER_PREFIX}.{}", isolation.instance);
    config.app.app_directories_override =
        Some(AppDirectoriesOverride::Root(isolation.root.clone()));
    if let Some(updater) = config.plugins.0.get_mut("updater") {
        updater["endpoints"] = serde_json::json!([UPDATER_ENDPOINT]);
    }

    if let Some(args) = std::env::var(BROWSER_ARGS_ENV)
        .ok()
        .filter(|a| !a.trim().is_empty())
        && let Some(window) = config.app.windows.first_mut()
    {
        window.additional_browser_args = Some(browser_args(&args));
    }

    let store = FileStore::new(isolation.root.join("credentials"))
        .unwrap_or_else(|e| panic!("e2e isolation: credential folder: {e}"));
    keyring::set_default_credential_builder(Box::new(store));
}

/// Where the window of a test instance sits: far outside any screen, so nothing shows on the
/// screen of the person running the tests. WebView2 has no headless mode, and a window that is
/// hidden or minimized is throttled (timers, animation frames), so it is shown, out of sight.
const OFF_SCREEN: i32 = -20_000;

/// Move the window out of sight, then show it (`tauri.e2e.conf.json` creates it hidden).
pub fn keep_off_screen(app: &AppHandle) {
    if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
        let off = tauri::PhysicalPosition::new(OFF_SCREEN, OFF_SCREEN);
        let _ = window.set_position(off);
        let _ = window.show();
        // Showing it can put it back on a screen (see `on_window_event`).
        let _ = window.set_position(off);
    }
}

/// Set while a test has put the window on the screen on purpose (see `e2e_to_screen`).
static ON_SCREEN: AtomicBool = AtomicBool::new(false);

/// Windows puts a window back on a screen when it is shown or finishes opening: send it back.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::Moved(at) = event
        && !ON_SCREEN.load(Ordering::SeqCst)
        && at.x > OFF_SCREEN / 2
    {
        let _ = window.set_position(tauri::PhysicalPosition::new(OFF_SCREEN, OFF_SCREEN));
    }
}

/// WebView2 is driven over CDP, which tells the page it has the focus (the window itself is never
/// given it: that would silence its pop-ups) and reports its errors and console to the test run.
/// WebKitGTK has no such channel, so when this is `1` the page does both itself, with
/// `PAGE_SCRIPT`.
const PAGE_SCRIPT_ENV: &str = "HEARTH_E2E_PAGE_SCRIPT";

/// The file, in the root, that collects what the page reports (see `e2e_problem`).
pub const PROBLEMS_FILE: &str = "problems.log";

/// What the page runs before anything else: it has the focus for `document.hasFocus()` (what the
/// app reads receipts by), and it sends what Playwright reports as `pageerror` and `console` on
/// WebView2 to `e2e_problem`.
const PAGE_SCRIPT: &str = r#"(() => {
  Document.prototype.hasFocus = () => true;
  const queue = [];
  let busy = false;
  const flush = () => {
    const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
    if (!invoke) return setTimeout(flush, 50);
    busy = true;
    try {
      for (const [kind, text] of queue.splice(0)) invoke("e2e_problem", { kind, text }).catch(() => {});
    } finally {
      busy = false;
    }
  };
  const send = (kind, text) => {
    if (busy) return;
    queue.push([kind, String(text).slice(0, 4000)]);
    if (queue.length === 1) setTimeout(flush, 0);
  };
  const show = (a) => {
    if (typeof a === "string") return a;
    if (a instanceof Error) return a.stack || a.message;
    try { return JSON.stringify(a); } catch { return String(a); }
  };
  addEventListener("error", (e) => send("pageerror", e.error ? e.error.stack || e.error.message : e.message));
  addEventListener("unhandledrejection", (e) => send("pageerror", show(e.reason)));
  for (const type of ["log", "info", "warn", "error", "debug"]) {
    const original = console[type].bind(console);
    console[type] = (...args) => {
      original(...args);
      send(type, args.map(show).join(" "));
    };
  }
})();"#;

/// The plugin that gives the page its script (the page of the main window only), when asked to.
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let builder = tauri::plugin::Builder::new("e2e");
    if std::env::var_os(PAGE_SCRIPT_ENV).is_some_and(|v| v == "1") {
        builder.js_init_script(PAGE_SCRIPT).build()
    } else {
        builder.build()
    }
}

/// One line of `problems.log`: what the page reported, as JSON.
fn problem_line(kind: &str, text: &str) -> String {
    serde_json::json!({ "kind": kind, "text": text }).to_string()
}

fn append_problem(root: &Path, kind: &str, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join(PROBLEMS_FILE))?;
    writeln!(file, "{}", problem_line(kind, text))
}

/// The page reports an error (`kind` "pageerror") or a console message (`kind` is its type).
/// The test run reads them from the file: it survives a relaunch or a kill, and which of them
/// mean something is wrong is decided by the test run, as it is on Windows.
#[tauri::command]
pub fn e2e_problem(kind: String, text: String) -> Result<(), String> {
    let root = std::env::var_os("HEARTH_E2E_ROOT").ok_or("HEARTH_E2E_ROOT is not set")?;
    append_problem(Path::new(&root), &kind, &text).map_err(|e| e.to_string())
}

/// The pop-ups the app would have shown through the system, oldest first.
#[derive(Default)]
pub struct Shown(Mutex<Vec<Popup>>);

impl Shown {
    pub fn push(&self, popup: Popup) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(popup);
    }

    fn all(&self) -> Vec<Popup> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn find(&self, id: i32) -> Option<Popup> {
        self.all().into_iter().find(|p| p.id == id)
    }
}

/// The pop-ups shown so far.
#[tauri::command]
pub fn e2e_popups(shown: State<'_, Shown>) -> Vec<Popup> {
    shown.all()
}

/// Click a pop-up as the system would when the user taps its toast.
#[tauri::command]
pub fn e2e_click_popup(app: AppHandle, shown: State<'_, Shown>, id: i32) -> Result<(), String> {
    let popup = shown.find(id).ok_or_else(|| format!("no pop-up {id}"))?;
    notifications::clicked(&app, "tap", &popup.extra);
    Ok(())
}

/// Quit the way the tray's "Quit" does. Closing the window only hides it.
#[tauri::command]
pub fn e2e_quit(app: AppHandle) {
    app.exit(0);
}

/// Where the window is on the desktop, and whether it is shown (see `keep_off_screen`).
#[tauri::command]
pub fn e2e_window(app: AppHandle) -> Option<(i32, i32, bool)> {
    let window = tauri::Manager::get_webview_window(&app, "main")?;
    let at = window.outer_position().ok()?;
    Some((at.x, at.y, window.is_visible().ok()?))
}

/// For the tests that type real keys: bring the window onto the screen and ask for the focus.
/// Returns its handle, which the key-typing script needs. Only `e2e_off_screen` undoes it.
#[tauri::command]
pub fn e2e_to_screen(app: AppHandle) -> Option<i64> {
    let window = tauri::Manager::get_webview_window(&app, "main")?;
    ON_SCREEN.store(true, Ordering::SeqCst);
    let _ = window.set_position(tauri::PhysicalPosition::new(80, 80));
    let _ = window.show();
    let _ = window.set_focus();
    // The window in front is not enough: the web view inside it must hold the keyboard.
    let _ = AsRef::<tauri::Webview>::as_ref(&window).set_focus();
    #[cfg(windows)]
    return window.hwnd().ok().map(|h| h.0 as i64);
    // Only Windows has a handle to give (the key-typing test is Windows only).
    #[cfg(not(windows))]
    None
}

/// Send the window back out of sight after `e2e_to_screen`.
#[tauri::command]
pub fn e2e_off_screen(app: AppHandle) {
    ON_SCREEN.store(false, Ordering::SeqCst);
    if let Some(window) = tauri::Manager::get_webview_window(&app, "main") {
        let _ = window.set_position(tauri::PhysicalPosition::new(OFF_SCREEN, OFF_SCREEN));
    }
}

/// Credential builder that keeps each secret in its own file.
#[derive(Debug)]
struct FileStore {
    dir: PathBuf,
}

impl FileStore {
    fn new(dir: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&dir)?;
        Ok(Self { dir })
    }
}

impl CredentialBuilderApi for FileStore {
    fn build(
        &self,
        target: Option<&str>,
        service: &str,
        user: &str,
    ) -> keyring::Result<Box<Credential>> {
        // `target` is unused by Hearth; keep it in the name anyway so two
        // entries that differ only by target never share a file.
        let key = format!("{}\0{service}\0{user}", target.unwrap_or_default());
        let name: String = key.bytes().map(|b| format!("{b:02x}")).collect();
        Ok(Box::new(FileCredential {
            path: self.dir.join(name),
        }))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn persistence(&self) -> CredentialPersistence {
        CredentialPersistence::UntilDelete
    }
}

#[derive(Debug)]
struct FileCredential {
    path: PathBuf,
}

fn platform(e: std::io::Error) -> keyring::Error {
    keyring::Error::PlatformFailure(Box::new(e))
}

impl CredentialApi for FileCredential {
    fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
        std::fs::write(&self.path, secret).map_err(platform)
    }

    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        match std::fs::read(&self.path) {
            Ok(secret) => Ok(secret),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(keyring::Error::NoEntry),
            Err(e) => Err(platform(e)),
        }
    }

    fn delete_credential(&self) -> keyring::Result<()> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(keyring::Error::NoEntry),
            Err(e) => Err(platform(e)),
        }
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder under the system temporary folder; `marked` adds the
    /// root marker.
    fn scratch(name: &str, marked: bool) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hearth-e2e-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        if marked {
            std::fs::write(dir.join(ROOT_MARKER), b"").unwrap();
        }
        dir
    }

    fn os(s: &str) -> Option<OsString> {
        Some(s.into())
    }

    fn popup(id: i32) -> Popup {
        Popup {
            id,
            title: "t".into(),
            body: "b".into(),
            extra: Default::default(),
        }
    }

    #[test]
    fn browser_args_keep_wrys_defaults() {
        assert_eq!(
            browser_args("--remote-debugging-port=9 --disable-features=A"),
            "--remote-debugging-port=9 --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,A"
        );
        assert_eq!(
            browser_args("--remote-debugging-port=9"),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=9"
        );
    }

    #[test]
    fn shown_keeps_popups_in_order_and_finds_them() {
        let shown = Shown::default();
        shown.push(popup(3));
        shown.push(popup(7));
        assert_eq!(shown.all(), vec![popup(3), popup(7)]);
        assert_eq!(shown.find(7), Some(popup(7)));
        assert_eq!(shown.find(1), None);
    }

    #[test]
    fn page_script_gives_the_focus_and_reports_to_the_command() {
        assert!(PAGE_SCRIPT.contains("hasFocus = () => true"));
        assert!(PAGE_SCRIPT.contains("e2e_problem"));
    }

    #[test]
    fn problems_are_appended_as_json_lines() {
        let root = scratch("problems", true);
        append_problem(&root, "error", "first\nsecond \"quoted\"").unwrap();
        append_problem(&root, "pageerror", "boom").unwrap();
        let log = std::fs::read_to_string(root.join(PROBLEMS_FILE)).unwrap();
        let lines: Vec<serde_json::Value> = log
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["kind"], "error");
        assert_eq!(lines[0]["text"], "first\nsecond \"quoted\"");
        assert_eq!(lines[1]["kind"], "pageerror");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn store_round_trips_a_secret() {
        let dir = scratch("store", false);
        let store = FileStore::new(dir.join("credentials")).unwrap();
        let entry = keyring::Entry::new_with_credential(store.build(None, "svc", "alice").unwrap());
        entry.set_password("hunter2").unwrap();
        assert_eq!(entry.get_password().unwrap(), "hunter2");
        // A new entry for the same pair reads the same file.
        let again = keyring::Entry::new_with_credential(store.build(None, "svc", "alice").unwrap());
        assert_eq!(again.get_password().unwrap(), "hunter2");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn store_keeps_users_and_services_apart() {
        let dir = scratch("apart", false);
        let store = FileStore::new(dir.clone()).unwrap();
        let build = |s, u| keyring::Entry::new_with_credential(store.build(None, s, u).unwrap());
        build("a", "bc").set_password("1").unwrap();
        build("ab", "c").set_password("2").unwrap();
        assert_eq!(build("a", "bc").get_password().unwrap(), "1");
        assert_eq!(build("ab", "c").get_password().unwrap(), "2");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_secret_is_no_entry() {
        let dir = scratch("missing", false);
        let store = FileStore::new(dir.clone()).unwrap();
        let entry =
            keyring::Entry::new_with_credential(store.build(None, "svc", "nobody").unwrap());
        assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
        assert!(matches!(
            entry.delete_credential(),
            Err(keyring::Error::NoEntry)
        ));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn delete_removes_the_secret() {
        let dir = scratch("delete", false);
        let store = FileStore::new(dir.clone()).unwrap();
        let entry = keyring::Entry::new_with_credential(store.build(None, "svc", "alice").unwrap());
        entry.set_password("x").unwrap();
        entry.delete_credential().unwrap();
        assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn accepts_a_marked_root_with_temp_inside() {
        let root = scratch("ok", true);
        let temp = root.join("temp");
        std::fs::create_dir_all(&temp).unwrap();
        let got = read(Some(root.clone().into()), os("alice-1"), &temp).unwrap();
        assert_eq!(
            got,
            Isolation {
                root: root.clone(),
                instance: "alice-1".into()
            }
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn rejects_a_bad_root() {
        let root = scratch("bad", true);
        let temp = root.join("temp");
        std::fs::create_dir_all(&temp).unwrap();
        let unmarked = scratch("unmarked", false);
        let relative: Option<OsString> = os("relative/root");
        let missing: Option<OsString> = Some(root.join("nope").into());
        for bad in [None, relative, missing, Some(unmarked.clone().into())] {
            assert!(read(bad, os("a"), &temp).is_err());
        }
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(unmarked);
    }

    #[test]
    fn rejects_a_bad_instance() {
        let root = scratch("instance", true);
        let temp = root.join("temp");
        std::fs::create_dir_all(&temp).unwrap();
        for bad in [None, os(""), os("Alice"), os("a.b"), os("a b"), os("../x")] {
            assert!(read(Some(root.clone().into()), bad, &temp).is_err());
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn rejects_a_temp_folder_outside_the_root() {
        let root = scratch("outside", true);
        let elsewhere = scratch("elsewhere", false);
        let err = read(Some(root.clone().into()), os("a"), &elsewhere).unwrap_err();
        assert!(err.contains("TEMP"), "{err}");
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(elsewhere);
    }
}
