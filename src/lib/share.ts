import { showToast } from "./toast";

// matrix.to links and the clipboard: what "Share" puts there.

/** The server part of a room or user ID (`!abc:example.org` → `example.org`). */
const serverOf = (id: string) => id.slice(id.indexOf(":") + 1);

/** A link to one message, for people in the room. */
export function messageLink(roomId: string, eventId: string) {
  return `https://matrix.to/#/${encodeURIComponent(roomId)}/${encodeURIComponent(eventId)}?via=${encodeURIComponent(serverOf(roomId))}`;
}

/** A link to a user's profile. */
export const profileLink = (userId: string) => `https://matrix.to/#/${encodeURIComponent(userId)}`;

export const copyText = (text: string) => navigator.clipboard.writeText(text);

/** Copy from a menu, then say so ("Link copied"). Rejects when it could not: the menu says that. */
export const copyAndSay = (text: string, said: string) => copyText(text).then(() => void showToast(said));
