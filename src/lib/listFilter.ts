// What the sidebar leaves out, if anything: a test on a room. Nothing is
// filtered until something sets it. The chip chosen lives in the preferences;
// the text typed belongs to the account.
import { createSignal } from "solid-js";
import type { RoomSummary } from "./api";
import { fold } from "./findPeople";
import { prefs, type ListChip } from "./prefs";
import { matchText, MATCH, namesOf } from "./switcher";

export type RoomFilter = (room: RoomSummary) => boolean;

/** A filter set from outside, which takes the place of the one the chips and the text make. */
const [override, setOverride] = createSignal<RoomFilter | null>(null);

/** Set the filter, or clear it with `null`. */
export const setListFilter = (next: RoomFilter | null) => void setOverride(() => next);

/** What the filter needs to know of the chat. Not state: read where the filter is used, which follows it. */
type Source = { open: () => string | null; muted: () => Set<string>; view: () => string };
let source: Source | null = null;

/** The row above the list says where the open room, the muted rooms and the view are. Returns how to let go. */
export function bindListFilter(next: Source): () => void {
  source = next;
  return () => {
    if (source === next) source = null;
  };
}

/** The chip in force: the Rooms view lists no people. */
export const chipFor = (chip: ListChip, view: string): ListChip => (chip === "people" && view === "rooms" ? "all" : chip);

const [text, setText] = createSignal("");

/** What is typed in the box above the list. */
export const listFilterText = text;
export const setListFilterText = (next: string) => void setText(next);

/** Forget it, and the text with it (when switching account). */
export function resetListFilter() {
  setListFilter(null);
  setText("");
}

/** The rooms that pass, or `null` when every room is listed. Follows the chip, the text and the chat. */
export const listFilter = (): RoomFilter | null =>
  override() ??
  (source
    ? buildFilter({
        chip: chipFor(prefs().listFilter, source.view()),
        text: text(),
        open: source.open(),
        muted: source.muted(),
      })
    : null);

const isUnread = (r: RoomSummary, muted: Set<string>) =>
  !muted.has(r.room_id) && (r.unread_notifications > 0 || r.unread_mentions > 0 || r.marked_unread);

/**
 * The test for a chip and a text together: a room must pass both. Invitations pass
 * "All" and "Unread". The open room is always listed, or reading it would make it
 * vanish from "Unread". `null` when nothing is left out.
 */
export function buildFilter(options: {
  chip: ListChip;
  text: string;
  /** The open room. */
  open: string | null;
  muted: Set<string>;
}): RoomFilter | null {
  const typed = fold(options.text).trim();
  if (options.chip === "all" && !typed) return null;
  const byChip = (r: RoomSummary): boolean => {
    switch (options.chip) {
      case "all":
        return true;
      case "unread":
        return r.is_invite || isUnread(r, options.muted);
      case "favourites":
        return r.favourite;
      case "people":
        return r.is_dm;
    }
  };
  const byText = (r: RoomSummary) => !typed || namesOf(r).some((n) => matchText(n, typed) > MATCH.none);
  return (r) => r.room_id === options.open || (byChip(r) && byText(r));
}
