// Unsent composer text, kept per account, room and thread so it survives
// switching rooms and restarting the app. It is plain text on disk (it can be
// from an encrypted room), so signing out deletes it.

const PREFIX = "hearth.draft.";

/** Matrix user ID of the account on screen. */
let owner = "";

export function setDraftOwner(userId: string) {
  owner = userId;
}

const place = (roomId: string, threadId?: string | null) =>
  threadId ? `${roomId}|${threadId}` : roomId;

const key = (roomId: string, threadId?: string | null) =>
  `${PREFIX}${owner ? `${owner}/` : ""}${place(roomId, threadId)}`;

/** Where older versions kept a draft: no account in the name. */
const legacyKey = (roomId: string, threadId?: string | null) => `${PREFIX}${place(roomId, threadId)}`;

export function loadDraft(roomId: string, threadId?: string | null): string {
  try {
    const saved = localStorage.getItem(key(roomId, threadId));
    if (saved !== null) return saved;
    const old = localStorage.getItem(legacyKey(roomId, threadId));
    if (old === null) return "";
    localStorage.removeItem(legacyKey(roomId, threadId));
    localStorage.setItem(key(roomId, threadId), old);
    return old;
  } catch {
    return "";
  }
}

export function saveDraft(roomId: string, threadId: string | null | undefined, text: string) {
  try {
    if (text.trim() === "") localStorage.removeItem(key(roomId, threadId));
    else localStorage.setItem(key(roomId, threadId), text);
  } catch {
    // Storage full or unavailable: the draft is just not kept.
  }
}

/**
 * Delete an account's drafts, and those older versions saved: whose they are
 * is unknown. Other accounts keep theirs.
 */
export function clearDrafts(userId: string) {
  try {
    for (const k of Object.keys(localStorage)) {
      // Room IDs start with "!", user IDs with "@".
      if (k.startsWith(`${PREFIX}${userId}/`) || k.startsWith(`${PREFIX}!`)) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // Storage unavailable: there is nothing to delete.
  }
}
