// Drafts and favourite GIFs, kept encrypted by the Rust side (private_data.rs), one
// file per account and kind. The window works on a copy in memory: it is read before
// the chat opens, and every change is written behind it.
import { loadPrivateData, savePrivateData, type PrivateKind } from "./api";

/** The part of a signed-in user that names their files. */
export type Owner = { account_id: string; user_id: string };

const id = (kind: PrivateKind, userId: string) => `${kind}|${userId}`;

/** Account IDs of the files that were read: only those may be written over. */
const opened = new Map<string, string>();
/** The newest value of each file that is not written yet. */
const waiting = new Map<string, string>();
/** The write under way for each file. Resolves to whether the newest value was saved. */
const writing = new Map<string, Promise<boolean>>();

/** Whether this account's data of this kind was read, so that changes to it are saved. */
export const isOpen = (kind: PrivateKind, userId: string) => opened.has(id(kind, userId));

/**
 * Read an account's data. When that fails (a locked keyring, say) what is saved is
 * left alone: changes then last until the app closes, or a later read works.
 */
export async function openPrivate(kind: PrivateKind, owner: Owner): Promise<string | null> {
  try {
    const value = await loadPrivateData(owner.account_id, kind);
    opened.set(id(kind, owner.user_id), owner.account_id);
    return value;
  } catch (e) {
    console.warn(`could not read ${kind}: ${e}`);
    return null;
  }
}

/** Save a value. Changes made while one is being written are written once, the newest. */
export function savePrivate(kind: PrivateKind, userId: string, value: string): Promise<boolean> {
  const key = id(kind, userId);
  const accountId = opened.get(key);
  if (!accountId) return Promise.resolve(false);
  waiting.set(key, value);
  let run = writing.get(key);
  if (!run) {
    run = write(kind, key, accountId).finally(() => writing.delete(key));
    writing.set(key, run);
  }
  return run;
}

async function write(kind: PrivateKind, key: string, accountId: string): Promise<boolean> {
  let saved = false;
  for (let value = waiting.get(key); value !== undefined; value = waiting.get(key)) {
    waiting.delete(key);
    saved = await savePrivateData(accountId, kind, value).then(
      () => true,
      (e) => (console.warn(`could not save ${kind}: ${e}`), false),
    );
  }
  return saved;
}

/** What an older version kept in this webview, in the clear. */
export function oldValue(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function dropOldValue(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage unavailable: there is nothing to delete.
  }
}

/** Stop saving for an account that is signed out. Its files went with its folder. */
export function closePrivate(kind: PrivateKind, userId: string) {
  opened.delete(id(kind, userId));
  waiting.delete(id(kind, userId));
}
