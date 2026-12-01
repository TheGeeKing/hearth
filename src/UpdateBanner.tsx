// Shown at the top of the window when a newer version is ready to install.
import { Show } from "solid-js";
import { dismissUpdate, installUpdate, updateState } from "./lib/updater";

export default function UpdateBanner() {
  const available = () => {
    const s = updateState();
    return s.kind === "available" ? s.update : undefined;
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
