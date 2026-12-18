// How the members panel sorts the people of a room: by what they may do,
// then by the name they are shown with.
import type { RoomMember } from "./api";
import { matchesPerson } from "./findPeople";
import { userName } from "./people";

export type GroupKey = "admins" | "moderators" | "members" | "invited";

export type MemberGroup = { key: GroupKey; title: string; people: RoomMember[] };

const TITLES: [GroupKey, string][] = [
  ["admins", "Admins"],
  ["moderators", "Moderators"],
  ["members", "Members"],
  ["invited", "Invited"],
];

/** The group a person is listed in. A power of null is above everyone. */
export function groupOf(person: Pick<RoomMember, "membership" | "power_level">): GroupKey {
  if (person.membership === "invited") return "invited";
  const level = person.power_level;
  if (level === null || level >= 100) return "admins";
  return level >= 50 ? "moderators" : "members";
}

const byName = (a: RoomMember, b: RoomMember) =>
  userName(a.user_id, a.display_name).localeCompare(userName(b.user_id, b.display_name), undefined, {
    sensitivity: "base",
  }) || a.user_id.localeCompare(b.user_id);

/**
 * The people matching `query` (their alias, name or ID: every word typed),
 * in Admins, Moderators, Members and Invited, each sorted by the name shown.
 * A group nobody is in is left out.
 */
export function memberGroups(people: readonly RoomMember[], query: string): MemberGroup[] {
  const typed = query.trim();
  const found = typed ? people.filter((p) => matchesPerson(p, typed)) : [...people];
  return TITLES.map(([key, title]) => ({
    key,
    title,
    people: found.filter((p) => groupOf(p) === key).sort(byName),
  })).filter((group) => group.people.length > 0);
}
