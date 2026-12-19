// Live location shares of this account: which rooms we are sharing in, and the
// loop that sends our position while Hearth runs. A share outlives the app on
// the server (it just stops getting positions), so each room checks the
// server when opened and offers to resume.
import { createSignal } from "solid-js";
import {
  liveShareStatus,
  sendLivePosition,
  startLiveShare,
  stopLiveShare,
  type GeoPoint,
} from "./api";
import { isAndroid } from "./platform";

/** How often the latest position is sent. */
const SEND_EVERY_MS = 30_000;

type Loop = { watch: number; timer: number; latest: GeoPoint | null };

/** Rooms where we share, with when each share ends (ms since the epoch). */
const [shares, setShares] = createSignal<Record<string, number>>({});
/** Rooms where this app is sending positions right now. */
const [updating, setUpdating] = createSignal<Set<string>>(new Set());
const [problem, setProblem] = createSignal<Record<string, string>>({});
const loops = new Map<string, Loop>();

export const shareEndsAt = (roomId: string): number | undefined => shares()[roomId];
export const isUpdating = (roomId: string) => updating().has(roomId);
export const shareProblem = (roomId: string): string | undefined => problem()[roomId];

function put<T>(set: (f: (prev: Record<string, T>) => Record<string, T>) => void, key: string, value: T | null) {
  set((prev) => {
    const next = { ...prev };
    if (value === null) delete next[key];
    else next[key] = value;
    return next;
  });
}

function setLoopState(roomId: string, on: boolean) {
  setUpdating((prev) => {
    const next = new Set(prev);
    if (on) next.add(roomId);
    else next.delete(roomId);
    return next;
  });
}

/** Stop sending positions for the room (the share itself is left as it is). */
function endLoop(roomId: string) {
  const loop = loops.get(roomId);
  if (!loop) return;
  navigator.geolocation.clearWatch(loop.watch);
  clearInterval(loop.timer);
  loops.delete(roomId);
  setLoopState(roomId, false);
}

const toPoint = (pos: GeolocationPosition): GeoPoint => ({
  lat: pos.coords.latitude,
  lon: pos.coords.longitude,
  accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
});

const failure = (e: GeolocationPositionError) =>
  e.code === e.PERMISSION_DENIED
    ? `Location is turned off for Hearth. Allow it in ${isAndroid ? "Android" : "Windows"} settings.`
    : "Could not find your position.";

/** Ask for one position, to know sharing can work before starting. */
export function currentPosition(): Promise<GeoPoint> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("This computer can't tell Hearth where it is."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(toPoint(pos)),
      (e) => reject(new Error(failure(e))),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  });
}

async function send(roomId: string, p: GeoPoint) {
  try {
    await sendLivePosition(roomId, p);
    put(setProblem, roomId, null);
  } catch (e) {
    put(setProblem, roomId, String(e));
  }
}

function startLoop(roomId: string, endsAt: number, first: GeoPoint | null) {
  endLoop(roomId);
  const loop: Loop = { watch: 0, timer: 0, latest: first };
  const tick = () => {
    if (Date.now() >= endsAt) {
      endLoop(roomId);
      put(setShares, roomId, null);
      return;
    }
    if (loop.latest) send(roomId, loop.latest);
  };
  loop.watch = navigator.geolocation.watchPosition(
    (pos) => {
      const firstFix = loop.latest === null;
      loop.latest = toPoint(pos);
      if (firstFix) tick();
    },
    (e) => {
      put(setProblem, roomId, failure(e));
      endLoop(roomId);
    },
    { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 },
  );
  loop.timer = window.setInterval(tick, SEND_EVERY_MS);
  loops.set(roomId, loop);
  setLoopState(roomId, true);
  if (first) tick();
}

/** Start sharing in a room for `minutes`. Rejects when the position is unavailable. */
export async function startShare(roomId: string, minutes: number, description: string | null) {
  const first = await currentPosition();
  const share = await startLiveShare(roomId, minutes, description);
  put(setShares, roomId, share.ends_at);
  put(setProblem, roomId, null);
  startLoop(roomId, share.ends_at, first);
}

/** Pick up a share that is still running on the server (after a restart). */
export async function resumeShare(roomId: string) {
  const endsAt = shareEndsAt(roomId);
  if (endsAt === undefined) return;
  const first = await currentPosition().catch((e) => {
    put(setProblem, roomId, String(e.message ?? e));
    return undefined;
  });
  if (first === undefined) return;
  put(setProblem, roomId, null);
  startLoop(roomId, endsAt, first);
}

export async function stopShare(roomId: string) {
  endLoop(roomId);
  try {
    await stopLiveShare(roomId);
  } finally {
    put(setShares, roomId, null);
    put(setProblem, roomId, null);
  }
}

/** Ask the server whether we are sharing in this room. */
export async function refreshShare(roomId: string) {
  try {
    const share = await liveShareStatus(roomId);
    put(setShares, roomId, share ? share.ends_at : null);
    if (!share) endLoop(roomId);
  } catch (e) {
    console.warn("live share status", e);
  }
}

/** Stop every position loop (when switching account). Shares stay on the server until they run out. */
export function resetLiveShares() {
  for (const roomId of [...loops.keys()]) endLoop(roomId);
  setShares({});
  setProblem({});
}
