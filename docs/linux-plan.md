# Linux support plan

Goal: Hearth builds, passes CI and ships on Linux (x86_64), with the same
features as on Windows wherever the platform allows, and an honest fallback
where it does not.

Hearth is Tauri 2 + matrix-rust-sdk + SolidJS, so most of it is already
portable: the Rust code already guards its Windows-only parts with
`#[cfg(windows)]` (WebView2 memory target, taskbar overlay badge, Mark of the
Web), and the frontend uses no Windows APIs. What is missing is mostly
configuration, one serious runtime bug (the credential store), and the
WebKitGTK differences (calls, media, tray).

Targets: Ubuntu 22.04+ / Debian 12+, Fedora 40+, Arch. Packages: `.deb`,
`.rpm`, `.AppImage` (the AppImage is the one that self-updates).

---

## Phase 0: Get a Linux build going (half a day)

Work in WSL2 (Ubuntu 24.04, WSLg shows the window) or a Linux VM/PC.

1. System packages (Debian/Ubuntu):

   ```sh
   sudo apt install build-essential curl wget file pkg-config libssl-dev \
     libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev \
     libdbus-1-dev \
     gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav
   ```

   Fedora: `webkit2gtk4.1-devel openssl-devel libxdo-devel
   libappindicator-gtk3-devel librsvg2-devel dbus-devel`, `@development-tools`.
   Arch: `webkit2gtk-4.1 base-devel openssl xdotool libappindicator-gtk3
   librsvg dbus`.

2. Rust stable, Node 22, pnpm (`corepack enable`), then:

   ```sh
   pnpm install
   pnpm fetch:call
   pnpm app:dev
   ```

   `.cargo/dev.toml` and `release.toml` only set the linker for
   `x86_64-pc-windows-msvc`, so they are harmless on Linux. Optional: add a
   `[target.x86_64-unknown-linux-gnu]` section using `mold` or `lld` for dev
   builds (needs `clang` + `mold` installed, so keep it optional).

3. Run `cargo clippy --all-targets -- -D warnings` and `cargo test` in
   `src-tauri`. CI has never run the Rust job on Linux, so expect dead-code
   warnings that only show up there (see 1.4).

---

## Phase 1: Make it compile cleanly and keep data (blockers)

### 1.1 Credential store: the critical bug

`Cargo.toml` enables only `keyring = { features = ["windows-native"] }`. With
no Linux store selected, keyring v3 falls back to its **mock store**, which
keeps nothing between `Entry` instances. On Linux today that means:

- `session.rs`: no saved session, so every launch asks to sign in again;
- `vault.rs`: a new "local-files-key" each launch, so locally encrypted files
  from earlier runs can no longer be read;
- `search_index.rs` / `search.rs`: the search index key changes, so the index
  is rebuilt (or reads nothing) every time;
- `settings.rs`: GIF API keys are forgotten.

Fix:

```toml
keyring = { version = "3", features = ["windows-native", "sync-secret-service", "crypto-rust"] }
```

(`sync-secret-service` talks to GNOME Keyring / KWallet / KeePassXC over
D-Bus; add `"vendored"` to drop the `libdbus-1-dev` build dependency.) Do not
use `linux-native` (kernel keyutils): it is wiped at reboot.

Also:

