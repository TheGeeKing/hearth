// Where Matrix links lead: to a room we are in at once, else to a preview of
// it (`RoomPreview` draws it). Nothing is asked of the homeserver before a
// click, and nothing is joined before another one, in the preview.
import { createSignal } from "solid-js";
import type { RoomSummary } from "./api";
import { requestJump } from "./jump";
import type { RoomLink } from "./matrixLink";
import { roomName } from "./people";

type Host = {
  rooms: () => readonly RoomSummary[];
  /** Show a room or a space. */
  open: (roomId: string, isSpace: boolean) => void;
};
let host: Host = { rooms: () => [], open: () => {} };
export const configureRoomLinks = (h: Host) => void (host = h);

const [previewed, setPreviewed] = createSignal<RoomLink | null>(null);
export { previewed };
export const closeRoomPreview = () => void setPreviewed(null);

/** The room of the list a link names, by its ID or one of its addresses. */
function linkedRoom({ target }: RoomLink): RoomSummary | undefined {
  return host.rooms().find((r) => (target.startsWith("!") ? r.room_id === target : r.aliases.includes(target)));
}

/** What a link to a room says: the room as we know it, else its address. Null when there is only an ID. */
export function roomLinkLabel(link: RoomLink): string | null {
  const room = linkedRoom(link);
  if (!room && !link.target.startsWith("#")) return null;
  const name = room ? `${room.is_dm ? "@" : room.is_space ? "" : "#"}${roomName(room)}` : link.target;
  return link.eventId ? `${name} › message` : name;
}

/** The real target, to show on hover whatever the text of the link says. */
export const roomLinkTitle = (link: RoomLink) => [link.target, link.eventId].filter(Boolean).join(" › ");

/** Show a room, at the message the link names. */
export function goToRoom(roomId: string, eventId: string | null, isSpace = false) {
  if (eventId && !isSpace) requestJump(roomId, eventId);
  host.open(roomId, isSpace);
}

/** A link to a room was clicked. */
export function openRoomLink(link: RoomLink) {
  const room = linkedRoom(link);
  if (!room) return void setPreviewed(link);
  // An invitation or a request has a view of its own, and no messages yet.
  const inside = !room.is_invite && !room.is_knocked;
  goToRoom(room.room_id, inside ? link.eventId : null, room.is_space && inside);
}
