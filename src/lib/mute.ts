// Muting rooms and spaces. The backend keeps the mutes and checks them before
// showing a desktop notification; this mirrors them for the interface.
import { createSignal } from "solid-js";
import { getMutedRooms, setRoomMute, type RoomSummary } from "./api";

/** "Until unmuted": a time so far away it never comes, within JS's safe integer range. */
export const MUTE_FOREVER = Number.MAX_SAFE_INTEGER;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const MUTE_CHOICES: { label: string; ms: number | null }[] = [
  { label: "For 15 minutes", ms: 15 * MINUTE },
  { label: "For 1 hour", ms: HOUR },
  { label: "For 3 hours", ms: 3 * HOUR },
  { label: "For 8 hours", ms: 8 * HOUR },
  { label: "For 24 hours", ms: 24 * HOUR },
  { label: "Until I turn it back on", ms: null },
];

const [mutes, setMutes] = createSignal<Record<string, number>>({});
const [now, setNow] = createSignal(Date.now());

// Timed mutes end by themselves: tick so the interface follows.
setInterval(() => setNow(Date.now()), 30_000);

/** Load the mutes from the backend. */
export function loadMutes() {
  getMutedRooms()
    .then(setMutes)
    .catch((e) => console.warn("could not load muted rooms", e));
}

/** Mute for `ms` milliseconds, for good with null. */
export function muteRoom(roomId: string, ms: number | null) {
  const until = ms === null ? MUTE_FOREVER : Date.now() + ms;
  setMutes({ ...mutes(), [roomId]: until });
  setRoomMute(roomId, until).then(setMutes, (e) => console.warn("could not mute", e));
}

export function unmuteRoom(roomId: string) {
  const { [roomId]: _gone, ...rest } = mutes();
  setMutes(rest);
  setRoomMute(roomId, null).then(setMutes, (e) => console.warn("could not unmute", e));
}

/** Is this room or space itself muted right now? */
export const isMutedNow = (roomId: string) => (mutes()[roomId] ?? 0) > now();

/** When the mute of this room or space ends, if it is muted. */
export const muteEnd = (roomId: string) => (isMutedNow(roomId) ? mutes()[roomId] : undefined);

/** Is the room muted itself, or by a muted space that lists it? */
export function isRoomMuted(rooms: RoomSummary[], room: RoomSummary): boolean {
  if (isMutedNow(room.room_id)) return true;
  return rooms.some((s) => s.is_space && isMutedNow(s.room_id) && spaceHas(rooms, s.room_id, room.room_id));
}

function spaceHas(rooms: RoomSummary[], spaceId: string, roomId: string, seen = new Set<string>()): boolean {
  if (seen.has(spaceId)) return false;
  seen.add(spaceId);
  const children = rooms.find((r) => r.room_id === spaceId)?.children ?? [];
  return children.some((c) => c === roomId || spaceHas(rooms, c, roomId, seen));
}

/** "until 3:15 PM", or "until you unmute it". */
export function describeMute(until: number): string {
  if (until >= MUTE_FOREVER) return "until you unmute it";
  const date = new Date(until);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString()
    ? `until ${time}`
    : `until ${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
}
