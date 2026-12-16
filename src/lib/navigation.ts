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

/** Chat tells how each action is done. */
export function configureNavigation(navigation: Navigation) {
  configured = navigation;
}

/** Forget it (when switching account). */
export function resetNavigation() {
  configured = null;
}

export const openRoom = (roomId: string) => configured?.openRoom(roomId);
export const openSpace = (spaceId: string) => configured?.openSpace(spaceId);
export const openSettings = (page?: PageId) => configured?.openSettings(page);
export const startChat = () => configured?.startChat();
export const newRoom = () => configured?.newRoom();
export const explore = () => configured?.explore();
