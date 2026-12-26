// Settings page: the version, and updates.
import { createMemo, Loading, Show } from "solid-js";
import { getVersion } from "@tauri-apps/api/app";
import { openLink } from "../lib/share";
import { checkForUpdate, installingText, installUpdate, RELEASES_URL, UPDATE_LABEL, updateState } from "../lib/updater";

export default function AboutSettings() {
  const version = createMemo(getVersion);
  const state = updateState;
  const installing = () => {
    const s = state();
    return s.kind === "installing" ? s : undefined;
  };
  return (
    <>
      <p>
        Hearth <strong><Loading fallback="">{version()}</Loading></strong>
      </p>
      <div class="settings-row">
        <button
          onClick={() => checkForUpdate()}
          disabled={state().kind === "checking" || state().kind === "installing"}
        >
          {state().kind === "checking" ? "Checking…" : "Check for updates"}
        </button>
        <Show when={state().kind === "available"}>
          <button class="primary" onClick={installUpdate}>
            {UPDATE_LABEL}
          </button>
        </Show>
      </div>
      <Show when={state().kind === "up-to-date"}>
        <p class="muted small">You're on the latest version.</p>
      </Show>
      <Show when={state().kind === "available"}>
        <p class="muted small">A new version is available.</p>
      </Show>
      {/* The banner says so too, but on a phone the settings cover it. */}
      <Show when={installing()}>
        {(s) => <p class="muted small">{installingText(s().percent)}</p>}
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
        <p class="error small">Could not update: {(state() as { message?: string }).message}</p>
      </Show>
    </>
  );
}
