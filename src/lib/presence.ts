// Who is online. Components say which people they show; this asks the
// homeserver about them, a minute apart, and only while the window is visible.
// Servers with presence turned off answer with errors: after two empty rounds
// the lookups stop until the account changes.
import { createEffect, createStore, reconcile } from "solid-js";
import { userPresence, type Presence } from "./api";

const REFRESH_MS = 60_000;
const MAX_EMPTY_ROUNDS = 2;
const BATCH = 60;

const [known, setKnown] = createStore<Record<string, Presence>>({});
/** People currently on screen, with how many places show each. */
const wanted = new Map<string, number>();
const fetchedAt = new Map<string, number>();
let emptyRounds = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;

function schedule(delay: number) {
  if (emptyRounds >= MAX_EMPTY_ROUNDS) return;
  clearTimeout(timer);
  timer = setTimeout(refresh, delay);
}

async function refresh() {
  if (running || document.hidden || emptyRounds >= MAX_EMPTY_ROUNDS) return schedule(REFRESH_MS);
  const now = Date.now();
  const allDue = [...wanted.keys()].filter((id) => now - (fetchedAt.get(id) ?? 0) >= REFRESH_MS - 1000);
  if (allDue.length === 0) return schedule(REFRESH_MS);
  // The backend answers for this many at a time; the rest follow right after.
  const due = allDue.slice(0, BATCH);
  const more = allDue.length > BATCH;
  running = true;
  try {
    for (const id of due) fetchedAt.set(id, now);
    const answers = await userPresence(due);
    if (Object.keys(answers).length === 0) emptyRounds += 1;
    else emptyRounds = 0;
    setKnown((s) => {
      Object.assign(s, answers);
    });
  } catch (e) {
    emptyRounds += 1;
    console.warn("presence", e);
  } finally {
    running = false;
    schedule(more ? 400 : REFRESH_MS);
  }
}

/** Show presence for these people for as long as the calling component lives. */
export function watchPresence(ids: () => string[]) {
  createEffect(
    () => [...new Set(ids())],
    (mine) => {
      for (const id of mine) wanted.set(id, (wanted.get(id) ?? 0) + 1);
      // Newly wanted people are fetched soon, not at the next minute.
      schedule(400);
      return () => {
        for (const id of mine) {
          const n = (wanted.get(id) ?? 1) - 1;
          if (n <= 0) wanted.delete(id);
          else wanted.set(id, n);
        }
      };
    },
  );
}

export const presenceOf = (userId: string | null | undefined): Presence | undefined =>
  userId ? known[userId] : undefined;

/** Forget everything (when switching account). */
export function resetPresence() {
  clearTimeout(timer);
  wanted.clear();
  fetchedAt.clear();
  emptyRounds = 0;
  setKnown((s) => {
    reconcile({})(s);
  });
}

/** "5 minutes ago", for a last-active age in milliseconds. */
export function describeAgo(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}
