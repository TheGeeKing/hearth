// Small shared UI building blocks.
import { createSignal, type JSX } from "solid-js";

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

export function Modal(props: { title: string; onClose?: () => void; children: JSX.Element }) {
  return (
    <div
      class="modal-backdrop"
      onClick={(e) => e.target === e.currentTarget && props.onClose?.()}
      onKeyDown={(e) => e.key === "Escape" && props.onClose?.()}
    >
      <div class="modal" role="dialog" aria-modal="true" aria-label={props.title}>
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </div>
  );
}
