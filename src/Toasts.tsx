import { For } from "solid-js";
import { dismissToast, toasts } from "./lib/toast";
import { CloseIcon } from "./icons";
import "./styles/toast.css";

/** Mount once: draws the messages of `lib/toast.ts`. */
export default function Toasts() {
  return (
    // Always there, so that a screen reader watches it before the first message.
    <div class="toasts" role="status" aria-live="polite">
      <For each={toasts()}>
        {(toast) => (
          <div class={["toast", { error: toast.kind === "error" }]} role={toast.kind === "error" ? "alert" : undefined}>
            <span class="toast-text">{toast.text}</span>
            <button class="toast-close" aria-label="Dismiss" onClick={() => dismissToast(toast.id)}>
              <CloseIcon size={14} />
            </button>
          </div>
        )}
      </For>
    </div>
  );
}
