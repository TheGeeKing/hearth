// A message to scroll to once its room has opened (search results in another room).
import { createSignal } from "solid-js";

const [pending, setPending] = createSignal<{ roomId: string; eventId: string } | null>(null);

export const requestJump = (roomId: string, eventId: string) => setPending({ roomId, eventId });

/** The message to jump to in this room, taken once. */
export function takeJump(roomId: string): string | null {
  const p = pending();
  if (!p || p.roomId !== roomId) return null;
  setPending(null);
  return p.eventId;
}
