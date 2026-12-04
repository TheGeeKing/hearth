// Shown at the top of the window when a newer version is ready to install.
import { Show } from "solid-js";
import { openUrl } from "@tauri-apps/plugin-opener";
import { dismissUpdate, installUpdate, RELEASES_URL, updateState } from "./lib/updater";

export default function UpdateBanner() {
  const available = () => {
    const s = updateState();
    return s.kind === "available" ? s.update : undefined;
  };
  const manual = () => {
    const s = updateState();
    return s.kind === "manual" ? s : undefined;
  };
  const installing = () => {
    const s = updateState();
    return s.kind === "installing" ? s : undefined;
  };
  return (
    <>
      <Show when={available()}>
        {(update) => (
          <div class="banner" role="status">
            <span>Hearth {update().version} is available.</span>
            <span class="banner-actions">
              <button class="primary" onClick={installUpdate}>
                Update and restart
              </button>
              <button onClick={dismissUpdate}>Later</button>
            </span>
          </div>
        )}
      </Show>
      <Show when={manual()}>
        {(s) => (
          <div class="banner" role="status">
            <span>
              Hearth {s().version} is available. Update it with your package manager, or see the
              release page.
            </span>
            <span class="banner-actions">
              <button class="primary" onClick={() => openUrl(RELEASES_URL).catch(() => {})}>
                Release page
              </button>
              <button onClick={dismissUpdate}>Later</button>
            </span>
          </div>
        )}
      </Show>
      <Show when={installing()}>
        {(s) => (
          <div class="banner" role="status">
            <span>
              Installing the update{s().percent === null ? "…" : ` (${s().percent}%).`} Hearth will
              restart when it finishes.
            </span>
          </div>
        )}
      </Show>
    </>
  );
}
