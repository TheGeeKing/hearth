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

/** A space with the rooms it lists directly, and the spaces inside it. */
export type SpaceNode = { space: RoomSummary; rooms: RoomSummary[]; children: SpaceNode[] };

/**
 * What a space lists, as nested groups. Only what the room list has: a room we
 * are not in is not here. A space already on the path from the top is left out
 * (spaces can list each other), a sub-space listed by two parents shows under
 * both, and a room is listed once per node.
 */
export function spaceTree(rooms: readonly RoomSummary[], spaceId: string): SpaceNode | undefined {
  const byId = new Map(rooms.map((r) => [r.room_id, r]));
  const build = (space: RoomSummary, path: readonly string[]): SpaceNode => {
    const here = [...path, space.room_id];
    const node: SpaceNode = { space, rooms: [], children: [] };
    for (const id of new Set(space.children)) {
      const child = byId.get(id);
      if (!child) continue;
      // A space we were invited to, or asked to join, is one row until we are in it.
      if (!child.is_space || child.is_invite || child.is_knocked) node.rooms.push(child);
      else if (!here.includes(id)) node.children.push(build(child, here));
    }
    return node;
  };
  const root = byId.get(spaceId);
  return root?.is_space ? build(root, []) : undefined;
}

/** The IDs of the spaces inside a node, itself included. */
function spacesIn(node: SpaceNode, into = new Set<string>()): Set<string> {
  into.add(node.space.room_id);
  node.children.forEach((c) => spacesIn(c, into));
  return into;
}

/**
 * The joined spaces no other joined space lists. When some are only reachable
 * through each other (a loop with nothing above it), the one with the smallest
 * ID of them stays on top, so that no space disappears.
 */
export function topLevelSpaces(rooms: readonly RoomSummary[]): RoomSummary[] {
  const spaces = rooms.filter((r) => r.is_space && !r.is_invite && !r.is_knocked);
  const listed = new Set(
    spaces.flatMap((s) => s.children.filter((id) => id !== s.room_id)),
  );
  const top = spaces.filter((s) => !listed.has(s.room_id));
  const reached = new Set<string>();
  const reach = (space: RoomSummary) => {
    const node = spaceTree(rooms, space.room_id);
    if (node) spacesIn(node, reached);
  };
  top.forEach(reach);
  for (const space of [...spaces].sort((a, b) => (a.room_id < b.room_id ? -1 : 1))) {
    if (reached.has(space.room_id)) continue;
    top.push(space);
    reach(space);
  }
  return top;
}

/**
 * A room as the room list would have it, from what a space home or a window
 * knows of one we may not be in: for what draws and names rooms.
 */
export function plainRoom(
  room: Pick<RoomSummary, "room_id" | "name" | "avatar" | "is_space"> & Partial<RoomSummary>,
): RoomSummary {
  return {
    is_empty: false,
    is_dm: false,
    dm_user: null,
    former_user: null,
    is_invite: false,
    is_knocked: false,
    is_video_room: false,
    encrypted: false,
    encryption_known: false,
    topic: null,
    member_count: 0,
    unread_messages: 0,
    unread_notifications: 0,
    unread_mentions: 0,
    marked_unread: false,
    favourite: false,
    low_priority: false,
    last_activity: null,
    children: [],
    aliases: [],
    ...room,
  };
}
