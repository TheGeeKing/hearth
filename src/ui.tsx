// Small shared UI building blocks.
import { createSignal, Errored, Loading, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { closeOnBack } from "./lib/backClose";

/** Mount inside something that opens over the screen: the phone's back button closes it. */
export function BackCloses(props: { onClose: () => void }) {
  onSettled(() => closeOnBack(() => props.onClose()));
  return null;
}

/** Run an async action, tracking busy state and keeping its error message. */
export function useAction() {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  async function run<T>(task: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError("");
    try {
      return await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

/**
 * Waits for the data read inside it, and shows why it could not arrive.
 * `failed` names what was being loaded: "Could not load the rules: <reason>".
 */
export function Async(props: { loading?: JSX.Element; failed?: string; children: JSX.Element }) {
  return (
    <Errored
      fallback={(e) => (
        <p class="error small">
          {props.failed ? `${props.failed}: ` : ""}
          {String(e())}
        </p>
      )}
    >
      <Loading fallback={props.loading}>{props.children}</Loading>
    </Errored>
  );
}

export function Modal(props: { title: string; onClose?: () => void; children: JSX.Element }) {
  return (
    <div
      class="modal-backdrop"
      onClick={(e) => e.target === e.currentTarget && props.onClose?.()}
      onKeyDown={(e) => e.key === "Escape" && props.onClose?.()}
    >
      <Show when={props.onClose}>{(close) => <BackCloses onClose={close()} />}</Show>
      <div class="modal" role="dialog" aria-modal="true" aria-label={props.title}>
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </div>
  );
}

/** A switch row: title and description on the left, toggle on the right. */
export function Toggle(props: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label class="toggle-row">
      <span class="toggle-text">
        <strong>{props.title}</strong>
        <span class="muted small">{props.description}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        class="switch"
        checked={props.checked}
        onChange={(e) => {
          // The box shows what is saved: it flips when `checked` does, not before.
          // A refused change then leaves it where it was.
          const el = e.currentTarget;
          const next = el.checked;
          el.checked = props.checked;
          props.onChange(next);
        }}
      />
    </label>
  );
}
