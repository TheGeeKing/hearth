// The pages of the settings screen, and what its search finds on them.
import { isMobile } from "../lib/platform";
export type PageId =
  | "account"
  | "sessions"
  | "backup"
  | "privacy"
  | "appearance"
  | "notifications"
  | "rooms"
  | "messages"
  | "gifs"
  | "stickers"
  | "about";

export type Page = { id: PageId; label: string };

export const NAV: { heading: string; pages: Page[] }[] = [
  {
    heading: "User settings",
    pages: [
      { id: "account", label: "My account" },
      { id: "sessions", label: "Sessions" },
      { id: "backup", label: "Key backup" },
      { id: "privacy", label: "Privacy" },
    ],
  },
  {
    heading: "App settings",
    pages: [
      { id: "appearance", label: "Appearance" },
      { id: "notifications", label: isMobile ? "Notifications" : "Notifications & tray" },
      { id: "rooms", label: "Rooms & spaces" },
      { id: "messages", label: "Messages & search" },
      { id: "gifs", label: "GIFs" },
      { id: "stickers", label: "Stickers & emoji" },
      { id: "about", label: "About & updates" },
    ],
  },
];

export const pageLabel = (id: PageId) =>
  NAV.flatMap((group) => group.pages).find((p) => p.id === id)!.label;

/** A setting: `title` is how the text in front of it starts on its page. */
export type Entry = { page: PageId; title: string; words?: string };

const ENTRIES: Entry[] = [
  { page: "account", title: "Display name", words: "nickname profile rename" },
  { page: "account", title: "Change picture", words: "avatar photo profile image" },
  { page: "account", title: "Password", words: "change security" },
  { page: "account", title: "Device ID", words: "session" },
  { page: "account", title: "Sign out", words: "log out disconnect" },
  { page: "sessions", title: "Sessions", words: "devices verify sign out rename" },
  { page: "backup", title: "Recovery", words: "key encryption restore" },
  { page: "backup", title: "Key backup", words: "encryption" },
  { page: "privacy", title: "Let others see when you are typing", words: "notice indicator" },
  { page: "privacy", title: "Private read receipts", words: "seen hide" },
  { page: "privacy", title: "Show link previews", words: "url cards" },
  { page: "privacy", title: "Link previews in encrypted rooms", words: "url cards" },
  { page: "privacy", title: "Ignored people", words: "block blocked users unignore" },
  { page: "appearance", title: "Theme", words: "dark light mode colours colors" },
  { page: "appearance", title: "Text size", words: "font bigger smaller zoom" },
  { page: "appearance", title: "Compact mode", words: "density spacing" },
  { page: "notifications", title: "Desktop notifications", words: "pop-up alerts" },
  { page: "notifications", title: "Show message text", words: "hide private content body preview encrypted" },
  { page: "notifications", title: "Keep running in the system tray", words: "close background quit" },
  { page: "notifications", title: "Notifications for this account", words: "push rules mute" },
  { page: "notifications", title: "Chats with one other person", words: "dm direct messages" },
  { page: "notifications", title: "Group rooms", words: "" },
  { page: "notifications", title: "Mentions of you", words: "ping" },
  { page: "notifications", title: "@room mentions", words: "ping everyone" },
  { page: "notifications", title: "Invitations", words: "invites" },
  { page: "notifications", title: "Reactions", words: "emoji" },
  { page: "notifications", title: "Room upgrades" },
  { page: "notifications", title: "Messages from bots", words: "notices bridges" },
  { page: "notifications", title: "Keywords", words: "words highlight" },
  { page: "rooms", title: "Order of spaces", words: "sort" },
  { page: "rooms", title: "Hide rooms that belong to a space" },
  { page: "messages", title: "Seen by", words: "read receipts pictures" },
  { page: "messages", title: "Picture size", words: "seen by read receipts" },
  { page: "messages", title: "Search your messages", words: "index" },
  { page: "messages", title: "Index older messages", words: "search history" },
  { page: "gifs", title: "Animated images", words: "autoplay play" },
  { page: "gifs", title: "GIPHY", words: "api key" },
  { page: "gifs", title: "KLIPY", words: "api key" },
  { page: "gifs", title: "Default provider" },
  { page: "gifs", title: "Content rating", words: "filter" },
  { page: "gifs", title: "How GIFs are sent", words: "upload link" },
  { page: "stickers", title: "Open the pack store", words: "stickers emoji custom" },
  { page: "about", title: "Check for updates", words: "version upgrade" },
];

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** The settings every word of the query applies to, the ones named so first. */
export function searchSettings(query: string): Entry[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const inTitle = (e: Entry) => words.every((w) => plain(e.title).includes(w));
  return ENTRIES.filter((e) => {
    const all = plain(`${e.title} ${e.words ?? ""} ${pageLabel(e.page)}`);
    return words.every((w) => all.includes(w));
  }).sort((a, b) => Number(inTitle(b)) - Number(inTitle(a)));
}

/** Every entry the search can find: the e2e tests walk them all. */
export const allSettings: readonly Entry[] = ENTRIES;

/** What a search result brings into view and highlights. */
const BLOCK = ".toggle-row, .settings-field, .settings-key, .profile-field";

/**
 * Show a setting of the page inside `root`: scroll to it, mark it for a moment
 * and focus its control. False while it isn't there, as before the page has loaded.
 */
export function revealSetting(root: Element, title: string): boolean {
  const texts = root.querySelectorAll<HTMLElement>("h2, h3, strong, legend, dt, button, label > span, .settings-field > span");
  // The sample messages of a preview are not settings.
  const found = [...texts].find((el) => !el.closest("[inert]") && el.textContent?.trim().startsWith(title));
  if (!found) return false;
  const block = found.closest<HTMLElement>(BLOCK) ?? found;
  block.scrollIntoView({ block: "center" });
  block.classList.add("setting-found");
  setTimeout(() => block.classList.remove("setting-found"), 2000);
  const control = block.matches("button") ? block : block.querySelector<HTMLElement>("input, select, textarea, button");
  control?.focus({ preventScroll: true });
  return true;
}
