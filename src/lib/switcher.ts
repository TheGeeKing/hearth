// The quick switcher's search: which rooms a few typed letters mean, best
// first. Pure, so the ranking can be tested without a screen.
import type { RoomSummary } from "./api";
import { fold } from "./findPeople";
import { localpart, roomName } from "./people";

export type Place = { room: RoomSummary; score: number };

/** How well a text matches, best last. */
export const MATCH = { none: 0, typo: 1, contains: 2, word: 3, starts: 4, exact: 5 } as const;

/** Most places the switcher lists. */
export const MAX_PLACES = 8;

/** The shortest text that may have a typo and still match. */
const TYPO_MIN_LENGTH = 4;

const words = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether the two texts are at most one edit apart: a letter added, dropped, changed, or two swapped. */
export function oneEditApart(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  if (restA.length === restB.length) {
    // Changed, or two next to each other swapped.
    if (restA.slice(1) === restB.slice(1)) return true;
    return restA.length >= 2 && restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2);
  }
  // One longer: dropping its letter must give the other.
  return restA.length > restB.length ? restA.slice(1) === restB : restB.slice(1) === restA;
}

/** How well `query` (already folded) matches one folded `text`. */
export function matchText(text: string, query: string): number {
  if (!query || !text) return MATCH.none;
  if (text === query) return MATCH.exact;
  if (text.startsWith(query)) return MATCH.starts;
  const wanted = words(query);
  const have = words(text);
  // Every word typed starts a word of the text, in any order: "club book".
  if (wanted.length > 0 && wanted.every((w) => have.some((h) => h.startsWith(w)))) return MATCH.word;
  if (text.includes(query)) return MATCH.contains;
  if (query.length >= TYPO_MIN_LENGTH && (oneEditApart(text, query) || have.some((h) => oneEditApart(h, query)))) {
    return MATCH.typo;
  }
  return MATCH.none;
}

/** What a room may be found by: its name as shown, its real name, the person of a DM, its addresses. */
export function namesOf(room: RoomSummary): string[] {
  const names = [roomName(room), room.name];
  if (room.dm_user) names.push(localpart(room.dm_user));
  for (const alias of room.aliases) names.push(alias.replace(/^#/, ""));
  return [...new Set(names.map(fold).filter(Boolean))];
}

/** Joined rooms first, then the ones we only ask about or are invited to. */
const kind = (r: RoomSummary) => (r.is_invite ? 2 : r.is_knocked ? 1 : 0);

/**
 * The rooms a text means, best first. `recent` holds room IDs, the latest first:
 * what ties go by, and what an empty text lists. Invitations never come above
 * joined rooms of the same match, nor a conversation its person has left.
 */
export function findPlaces(rooms: readonly RoomSummary[], query: string, recent: readonly string[]): Place[] {
  const typed = fold(query).trim();
  const seen = (r: RoomSummary) => {
    const at = recent.indexOf(r.room_id);
    return at < 0 ? Infinity : at;
  };
  const places: Place[] = [];
  for (const room of rooms) {
    const score = typed ? Math.max(0, ...namesOf(room).map((n) => matchText(n, typed))) : MATCH.exact;
    if (score > 0) places.push({ room, score });
  }
  const gone = (r: RoomSummary) => (r.is_empty || r.former_user ? 1 : 0);
  return places.sort(
    (a, b) =>
      // Without a text there is nothing to match: the kind and what was opened last decide.
      (typed ? b.score - a.score : 0) ||
      kind(a.room) - kind(b.room) ||
      gone(a.room) - gone(b.room) ||
      seen(a.room) - seen(b.room) ||
      (b.room.last_activity ?? 0) - (a.room.last_activity ?? 0),
  );
}
