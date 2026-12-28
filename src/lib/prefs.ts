// Interface preferences kept in this webview (localStorage). Preferences that
// need the backend (GIF providers, keys) live in settings.rs instead.
import { createSignal, flush } from "solid-js";

/** When animated pictures (GIF, animated WebP) play in the timeline. */
export type AnimatedImages = "always" | "hover" | "click";

/** What opens a picture outside of Hearth. */
export type ImageOpener = "app" | "browser";

/** How the spaces on the left rail are ordered. */
export type SpaceSort = "manual" | "recent";

/** Order of the rooms and DMs in the sidebar. */
export type RoomSort = "recent" | "unread" | "az" | "custom";

/** Light or dark, or whichever the system uses. */
export type ThemeChoice = "system" | "light" | "dark";

/** What the row of chips above the room list keeps: everything, or one kind of conversation. */
export type ListChip = "all" | "unread" | "favourites" | "people";

export type TextSize = "small" | "default" | "large" | "larger";

// public/theme.js reads `theme`, `textSize` and `compact` before the app loads.
export type Prefs = {
  theme: ThemeChoice;
  textSize: TextSize;
  /** Less space between messages and between rooms. */
  compact: boolean;
  roomSort: RoomSort;
  /** Room IDs in the order the user dragged them (custom sort). */
  roomOrder: string[];
  /** The chip chosen above the room list. */
  listFilter: ListChip;
  /** Spaces follow the order dragged on the rail, or the latest message. */
  spaceSort: SpaceSort;
  /** Space IDs in the order the user dragged them (manual sort). */
  spaceOrder: string[];
  /**
   * Animated pictures play always, while hovered, or when their badge is
   * clicked. Otherwise they show a still frame, which also uses far less memory.
   */
  animatedImages: AnimatedImages;
  /** Where the image viewer opens a picture: the system's photo app, or the browser. */
  openImagesIn: ImageOpener;
  /** Sub-spaces folded in the sidebar, by space ID. */
  collapsedSpaces: string[];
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
  /** Who has read a message: a stack of profile pictures, or a line of text. */
  readByStyle: "avatars" | "text";
  /** Size in px of the pictures in the "seen by" stack. */
  readByAvatarSize: number;
  /** Tell the room when you are typing. */
  sendTyping: boolean;
  /** Keep an encrypted index of your messages, to search them. */
  searchIndex: boolean;
  /** Also read the last months of each room in the background, to index them. */
  searchHistory: boolean;
};

const KEY = "prefs";
const DEFAULTS: Prefs = {
  theme: "system",
  textSize: "default",
  compact: false,
  roomSort: "recent",
  roomOrder: [],
  listFilter: "all",
  spaceSort: "manual",
  spaceOrder: [],
  animatedImages: "hover",
  openImagesIn: "app",
  collapsedSpaces: [],
  hideSpaceRooms: false,
  linkPreviews: true,
  encryptedLinkPreviews: false,
  encryptedPreviewNoticeDismissed: false,
  readByStyle: "avatars",
  readByAvatarSize: 16,
  sendTyping: true,
  searchIndex: true,
  searchHistory: true,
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
  setPrefs((p) => ({ ...p, [key]: value }));
  // Two changes in one tick must build on each other, and the stored copy is the committed one.
  flush();
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs()));
  } catch {
    // Storage unavailable: the choice lasts until the app closes.
  }
}
