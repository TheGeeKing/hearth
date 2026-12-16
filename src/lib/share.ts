import { openUrl } from "@tauri-apps/plugin-opener";
import { showError, showToast } from "./toast";

// matrix.to links and the clipboard: what the "Copy link" entries put there.
// Links to rooms and messages come from the backend (`roomLink`, `messageLink`).

/** A link to a user's profile. */
export const profileLink = (userId: string) => `https://matrix.to/#/${encodeURIComponent(userId)}`;

/** Open a link in the browser, and say so when the system could not. */
export const openLink = (url: string) =>
  openUrl(url).catch((e) => void showError("Could not open the link", e));

export const copyText = (text: string) => navigator.clipboard.writeText(text);

/** Copy from a menu, then say so ("Link copied"). Rejects when it could not: the menu says that. */
export const copyAndSay = (text: string, said: string) => copyText(text).then(() => void showToast(said));
