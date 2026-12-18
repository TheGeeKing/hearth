// Who the people picker shows: reading Matrix IDs out of text, and matching
// people by name. Aliases are only ever compared here, on this machine.
import type { FoundPerson, RoomSummary } from "./api";
import { aliasOf } from "./people";

const USER_ID = /^@[^\s:]+:(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i;
const MATRIX_TO = /^(https?:\/\/)?matrix\.to\/#\//i;

/**
 * The person a text names in full: `@name:server.org`, or a matrix.to or
 * `matrix:` link to them. Null for anything else, half-typed IDs included.
 */
export function parseUserId(text: string): string | null {
  let id = text.trim();
  if (MATRIX_TO.test(id)) {
    try {
      id = decodeURIComponent(id.replace(MATRIX_TO, "").split("?")[0]);
    } catch {
      return null;
    }
  }
  id = id.replace(/^matrix:u\/([^?]+).*$/i, "@$1");
  return USER_ID.test(id) ? id : null;
}

/** The same, where `@name` alone means someone on our own server. */
export function completeUserId(text: string, ownUserId: string): string | null {
  const name = text.trim();
  return parseUserId(/^@[^\s:@]+$/.test(name) ? name + ownUserId.slice(ownUserId.indexOf(":")) : name);
}

/**
 * Split a pasted list into the IDs it has, and what looks like an ID but isn't
 * one. The names around them, as in `Amy <@amy:x>`, are left out.
 */
export function splitUserIds(text: string): { ids: string[]; rest: string } {
  const ids = new Set<string>();
  const rest: string[] = [];
  for (const part of text.split(/[\s,;<>()"]+/)) {
    const id = parseUserId(part);
    if (id) ids.add(id);
    else if (part.startsWith("@")) rest.push(part);
  }
  return { ids: [...ids], rest: rest.join(" ") };
}

/** Lower case and without accents: "Zoë" is found by "zoe". */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether every word typed is in their alias, their name or their ID. */
export function matchesPerson(person: FoundPerson, typed: string): boolean {
  const words = fold(typed).split(/\s+/).filter(Boolean);
  const id = fold(person.user_id);
  const local = id.slice(1).split(":")[0];
  const names = fold(`${aliasOf(person.user_id) ?? ""}\n${person.display_name ?? ""}`);
  // The server counts only once an ID is being typed: "org" isn't everybody.
  return words.every((w) => names.includes(w) || (/[@:]/.test(w) ? id : local).includes(w));
}

/** The people of our direct messages, the latest conversation first. */
export function recentPeople(rooms: readonly RoomSummary[]): FoundPerson[] {
  const people = new Map<string, FoundPerson>();
  const chats = rooms
    .filter((r) => r.is_dm && !r.is_invite && !r.is_knocked && !r.is_space)
    .sort((a, b) => (b.last_activity ?? 0) - (a.last_activity ?? 0));
  for (const { dm_user, name, avatar } of chats) {
    if (dm_user && !people.has(dm_user)) people.set(dm_user, { user_id: dm_user, display_name: name, avatar });
  }
  return [...people.values()];
}
