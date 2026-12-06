// Unsent composer text, kept per room (and per thread) so it survives
// switching rooms and restarting the app.

const PREFIX = "hearth.draft.";

const key = (roomId: string, threadId?: string | null) =>
  `${PREFIX}${roomId}${threadId ? `|${threadId}` : ""}`;

export function loadDraft(roomId: string, threadId?: string | null): string {
  try {
    return localStorage.getItem(key(roomId, threadId)) ?? "";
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
