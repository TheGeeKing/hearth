// GIFs starred in the picker or in a chat, to send again. One from an encrypted room
// holds the key to its file, so they are saved encrypted, per account (see
// `privateData`), and signing out deletes them, as it does drafts.
import { createSignal, flush } from "solid-js";
import type { Gif, GifProvider, Media } from "./api";
import { closePrivate, dropOldValue, isOpen, oldValue, openPrivate, savePrivate, type Owner } from "./privateData";

export type FavouriteGif =
  /** Found with the picker. */
  | { kind: "provider"; provider: GifProvider; gif: Gif }
  /** Posted as a link. */
  | { kind: "link"; url: string }
  /** Posted as a file. */
  | { kind: "media"; media: Media };

/** Where older versions kept them, in the clear in this webview (localStorage). */
const OLD_PREFIX = "hearth.favourite-gifs.";
/** Matrix user ID of the account on screen. */
let owner = "";
export function setFavouriteGifsOwner(userId: string) {
  owner = userId;
}

/** The lists of the accounts opened since the app started, by user ID. */
const [lists, setLists] = createSignal<Record<string, FavouriteGif[]>>({});
const NONE: FavouriteGif[] = [];
/**
 * Changes made while the saved list could not be read, for each account: by ID, the
 * GIF that was added or null for one taken out, the latest change last.
 */
const unsaved = new Map<string, Map<string, FavouriteGif | null>>();

/** Null when there is no list, or none that can be read. */
function parse(saved: string | null): FavouriteGif[] | null {
  try {
    const list: unknown = JSON.parse(saved ?? "null");
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function set(userId: string, list: FavouriteGif[]) {
  setLists((all) => ({ ...all, [userId]: list }));
  // Two changes in one tick must build on each other.
  flush();
}

/** Read an account's favourites, before its chat opens. */
export async function openFavouriteGifs({ account_id, user_id }: Owner) {
  if (isOpen("favourite_gifs", user_id)) return;
  const saved = parse(await openPrivate("favourite_gifs", { account_id, user_id }));
  const oldKey = OLD_PREFIX + user_id;
  const old = oldValue(oldKey);
  // What was changed while the list could not be read is newer.
  const changed = unsaved.get(user_id) ?? new Map<string, FavouriteGif | null>();
  const added = [...changed.values()].filter((f) => f !== null).reverse();
  const list = [...added, ...(saved ?? parse(old) ?? []).filter((f) => !changed.has(favouriteId(f)))];
  set(user_id, list);
  if (!isOpen("favourite_gifs", user_id) || (old === null && !changed.size)) return;
  unsaved.delete(user_id);
  // The plain ones go only once the encrypted ones are on disk.
  if (await savePrivate("favourite_gifs", user_id, JSON.stringify(list))) dropOldValue(oldKey);
}

/** The latest starred first. */
export const favouriteGifs = (): FavouriteGif[] => lists()[owner] ?? NONE;

/**
 * What makes two of them the same GIF: its address. One sent from the picker
 * as a link is therefore the one starred in the picker.
 */
export function favouriteId(f: FavouriteGif): string {
  if (f.kind === "provider") return f.gif.full.url;
  if (f.kind === "link") return f.url;
  try {
    const source = JSON.parse(f.media.src);
    return source.url ?? source.file?.url ?? f.media.src;
  } catch {
    return f.media.src;
  }
}

export const favouriteTitle = (f: FavouriteGif): string => {
  if (f.kind === "provider") return f.gif.title;
  if (f.kind === "media") return f.media.filename;
  return f.url;
};

export const isFavouriteGif = (f: FavouriteGif) => {
  const id = favouriteId(f);
  return favouriteGifs().some((other) => favouriteId(other) === id);
};

export function toggleFavouriteGif(f: FavouriteGif) {
  const id = favouriteId(f);
  const list = favouriteGifs();
  const without = list.filter((other) => favouriteId(other) !== id);
  const next = without.length < list.length ? without : [f, ...list];
  set(owner, next);
  if (!isOpen("favourite_gifs", owner)) {
    const changed = unsaved.get(owner) ?? new Map<string, FavouriteGif | null>();
    changed.delete(id);
    unsaved.set(owner, changed.set(id, next.length > list.length ? f : null));
  }
  void savePrivate("favourite_gifs", owner, JSON.stringify(next));
}

/** Delete an account's favourites. Other accounts keep theirs. */
export function clearFavouriteGifs(userId: string) {
  closePrivate("favourite_gifs", userId);
  setLists(({ [userId]: _, ...rest }) => rest);
  flush();
  unsaved.delete(userId);
  dropOldValue(OLD_PREFIX + userId);
}
