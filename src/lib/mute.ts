// Muting rooms and spaces. The backend keeps the mutes and checks them before
// showing a desktop notification; this mirrors them for the interface.
import { createSignal, untrack } from "solid-js";
import { getMutedRooms, getMutedUsers, setRoomMute, setUserMuted, type RoomSummary } from "./api";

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

// --- People: no desktop notification for what they send -----------------------
const [mutedUsers, setMutedUsers] = createSignal<string[]>([]);

export function loadMutedUsers() {
  getMutedUsers()
    .then(setMutedUsers)
    .catch((e) => console.warn("could not load muted users", e));
}

export const isUserMuted = (userId: string) => mutedUsers().includes(userId);

/** Shown at once; put back, and rejected, when the backend refuses. */
export async function muteUser(userId: string, muted: boolean) {
  const put = (on: boolean) =>
    setMutedUsers((all) => [...all.filter((u) => u !== userId), ...(on ? [userId] : [])]);
  put(muted);
  try {
    setMutedUsers(await setUserMuted(userId, muted));
  } catch (e) {
    put(!muted);
    throw e;
  }
}

/** Forget the loaded mutes (when switching account, until the next load). */
export function resetMutes() {
  setMutes({});
  setMutedUsers([]);
}

/** Shown at once; put back, and rejected, when the backend refuses. */
async function changeMute(roomId: string, until: number | null) {
  const before = untrack(mutes)[roomId] ?? null;
  const put = (end: number | null) =>
    setMutes(({ [roomId]: _old, ...rest }) => (end === null ? rest : { ...rest, [roomId]: end }));
  put(until);
  try {
    setMutes(await setRoomMute(roomId, until));
  } catch (e) {
    put(before);
    throw e;
  }
}

/** Mute for `ms` milliseconds, for good with null. */
export const muteRoom = (roomId: string, ms: number | null) =>
  changeMute(roomId, ms === null ? MUTE_FOREVER : Date.now() + ms);

export const unmuteRoom = (roomId: string) => changeMute(roomId, null);

/** Is this room or space itself muted right now? */
export const isMutedNow = (roomId: string) => (mutes()[roomId] ?? 0) > now();

/** When the mute of this room or space ends, if it is muted. */
export const muteEnd = (roomId: string) => (isMutedNow(roomId) ? mutes()[roomId] : undefined);

/**
 * Every room and space that is muted right now, itself or through a muted
 * space that lists it (sub-spaces included). One pass over the rooms: build it
 * once per change (a memo) and look rooms up in the set.
 */
export function mutedRoomIds(rooms: RoomSummary[]): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const r of rooms) if (r.is_space) childrenOf.set(r.room_id, r.children);

  const muted = new Set<string>();
  const pending = rooms.filter((r) => isMutedNow(r.room_id)).map((r) => r.room_id);
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (muted.has(id)) continue;
    muted.add(id);
    pending.push(...(childrenOf.get(id) ?? []));
  }
  return muted;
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
