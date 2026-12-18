// A message to scroll to in its room, once that has opened: from a link, or a
// search result in another room.
import { createSignal } from "solid-js";

let pending: { roomId: string; eventId: string } | null = null;
const [asked, setAsked] = createSignal(0);
/** Changes with each request: a room view then looks whether it is for it. */
export { asked as jumpsAsked };

export function requestJump(roomId: string, eventId: string) {
  pending = { roomId, eventId };
  setAsked((n) => n + 1);
}

/** The message to jump to in this room, taken once. */
export function takeJump(roomId: string): string | null {
  if (pending?.roomId !== roomId) return null;
  const { eventId } = pending;
  pending = null;
  return eventId;
}

/** Forget a jump that was never taken (when switching account). */
export const resetJump = () => void (pending = null);
