// Auto-update: checks the GitHub release feed and installs a signed update.
import { createSignal } from "solid-js";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date" }
  | { kind: "available"; update: Update }
  | { kind: "installing"; percent: number | null }
  | { kind: "error"; message: string };

const [state, setState] = createSignal<UpdateState>({ kind: "idle" });
export const updateState = state;

/** Looks for a newer release. `quiet` hides "up to date" and error results. */
export async function checkForUpdate(quiet = false): Promise<void> {
  const s = state().kind;
  if (s === "checking" || s === "installing") return;
  setState({ kind: "checking" });
  try {
    const update = await check();
    setState(update ? { kind: "available", update } : { kind: quiet ? "idle" : "up-to-date" });
  } catch (e) {
    setState(quiet ? { kind: "idle" } : { kind: "error", message: String(e) });
  }
}

/** Downloads and installs the pending update, then restarts the app. */
export async function installUpdate(): Promise<void> {
  const current = state();
  if (current.kind !== "available") return;
  let total = 0;
  let done = 0;
  setState({ kind: "installing", percent: null });
  try {
    await current.update.downloadAndInstall((event) => {
      if (event.event === "Started") total = event.data.contentLength ?? 0;
      if (event.event === "Progress") {
        done += event.data.chunkLength;
        setState({ kind: "installing", percent: total ? Math.round((done / total) * 100) : null });
      }
    });
    await relaunch();
  } catch (e) {
    setState({ kind: "error", message: String(e) });
  }
}

export function dismissUpdate(): void {
  setState({ kind: "idle" });
}
