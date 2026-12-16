import { showToast } from "./toast";

// matrix.to links and the clipboard: what the "Copy link" entries put there.
// Links to rooms and messages come from the backend (`roomLink`, `messageLink`).

/** A link to a user's profile. */
export const profileLink = (userId: string) => `https://matrix.to/#/${encodeURIComponent(userId)}`;

export const copyText = (text: string) => navigator.clipboard.writeText(text);

/** Copy from a menu, then say so ("Link copied"). Rejects when it could not: the menu says that. */
export const copyAndSay = (text: string, said: string) => copyText(text).then(() => void showToast(said));
