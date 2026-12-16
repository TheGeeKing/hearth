// Which rooms the joined spaces list.
import type { RoomSummary } from "./api";

/** IDs of the rooms in a space, including those of its sub-spaces. */
export function spaceRoomIds(rooms: RoomSummary[], spaceId: string): Set<string> {
  const byId = new Map(rooms.map((r) => [r.room_id, r]));
  const found = new Set<string>();
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const child of byId.get(id)?.children ?? []) {
      if (byId.get(child)?.is_space) walk(child);
      else found.add(child);
    }
  };
  walk(spaceId);
  return found;
}

/** IDs of every room listed by some joined space. */
export function roomsInSpaces(rooms: RoomSummary[]): Set<string> {
  const ids = new Set<string>();
  for (const space of rooms) if (space.is_space) space.children.forEach((c) => ids.add(c));
  return ids;
}
