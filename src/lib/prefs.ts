// Interface preferences kept in this webview (localStorage). Preferences that
// need the backend (GIF providers, keys) live in settings.rs instead.
import { createSignal } from "solid-js";

export type Prefs = {
  /** The Rooms view only lists rooms that don't belong to a joined space. */
  hideSpaceRooms: boolean;
  /** Show a preview card under messages that contain a link. */
  linkPreviews: boolean;
  /**
   * Also preview links in end-to-end encrypted rooms. Off by default: the
   * homeserver fetches each preview, so it would learn the links of messages
   * it otherwise can't read.
   */
  encryptedLinkPreviews: boolean;
  /** The "previews are off in encrypted rooms" notice was closed. */
  encryptedPreviewNoticeDismissed: boolean;
};

const KEY = "prefs";
const DEFAULTS: Prefs = {
  hideSpaceRooms: false,
  linkPreviews: true,
  encryptedLinkPreviews: false,
  encryptedPreviewNoticeDismissed: false,
};

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

const [prefs, setPrefs] = createSignal<Prefs>(load());
export { prefs };

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  const next = { ...prefs(), [key]: value };
  setPrefs(next);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: the choice lasts until the app closes.
  }
}
