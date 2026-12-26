// Unsent composer text, kept per account, room and thread so it survives
// switching rooms and restarting the app. It can be from an encrypted room, so it is
// saved encrypted (see `privateData`), and signing out deletes it.

import { createSignal } from "solid-js";
import { closePrivate, dropOldValue, isOpen, oldValue, openPrivate, savePrivate, type Owner } from "./privateData";

/** Where older versions kept drafts, as plain text in this webview (localStorage). */
const OLD_PREFIX = "hearth.draft.";

/** Drafts by place, for each account by user ID. */
const all = new Map<string, Map<string, string>>();

/** Places changed while the saved drafts could not be read, for each account. */
const unsaved = new Map<string, Set<string>>();

/** Matrix user ID of the account on screen. */
let owner = "";

export function setDraftOwner(userId: string) {
  owner = userId;
}

const draftsOf = (userId: string) => {
  let drafts = all.get(userId);
  if (!drafts) all.set(userId, (drafts = new Map()));
  return drafts;
};

const save = (userId: string) =>
  savePrivate("drafts", userId, JSON.stringify(Object.fromEntries(draftsOf(userId))));

const place = (roomId: string, threadId?: string | null) => (threadId ? `${roomId}|${threadId}` : roomId);

/**
 * The old plain drafts of an account: where each is in localStorage, and its place.
 * Those from before drafts had an account go to the first one that opens.
 */
function oldDrafts(userId: string): [key: string, place: string][] {
  try {
    const mine = `${OLD_PREFIX}${userId}/`;
    return Object.keys(localStorage).flatMap((k): [string, string][] => {
      if (k.startsWith(mine)) return [[k, k.slice(mine.length)]];
      // Room IDs start with "!", user IDs with "@".
      return k.startsWith(`${OLD_PREFIX}!`) ? [[k, k.slice(OLD_PREFIX.length)]] : [];
    });
  } catch {
    return [];
  }
}

function parse(saved: string | null): [string, string][] {
  try {
    const drafts: unknown = JSON.parse(saved ?? "{}");
    return Object.entries(drafts ?? {}).filter((d): d is [string, string] => typeof d[1] === "string");
  } catch {
    return [];
  }
}

/** Read an account's drafts, before its chat opens. */
export async function openDrafts({ account_id, user_id }: Owner) {
  if (isOpen("drafts", user_id)) return;
  const drafts = new Map(parse(await openPrivate("drafts", { account_id, user_id })));
  // An account's own draft comes before one of unknown owner.
  const ofUnknown = ([key]: [string, string]) => Number(key.startsWith(`${OLD_PREFIX}!`));
  const old = oldDrafts(user_id).sort((a, b) => ofUnknown(a) - ofUnknown(b));
  for (const [key, at] of old) if (!drafts.has(at)) drafts.set(at, oldValue(key) ?? "");
  // What was written while they could not be read is newer.
  const changed = unsaved.get(user_id) ?? new Set();
  const inMemory = all.get(user_id);
  for (const at of changed) {
    const text = inMemory?.get(at);
    if (text === undefined) drafts.delete(at);
    else drafts.set(at, text);
  }
  all.set(user_id, drafts);
  if (!isOpen("drafts", user_id) || (!old.length && !changed.size)) return;
  unsaved.delete(user_id);
  // The plain ones go only once the encrypted ones are on disk.
  if (await save(user_id)) for (const [key] of old) dropOldValue(key);
}

export function loadDraft(roomId: string, threadId?: string | null): string {
  return draftsOf(owner).get(place(roomId, threadId)) ?? "";
}

export function saveDraft(roomId: string, threadId: string | null | undefined, text: string) {
  const drafts = draftsOf(owner);
  const at = place(roomId, threadId);
  if ((drafts.get(at) ?? "") === text) return;
  if (text.trim() === "") drafts.delete(at);
  else drafts.set(at, text);
  if (!isOpen("drafts", owner)) unsaved.set(owner, (unsaved.get(owner) ?? new Set()).add(at));
  void save(owner);
}

/** A draft that text came back to because it could not be sent, what it holds now, and why. */
export type Returned = { roomId: string; threadId: string | null; text: string; reason: string };
const [returned, setReturned] = createSignal<Returned | null>(null);
export { returned };

/**
 * Put a message that could not be sent back into its draft, above anything
 * written there since. The message box open on that room or thread, if any,
 * shows it: not always the one that sent it.
 */
export function returnToDraft(roomId: string, threadId: string | null, text: string, reason: string) {
  const since = loadDraft(roomId, threadId);
  const whole = since ? `${text}\n${since}` : text;
  saveDraft(roomId, threadId, whole);
  setReturned({ roomId, threadId, text: whole, reason });
}

/**
 * Delete an account's drafts, and plain ones older versions saved: whose they are
 * is unknown. Other accounts keep theirs.
 */
export function clearDrafts(userId: string) {
  closePrivate("drafts", userId);
  all.delete(userId);
  unsaved.delete(userId);
  for (const [key] of oldDrafts(userId)) dropOldValue(key);
}
