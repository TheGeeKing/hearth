// Short messages that come and go by themselves: "Link copied", or why an
// action started from a menu didn't work. `Toasts` draws them.
import { createSignal } from "solid-js";

export type ToastKind = "info" | "error";
export type Toast = { id: number; kind: ToastKind; text: string };

/** An error takes longer to read, and matters more. */
const SHOWN_MS: Record<ToastKind, number> = { info: 4_000, error: 10_000 };
const MAX_SHOWN = 3;

const [toasts, setToasts] = createSignal<Toast[]>([]);
export { toasts };

const timers = new Map<number, ReturnType<typeof setTimeout>>();
let lastId = 0;

/** Show a message. The same text again replaces the one on screen. Returns its ID. */
export function showToast(text: string, kind: ToastKind = "info"): number {
  const id = ++lastId;
  setToasts((all) => [...all.filter((t) => t.text !== text), { id, kind, text }].slice(-MAX_SHOWN));
  timers.set(
    id,
    setTimeout(() => dismissToast(id), SHOWN_MS[kind]),
  );
  return id;
}

/** "Could not change the tag: <reason>". */
export function showError(what: string, reason?: unknown): number {
  const why = reason instanceof Error ? reason.message : String(reason ?? "");
  return showToast(why ? `${what}: ${why}` : what, "error");
}

export function dismissToast(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  setToasts((all) => all.filter((t) => t.id !== id));
}

/** Take every message away (when switching account). */
export function resetToasts() {
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
  setToasts([]);
}
