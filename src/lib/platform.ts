// Which kind of device the app runs on. The Android build uses the same
// frontend as the desktop one; a few desktop-only things are skipped there.

/** True in the Android app (and any Android browser). */
export const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/** Phones have no tray or "close to tray", and update through the system's installer. */
export const isMobile = isAndroid;

/** Widths up to this show one pane at a time (list, then conversation). Keep in sync with App.css. */
export const NARROW_QUERY = "(max-width: 700px)";

/** Nothing to hover with, as on a tablet: actions have to be reachable without it. */
export const isTouch = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches;

/** The window is narrow enough for the single-pane layout. */
export const isNarrow = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(NARROW_QUERY).matches;

/**
 * Where the system keeps Hearth's secrets, as people there know it. The webview
 * names the system it runs on.
 */
export function credentialStore(agent = navigator.userAgent): string {
  if (/windows/i.test(agent)) return "the Windows Credential Manager";
  if (/linux|x11/i.test(agent)) return "your desktop's keyring (GNOME Keyring or KWallet)";
  return "your system's credential store";
}
