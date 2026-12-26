// Auto-update: checks the GitHub release feed and installs a signed update.
// Desktops use Tauri's updater; Android has none, so the Rust side downloads the
// APK and opens the system's installer (see updates.rs).
import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { isMobile } from "./platform";

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date" }
  | { kind: "available"; version: string; install: () => Promise<void> }
  // A new version exists but this install (a .deb or .rpm) is updated by the package manager.
  | { kind: "manual"; version: string }
  | { kind: "installing"; percent: number | null }
  | { kind: "error"; message: string };

const [state, setState] = createSignal<UpdateState>({ kind: "idle" });
export const updateState = state;

/** On Android the app does not restart itself: the installer offers to open it. */
export const UPDATE_LABEL = isMobile ? "Update" : "Update and restart";

/** What to say while an update installs. */
export const installingText = (percent: number | null) =>
  `${isMobile ? "Downloading" : "Installing"} the update${percent === null ? "…" : ` (${percent}%).`} ` +
  (isMobile ? "Android will then ask you to install it." : "Hearth will restart when it finishes.");

/** Where releases are published, for installs that update through a package manager. */
export const RELEASES_URL = "https://github.com/TheGeeKing/hearth/releases/latest";

const installing = (percent: number | null) => setState({ kind: "installing", percent });

/** Downloads and installs a desktop update, then restarts the app. */
async function installDesktop(update: Update): Promise<void> {
  let total = 0;
  let done = 0;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") total = event.data.contentLength ?? 0;
    if (event.event === "Progress") {
      done += event.data.chunkLength;
      installing(total ? Math.round((done / total) * 100) : null);
    }
  });
  await relaunch();
}

/** Downloads an APK and opens Android's installer, which takes it from there. */
async function installApk(version: string): Promise<void> {
  const unlisten = await listen<number>("apk-update-progress", (e) => installing(e.payload));
  try {
    await invoke<void>("install_apk_update", { version });
  } finally {
    unlisten();
  }
}

async function findUpdate(): Promise<UpdateState | null> {
  if (isMobile) {
    const version = await invoke<string | null>("check_apk_update");
    return version ? { kind: "available", version, install: () => installApk(version) } : null;
  }
  const update = await check();
  if (!update) return null;
  const { version } = update;
  return (await invoke<boolean>("can_self_update"))
    ? { kind: "available", version, install: () => installDesktop(update) }
    : { kind: "manual", version };
}

/** Looks for a newer release. `quiet` hides "up to date" and error results. */
export async function checkForUpdate(quiet = false): Promise<void> {
  const s = state().kind;
  if (s === "checking" || s === "installing") return;
  setState({ kind: "checking" });
  try {
    setState((await findUpdate()) ?? { kind: quiet ? "idle" : "up-to-date" });
  } catch (e) {
    setState(quiet ? { kind: "idle" } : { kind: "error", message: String(e) });
  }
}

/** Installs the pending update. */
export async function installUpdate(): Promise<void> {
  const current = state();
  if (current.kind !== "available") return;
  installing(null);
  try {
    await current.install();
    // Still running: Android's installer is open, and the user may back out of it.
    setState(current);
  } catch (e) {
    setState({ kind: "error", message: String(e) });
  }
}

export function dismissUpdate(): void {
  setState({ kind: "idle" });
}