- Handle "no Secret Service on this session" (minimal WMs, some
  KDE setups, headless). Today the error surfaces as a generic failure. Show a
  clear message on the login screen ("Hearth needs a keyring such as GNOME
  Keyring or KWallet") instead of a half-working app. Never fall back to a
  plaintext file silently.
- Update the doc comments that say "Windows Credential Manager"
  (`session.rs`, `settings.rs`, `vault.rs`) to "the system credential store".

### 1.2 Bundle targets

`tauri.conf.json` has `"targets": ["nsis"]`. Keep the Windows config as is and
add a platform file that Tauri merges on Linux, `src-tauri/tauri.linux.conf.json`:

```json
{
  "bundle": {
    "targets": ["deb", "rpm", "appimage"],
    "category": "Chat",
    "linux": {
      "deb": { "depends": ["libwebkit2gtk-4.1-0", "libayatana-appindicator3-1", "gstreamer1.0-plugins-good"] },
      "rpm": { "depends": ["webkit2gtk4.1", "libappindicator-gtk3"] },
      "appimage": { "bundleMediaFramework": true }
    }
  }
}
```

`bundleMediaFramework` puts GStreamer in the AppImage so video, audio and
calls work on distros where the plugins are missing (it makes the AppImage
much bigger; measure it and decide).

### 1.3 Element Call is not bundled (all platforms)

`calls.rs` looks for `element-call/` in the resource dir, then falls back to
`CARGO_MANIFEST_DIR/element-call`, which only exists on the build machine.
`tauri.conf.json` has no `resources` entry, so installed builds have no call
UI on any platform. Add to the shared config:

```json
"bundle": { "resources": { "element-call/": "element-call/" } }
```

and make the release job run `pnpm fetch:call` before building. (Do this as
its own fix; it is not Linux-specific.) The fetch script itself is portable
(`npm`, `tar` with `shell: true`).

### 1.4 Clippy on Linux

Expected `-D warnings` failures:

- `tray.rs`: `DIGITS` is only used by the `#[cfg(windows)] fn badge`, so it is
  dead code on Linux. Put `#[cfg(windows)]` on `DIGITS` too (or move both into
  a `#[cfg(windows)] mod badge`).
- Anything else clippy reports in the first Linux run (unused imports inside
  `cfg` blocks are the usual ones).

### 1.5 Tests

- `search.rs` `memory_probe` (ignored) shells out to `powershell`. Read
  `VmRSS` from `/proc/self/status` on Linux (and keep PowerShell on Windows),
  or skip with a message.
- `media.rs` tests expect Windows-style sanitising (`"a/b\\c:d.png"`,
  device names, `.EXE`). The sanitiser is platform-independent on purpose
  (files move between systems), so these should pass as-is; confirm.

---

## Phase 2: Runtime behaviour on WebKitGTK (the real work)

### 2.1 Custom schemes and CSP

On Linux Tauri serves custom schemes as `scheme://localhost`, not
`http://scheme.localhost`:

- `media`: `convertFileSrc(src, "media")` gives `media://localhost/...`. The
  CSP already allows `media:` in `img-src`/`media-src`. Check images, stickers,
  GIFs, avatars, video and audio (WebKit needs **range requests** answered for
  `<video>` seeking; check `media::serve` returns `206` + `Content-Range`, or
  at least that playback works without seeking).
- `ecall`: `calls::call_origin()` already returns `ecall://localhost` off
  Windows, and the CSP has `frame-src ecall://localhost`. Verify that
  `postMessage` origins match: `CallFrame.tsx` compares `e.origin` to the
  origin from the backend. If WebKit reports the custom-scheme origin as
  `null`, the widget bridge breaks silently; log `e.origin` once on Linux to
  confirm.
- IPC: `connect-src` has `ipc:`, which is what Linux uses. OK.

### 2.2 Calls (highest risk)

Element Call needs WebRTC + `getUserMedia` inside the `ecall://` iframe.
WebKitGTK:

- has WebRTC and media streams **off by default**; turn them on per webview
  (`enable-webrtc`, `enable-media-stream`, `enable-mediasource`) through
  `webview.with_webview(|w| ...)` and the `webkit2gtk` crate (add it under
  `[target.'cfg(target_os = "linux")'.dependencies]`, same version as wry's);
- **denies** permission requests (camera, mic, screen share) unless the app
  handles the `permission-request` signal. Implemented: allow
  `UserMediaPermissionRequest` only while a call is running, deny it
  otherwise. webkit2gtk 3.0 cannot tell which frame asks (and has no
  display-capture query before WebKitGTK 2.42), but the CSP lets only the call
  frame run anything else than the app itself;
- must treat `ecall://` as a secure context for `getUserMedia`: nothing to do,
  wry already registers every custom scheme as secure;
- only has WebRTC when the distro's WebKitGTK was built with it (GStreamer
  `webrtcbin`, WebKitGTK 2.40+). Ubuntu 22.04's is not reliable.

Put this in a new `src-tauri/src/linux_webview.rs` (`#[cfg(target_os =
"linux")]`), called from `setup`. Plan for the outcome where a distro cannot do
it: detect `RTCPeerConnection`/`mediaDevices` missing in the frame and show
"Calls are not available with this system's WebKitGTK" instead of a blank
frame. Ship Linux v1 even if calls are marked experimental there.

### 2.3 Tray and closing the window

- The tray needs `libayatana-appindicator3`. Stock GNOME shows **no tray
  icon** unless the AppIndicator extension is installed (Ubuntu ships it,
  Fedora does not).
- On Linux, Tauri sends **no** `TrayIconEvent::Click`, so "left-click to show"
  in `tray.rs` does nothing; only the menu works. The "Open" item already
  covers it; update the module doc.
- `close_to_tray` defaults to `true`. On a desktop without a tray, closing
  hides the window with no visible way back (relaunching does bring it back,
  through the single-instance plugin). Default it to `false` on Linux
  (`cfg!(target_os = "linux")` in `settings.rs` defaults) and explain the
  option in Settings.
- The red dot on the tray icon (`with_dot`) works through `set_icon`.

### 2.4 Badge and attention

- `set_badge_count` works only on docks that implement the Unity
  LauncherEntry API (Ubuntu Dock, KDE, Plank) and needs the `.desktop` file
  name to match; elsewhere it is a no-op, which is fine.
- `request_user_attention` maps to the urgency hint; fine.

### 2.5 Notifications

`tauri-plugin-notification` uses D-Bus (`notify-rust`): works on GNOME, KDE
and any notification daemon. Check the icon shows (installed builds use the
`.desktop` icon; dev builds may show a generic one).

### 2.6 Updater

Tauri's Linux updater only updates **AppImages**. For `.deb`/`.rpm`
installs the update check must not offer an install it cannot do:

- add a small command (or check `std::env::var("APPIMAGE")`) so `updater.ts`
  skips the banner, or replaces it with "A new version is out, update it with
  your package manager" linking to the release;
- `createUpdaterArtifacts: true` already produces the signed
  `.AppImage.tar.gz` + `.sig`; `tauri-action` adds `linux-x86_64` to
  `latest.json`.

### 2.7 Rendering quirks

- WebKitGTK's DMA-BUF renderer gives a blank or flickering window on some
  NVIDIA/Wayland setups. If unset, set `WEBKIT_DISABLE_DMABUF_RENDERER=1` at
  the very start of `main()` (before Tauri starts) when the NVIDIA driver is
  in use (`/proc/driver/nvidia` exists), and document the variable.
- Fonts: `App.css` falls back from Segoe UI to Noto Sans (good) and bundles
  Noto Color Emoji (good). `ui-monospace` is Safari-only; add
  `"DejaVu Sans Mono", "Liberation Mono", monospace` to the mono stacks.
- `webview_memory.rs` is already a no-op off Windows. WebKitGTK has no
  equivalent worth wiring now.

### 2.8 Things already fine (check once)

- Single instance: the plugin uses D-Bus on Linux, keyed on the identifier.
- OAuth login: the browser opens through `xdg-open`; the loopback redirect
  server is portable.
- Data paths: `~/.local/share/io.github.thegeeking.hearth` (SQLite stores,
  settings).
- Downloads: `mark_from_internet` is a no-op off Windows; saved files keep
  normal permissions (not executable), which is what we want.
- Shortcuts: the app uses Ctrl, not Cmd.

---

## Phase 3: CI and releases

### 3.1 CI (`.github/workflows/ci.yml`)

Turn the `rust` job into a matrix:

```yaml
rust:
  strategy:
    fail-fast: false
    matrix:
      os: [windows-latest, ubuntu-22.04]
  runs-on: ${{ matrix.os }}
  steps:
    - if: runner.os == 'Linux'
      run: |
        sudo apt-get update
        sudo apt-get install -y libwebkit2gtk-4.1-dev libxdo-dev \
          libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev
    # ...existing steps (fmt only needs to run on one OS)
```

Use `ubuntu-22.04` rather than `-latest` so the glibc floor matches the
release build. Give each OS its own rust-cache key (the action does this by
default).

### 3.2 Release (`.github/workflows/release.yml`)

Same matrix for `build`, with per-OS bundle args:

| OS | `args` |
| --- | --- |
| windows-latest | `--bundles nsis -- --config .cargo/release.toml` |
| ubuntu-22.04 | `--bundles deb,rpm,appimage` |

- Install the apt packages first, and run `pnpm fetch:call` (see 1.3).
- Build on 22.04 so the AppImage and `.deb` run on older distros (glibc 2.35).
- Same `TAURI_SIGNING_PRIVATE_KEY` secret; both jobs upload into the same
  draft release, and `publish` waits for both (`needs: build` already waits for
  every matrix leg).
- Optional later: `aarch64` with `ubuntu-22.04-arm`; Flatpak (Flathub) as the
  distribution that works everywhere, which needs its own manifest and offline
  cargo/pnpm sources: a separate project.

### 3.3 Docs

- README "Development": list the Linux packages (link to Tauri's Linux
  prerequisites) and the keyring requirement.
- README: Linux install instructions (AppImage, `.deb`, `.rpm`) and the known
  limits (tray on GNOME, calls depend on WebKitGTK).
- `docs/mockups/shoot.sh` needs Edge: accept Chromium/Chrome on Linux
  (`CHROME` env var or first found), if screenshots should be made there.
- `dev/calls/setup.ps1`: works with `pwsh` on Linux if PowerShell is
  installed; otherwise add a `setup.sh`. Low priority.

---

## Phase 4: Test pass

Run on Ubuntu 24.04 GNOME (Wayland), Fedora KDE (Wayland), and one X11
session; installed `.deb`, `.rpm` and AppImage, not just `pnpm app:dev`.

- [ ] Sign in (password and OAuth), quit, relaunch: still signed in
- [ ] Two accounts, switch, relaunch: both kept
- [ ] Log out removes the keyring entries (check with `seahorse` / KWallet)
- [ ] No keyring daemon: clear message, no crash
- [ ] E2EE: verify this device, recovery key, history decrypts after relaunch
- [ ] Search finds old messages after relaunch (index key persisted)
- [ ] Images, GIFs, stickers, avatars, video (play + seek), audio, file save/open
- [ ] Send files: picker, drag and drop, paste image
- [ ] Notifications for DMs and mentions, muted rooms stay quiet
- [ ] Tray: icon, unread dot, Open/Quit menu; close-to-tray off by default
- [ ] Second launch focuses the running window
- [ ] Link previews, links open in the default browser
- [ ] Calls: join a call with `dev/calls`, mic and camera prompts, screen share; or the "not available" message
- [ ] Updater: AppImage updates itself from a test release; `.deb`/`.rpm` show the package-manager message
- [ ] HiDPI (200%) and fractional scaling look right
- [ ] NVIDIA + Wayland: window renders

---

## Order of work (suggested commits)

1. `fix(session): use the Secret Service credential store on Linux` (1.1)
2. `fix(calls): bundle the Element Call build with the app` (1.3, all OSes)
3. `fix(tray): keep Windows-only badge code out of other builds` (1.4) + `test(search): measure memory on Linux` (1.5)
4. `ci: build and test the Rust backend on Linux` (3.1): from here Linux can't regress
5. `build(linux): add deb, rpm and AppImage bundles` (1.2)
6. `fix(settings): don't close to the tray by default on Linux` (2.3)
7. `feat(updater): only self-update AppImage builds on Linux` (2.6)
8. `fix(linux): work around the WebKitGTK DMA-BUF renderer on NVIDIA` (2.7) + mono font fallbacks
9. `feat(calls): enable WebRTC and media permissions in WebKitGTK` (2.2)
10. `ci(release): ship Linux packages` (3.2)
11. `docs: Linux build and install instructions` (3.3)

Steps 1 to 8 are small and low-risk (a few days in total, including testing).
Step 9 is the uncertain one: budget several days, and be ready to ship Linux
with calls marked unavailable while it is finished.
