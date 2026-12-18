// Text typed in one place that a window opened next should start with: the
// quick switcher hands what was typed to the window that continues the search.
const STALE_MS = 2000;

type Kind = "people" | "explore";

let offered: { kind: Kind; text: string; at: number } | null = null;

/** The next window of this kind starts with `text`. */
export function offerText(kind: Kind, text: string) {
  offered = { kind, text, at: Date.now() };
}

/** What was offered to this kind of window, once. A window that opens much later gets nothing. */
export function takeText(kind: Kind): string {
  const found = offered;
  if (found?.kind !== kind) return "";
  offered = null;
  return Date.now() - found.at < STALE_MS ? found.text : "";
}

/** Forget what was offered (when switching account). */
export const resetPrefill = () => void (offered = null);
