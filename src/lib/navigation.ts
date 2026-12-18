// Where code far from the chat can send the user: open a room, a space, the
// settings, or one of the windows to start something. Chat says how, and takes
// it back when its account goes. Nothing happens while nothing is configured.
import type { PageId } from "../settings/pages";

export type Navigation = {
  openRoom: (roomId: string) => void;
  /** Show the home of a space, and the room it was last on. */
  openSpace: (spaceId: string) => void;
  /** The app settings, on this page if given. */
  openSettings: (page?: PageId) => void;
  startChat: () => void;
  newRoom: () => void;
  explore: () => void;
};

let configured: Navigation | null = null;
/** How many times Chat has configured it: tells a new Chat from the one before. */
let epoch = 0;
let waiting: { after: number; ready: () => void }[] = [];

/** Chat tells how each action is done. */
export function configureNavigation(navigation: Navigation) {
  configured = navigation;
  epoch++;
  const now = waiting.filter((w) => w.after < epoch);
  waiting = waiting.filter((w) => w.after >= epoch);
  for (const w of now) w.ready();
}

/** How many times it has been configured so far. */
export const navigationEpoch = () => epoch;

/** Resolves once a Chat is configured; with `after`, one configured later than that epoch. */
export function whenNavigationReady(after = 0): Promise<void> {
  if (configured && epoch > after) return Promise.resolve();
  return new Promise((ready) => waiting.push({ after, ready }));
}

/**
 * Forget it (when switching account). With `owner`, only if it is still what `owner` configured:
 * a Chat replaced without a pause (adding an account) resets after the new one has configured.
 */
export function resetNavigation(owner?: Navigation) {
  if (owner && configured !== owner) return;
  configured = null;
}

export const openRoom = (roomId: string) => configured?.openRoom(roomId);
export const openSpace = (spaceId: string) => configured?.openSpace(spaceId);
export const openSettings = (page?: PageId) => configured?.openSettings(page);
export const startChat = () => configured?.startChat();
export const newRoom = () => configured?.newRoom();
export const explore = () => configured?.explore();
