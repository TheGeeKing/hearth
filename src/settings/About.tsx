// Settings page: the version, and updates.
import { createMemo, Loading, Show } from "solid-js";
import { getVersion } from "@tauri-apps/api/app";
import { isMobile } from "../lib/platform";
import { openLink } from "../lib/share";
import { checkForUpdate, installUpdate, RELEASES_URL, updateState } from "../lib/updater";

export default function AboutSettings() {
  const version = createMemo(getVersion);
  const state = updateState;
  return (
    <>
      <p>
        Hearth <strong><Loading fallback="">{version()}</Loading></strong>
      </p>
      {/* A phone updates through its store. */}
      <Show when={!isMobile}>
      <div class="settings-row">
        <button
          onClick={() => checkForUpdate()}
          disabled={state().kind === "checking" || state().kind === "installing"}
        >
          {state().kind === "checking" ? "Checking…" : "Check for updates"}
        </button>
        <Show when={state().kind === "available"}>
          <button class="primary" onClick={installUpdate}>
            Update and restart
          </button>
        </Show>
      </div>
      <Show when={state().kind === "up-to-date"}>
        <p class="muted small">You're on the latest version.</p>
      </Show>
      <Show when={state().kind === "available"}>
        <p class="muted small">A new version is available.</p>
      </Show>
      <Show when={state().kind === "manual"}>
        <p class="muted small">
          A new version is available. Update it with your package manager, or see the{" "}
          <button type="button" class="link" onClick={() => openLink(RELEASES_URL)}>
            release page
          </button>
          .
        </p>
      </Show>
      <Show when={(state() as { message?: string }).message}>
        <p class="error small">Could not check for updates: {(state() as { message?: string }).message}</p>
      </Show>
      </Show>
    </>
  );
}
