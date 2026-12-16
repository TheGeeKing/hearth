// The keyboard shortcuts of the chat. One table says which key does what: it
// drives the listener and the help window, so that they cannot disagree.
import { createSignal } from "solid-js";
import type { RoomSummary } from "./api";
import { openRoom, openSettings, startChat } from "./navigation";
import { roomKeys } from "./roomKeys";

export type Chord = { key: string; ctrl?: boolean; alt?: boolean; shift?: boolean };

/** What a shortcut can see of the chat. */
export type ShortcutContext = {
  rooms: readonly RoomSummary[];
  /** The open room. */
  selected: string | null;
  /** IDs of the rooms and spaces muted right now. */
  muted: Set<string>;
  /** The rooms of the sidebar as listed, top to bottom. */
  order: () => string[];
};

export type Shortcut = {
  id: string;
  keys: Chord;
  label: string;
  /** Not while the keyboard writes in a box (a key that is also used to write or to leave one). */
  unlessTyping?: boolean;
  /** Leaves the key to whatever else it does. */
  passive?: boolean;
  /** With a window open, it still works to close that window, and only then. */
  closes?: "switcher" | "help";
  /** False when there was nothing to do: the key is then left alone. */
  run: (context: ShortcutContext) => boolean | void;
};

const [switcherOpen, setSwitcherOpen] = createSignal(false);
const [helpOpen, setHelpOpen] = createSignal(false);
export { switcherOpen, helpOpen };
export const closeSwitcher = () => setSwitcherOpen(false);
export const closeHelp = () => setHelpOpen(false);
/** The switcher replaces the help, and the other way round: one window of the two. */
export const toggleSwitcher = () => {
  setHelpOpen(false);
  setSwitcherOpen((open) => !open);
};
export const toggleHelp = () => {
  setSwitcherOpen(false);
  setHelpOpen((open) => !open);
};
/** Close both (when switching account). */
export function resetShortcuts() {
  setSwitcherOpen(false);
  setHelpOpen(false);
}

/** The room `delta` places after `selected` in `order` (before, when negative); none past the ends. */
export function neighbour(order: readonly string[], selected: string | null, delta: 1 | -1): string | null {
  if (order.length === 0) return null;
  const at = selected === null ? -1 : order.indexOf(selected);
  // Not in the list (filtered out, or nothing open): start from the end that is asked for.
  const to = at < 0 ? (delta > 0 ? 0 : order.length - 1) : at + delta;
  return order[to] ?? null;
}

/** The next room with something unread, round the list. Rooms muted, invitations and the open one don't count. */
export function neighbourUnread(
  order: readonly string[],
  rooms: readonly RoomSummary[],
  muted: Set<string>,
  selected: string | null,
  delta: 1 | -1,
): string | null {
  const byId = new Map(rooms.map((r) => [r.room_id, r]));
  const unread = (id: string) => {
    const r = byId.get(id);
    return (
      !!r &&
      id !== selected &&
      !r.is_invite &&
      !r.is_knocked &&
      !muted.has(id) &&
      (r.unread_notifications > 0 || r.unread_mentions > 0 || r.marked_unread)
    );
  };
  const n = order.length;
  const at = selected === null ? -1 : order.indexOf(selected);
  for (let i = 1; i <= n; i++) {
    const to = at < 0 ? (delta > 0 ? i - 1 : n - i) : (((at + delta * i) % n) + n) % n;
    if (unread(order[to])) return order[to];
  }
  return null;
}

function go(id: string | null): boolean {
  if (id === null) return false;
  openRoom(id);
  return true;
}

export const SHORTCUTS: Shortcut[] = [
  { id: "switcher", keys: { key: "k", ctrl: true }, label: "Go to a room or a person", closes: "switcher", run: toggleSwitcher },
  { id: "settings", keys: { key: ",", ctrl: true }, label: "Open the settings", run: () => openSettings() },
  { id: "help", keys: { key: "/", ctrl: true }, label: "Show the keyboard shortcuts", closes: "help", run: toggleHelp },
  {
    id: "previous",
    keys: { key: "ArrowUp", alt: true },
    label: "Previous room in the list",
    run: (c) => go(neighbour(c.order(), c.selected, -1)),
  },
  {
    id: "next",
    keys: { key: "ArrowDown", alt: true },
    label: "Next room in the list",
    run: (c) => go(neighbour(c.order(), c.selected, 1)),
  },
  {
    id: "previous-unread",
    keys: { key: "ArrowUp", alt: true, shift: true },
    label: "Previous room with unread messages",
    run: (c) => go(neighbourUnread(c.order(), c.rooms, c.muted, c.selected, -1)),
  },
  {
    id: "next-unread",
    keys: { key: "ArrowDown", alt: true, shift: true },
    label: "Next room with unread messages",
    run: (c) => go(neighbourUnread(c.order(), c.rooms, c.muted, c.selected, 1)),
  },
  { id: "new-chat", keys: { key: "N", ctrl: true, shift: true }, label: "Start a chat", run: () => startChat() },
  {
    id: "find",
    keys: { key: "f", ctrl: true },
    label: "Search the messages of this room",
    run: () => {
      const keys = roomKeys();
      if (!keys) return false;
      keys.find();
    },
  },
  {
    id: "read",
    keys: { key: "Escape" },
    label: "Mark this room as read",
    unlessTyping: true,
    passive: true,
    run: () => roomKeys()?.markRead() ?? false,
  },
];

const sameKey = (chord: string, key: string) =>
  chord.length === 1 && key.length === 1 ? chord.toLowerCase() === key.toLowerCase() : chord === key;

/** Whether the keys held are exactly the chord: `e.key`, so that it follows the layout. */
export const matches = (chord: Chord, e: KeyboardEvent) =>
  sameKey(chord.key, e.key) &&
  !!chord.ctrl === e.ctrlKey &&
  !!chord.alt === e.altKey &&
  !!chord.shift === e.shiftKey &&
  !e.metaKey;

/** The keyboard writes into this: a box for text, or a field one is edited in. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * The shortcut a key press means, if it is for us. `layers` is how many windows
 * were open when the key went down.
 */
export function shortcutFor(e: KeyboardEvent, layers: number): Shortcut | null {
  // Taken already, held down, or part of writing a character (an input method, or
  // AltGr, with which French and German keyboards type @, {, [ and others).
  if (e.defaultPrevented || e.isComposing || e.repeat || e.getModifierState("AltGraph")) return null;
  const found = SHORTCUTS.find((s) => matches(s.keys, e));
  if (!found) return null;
  if (layers > 0 && !(found.closes === "switcher" ? switcherOpen() : found.closes === "help" ? helpOpen() : false)) {
    return null;
  }
  if (found.unlessTyping && isTyping(e.target)) return null;
  return found;
}

/** The keys as written on a key cap: "Ctrl+Shift+N". */
export function keyLabel({ key, ctrl, alt, shift }: Chord): string {
  const name =
    key === "ArrowUp" ? "↑" : key === "ArrowDown" ? "↓" : key === "Escape" ? "Esc" : key.length === 1 ? key.toUpperCase() : key;
  return [ctrl && "Ctrl", alt && "Alt", shift && "Shift", name].filter(Boolean).join("+");
}
