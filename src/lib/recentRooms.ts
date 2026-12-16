// The rooms opened lately, for the quick switcher. Kept in memory for the
// account that is signed in.
const KEEP = 20;

let opened: string[] = [];

/** A room was opened: it becomes the latest. */
export function noteOpened(roomId: string) {
  opened = [roomId, ...opened.filter((id) => id !== roomId)].slice(0, KEEP);
}

/** The latest first, the room on screen left out. */
export const recentRooms = (current: string | null): string[] => opened.filter((id) => id !== current);

/** Forget them (when switching account). */
export const resetRecentRooms = () => void (opened = []);
