// GIFs starred in the picker or in a chat, to send again. Kept per account in
// this webview (localStorage). One from an encrypted room holds the key to its
// file, so signing out deletes them, as it does drafts.
import { createSignal, flush } from "solid-js";
import type { Gif, GifProvider, Media } from "./api";

export type FavouriteGif =
  /** Found with the picker. */
  | { kind: "provider"; provider: GifProvider; gif: Gif }
  /** Posted as a link. */
  | { kind: "link"; url: string }
  /** Posted as a file. */
  | { kind: "media"; media: Media };

const PREFIX = "hearth.favourite-gifs.";
/** Matrix user ID of the account on screen. */
let owner = "";
export function setFavouriteGifsOwner(userId: string) {
  owner = userId;
}

/** Lists read from storage, by user ID. */
const saved = new Map<string, FavouriteGif[]>();
function read(userId: string): FavouriteGif[] {
  let list = saved.get(userId);
  if (!list) {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(PREFIX + userId) ?? "[]");
      list = Array.isArray(raw) ? raw : [];
    } catch {
      list = [];
    }
    saved.set(userId, list);
  }
  return list;
}

/** Lists changed since the app started, by user ID. */
const [changed, setChanged] = createSignal<Record<string, FavouriteGif[]>>({});

/** The latest starred first. */
export const favouriteGifs = (): FavouriteGif[] => changed()[owner] ?? read(owner);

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
  const userId = owner;
  setChanged((all) => ({ ...all, [userId]: next }));
  // Two changes in one tick must build on each other.
  flush();
  try {
    localStorage.setItem(PREFIX + userId, JSON.stringify(next));
  } catch {
    // Storage full or unavailable: the change lasts until the app closes.
  }
}

/** Delete an account's favourites. Other accounts keep theirs. */
export function clearFavouriteGifs(userId: string) {
  saved.delete(userId);
  setChanged(({ [userId]: _, ...rest }) => rest);
  flush();
  try {
    localStorage.removeItem(PREFIX + userId);
  } catch {
    // Storage unavailable: there is nothing to delete.
  }
}
