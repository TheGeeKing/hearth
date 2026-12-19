// Small shared UI building blocks.
import { createSignal, Errored, Loading, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { closeOnBack, STAY } from "./lib/backClose";
import { isNarrow, NARROW_QUERY } from "./lib/platform";

/** Mount inside something that opens over the screen: the phone's back button closes it. */
export function BackCloses(props: { onClose: () => unknown }) {
  onSettled(() => {
    let release: (() => void) | undefined;
    // The window can narrow while this stays open: register then too.
    const sync = () => {
      if (isNarrow()) release ??= closeOnBack(() => props.onClose());
    };
    sync();
    const narrow = typeof window.matchMedia === "function" ? window.matchMedia(NARROW_QUERY) : null;
    narrow?.addEventListener("change", sync);
    return () => {
      narrow?.removeEventListener("change", sync);
      release?.();
    };
  });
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

/** What Escape closes, the one on top last. */
const layers: { close: () => void }[] = [];
function closeTopLayer(e: KeyboardEvent) {
  // A menu or a picker inside the layer takes Escape first, and says so.
  if (e.key === "Escape" && !e.defaultPrevented) layers[layers.length - 1]?.close();
}

/** How many windows are open, one on top of the other. */
export const openLayers = () => layers.length;

/**
 * Close on Escape, wherever the focus is. Of several windows on top of each
 * other, only the one opened last closes.
 */
export function useEscape(close: () => void) {
  onSettled(() => {
    const layer = { close };
    if (layers.push(layer) === 1) window.addEventListener("keydown", closeTopLayer);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      if (layers.length === 0) window.removeEventListener("keydown", closeTopLayer);
    };
  });
}

/**
 * Handlers for the area around a window: a click there closes it. Not one that
 * started inside, like a text selection that ends outside.
 */
export function clickOutside(close: () => void) {
  let fromInside = false;
  return {
    onPointerDown: (e: PointerEvent) => {
      fromInside = e.target !== e.currentTarget;
    },
    onClick: (e: MouseEvent) => {
      if (e.target === e.currentTarget && !fromInside) close();
      fromInside = false;
    },
  };
}

const TABBABLE =
  'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

/** What Tab can reach in a window: visible, enabled, and not taken out of the order. */
function tabbable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !(el as HTMLButtonElement).disabled &&
      !(el instanceof HTMLInputElement && el.type === "hidden") &&
      el.getClientRects().length > 0,
  );
}

/** Tab goes round inside the window: from its last control to its first, and back. */
export function keepTabInside(e: KeyboardEvent, window: HTMLElement) {
  if (e.key !== "Tab" || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
  const all = tabbable(window);
  const first = all[0];
  const last = all[all.length - 1];
  if (!first || !last) {
    e.preventDefault();
    window.focus();
    return;
  }
  const at = document.activeElement;
  const [from, to] = e.shiftKey ? [first, last] : [last, first];
  if (at === from || at === window || !window.contains(at)) {
    // The window itself comes before its first control.
    if (e.shiftKey || at !== window) {
      e.preventDefault();
      to.focus();
    }
  }
}

/** A window over the page. It takes the keyboard, and gives its content the place to put it. */
export function Dialog(props: { label: string; class?: string; onClose?: () => void; children: JSX.Element }) {
  let dialog!: HTMLDivElement;
  const close = () => props.onClose?.();
  // Closed, it gives the keyboard back where it was, unless closing took it somewhere else.
  const before = document.activeElement;
  onCleanup(() =>
    queueMicrotask(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus();
    }),
  );
  const outside = clickOutside(close);
  useEscape(close);
  onSettled(() => {
    // `autofocus` only works while the page loads: do it here.
    if (!dialog.contains(document.activeElement)) (dialog.querySelector<HTMLElement>("[autofocus]") ?? dialog).focus();
  });
  return (
    <div class="modal-backdrop" onPointerDown={outside.onPointerDown} onClick={outside.onClick}>
      {/* A window that can't be closed still takes Back, so nothing under it closes. */}
      <BackCloses onClose={() => (props.onClose ? props.onClose() : STAY)} />
      <div class={["modal", props.class]} role="dialog"
        aria-modal="true"
        aria-label={props.label}
        tabindex={-1}
        ref={dialog}
        onKeyDown={(e) => keepTabInside(e, dialog)}
      >
        {props.children}
      </div>
    </div>
  );
}

export function Modal(props: { title: string; onClose?: () => void; children: JSX.Element }) {
  return (
    <Dialog label={props.title} onClose={props.onClose}>
      <h2>{props.title}</h2>
      {props.children}
    </Dialog>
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
