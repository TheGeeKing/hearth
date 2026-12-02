// How users are named across the UI: private aliases and notes (kept by the
// backend in user_notes.json), display names learned from rooms, and which
// profile card is open.
import { createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { getUserNotes, setUserNote, type RoomSummary, type UserNote } from "./api";

const [notes, setNotes] = createStore<Record<string, UserNote>>({});
/** Room member display names fetched for reaction tooltips, by user ID. */
const [knownNames, setKnownNames] = createStore<Record<string, string>>({});

export { notes };

export async function loadUserNotes() {
  setNotes(reconcile(await getUserNotes()));
}

export async function saveUserNote(userId: string, alias: string, note: string) {
  setNotes(reconcile(await setUserNote(userId, alias, note)));
}

/** Forget everything learned for the signed-in account (when switching account). */
export function resetPeople() {
  setNotes(reconcile({}));
  setKnownNames(reconcile({}));
  setProfileTarget(null);
}

export function rememberNames(names: Record<string, string>) {
  setKnownNames(names);
}

export const hasKnownName = (userId: string) => userId in knownNames;

export const aliasOf = (userId: string): string | undefined => notes[userId]?.alias;

export function localpart(userId: string) {
  return userId.replace(/^@/, "").split(":")[0];
}

/** Alias if set, else the given or known display name, else the localpart. */
export function userName(userId: string, displayName?: string | null): string {
  return aliasOf(userId) ?? displayName ?? knownNames[userId] ?? localpart(userId);
}

/** A room's name, with the alias of the other person for a one-to-one DM. */
export function roomName(room: RoomSummary): string {
  return (room.dm_user && aliasOf(room.dm_user)) || room.name;
}

export type ProfileTarget = { userId: string; roomId: string | null; anchor: DOMRect };

const [profileTarget, setProfileTarget] = createSignal<ProfileTarget | null>(null);
export { profileTarget };

/** Open the profile card of `userId` next to the element that was clicked. */
export function openProfile(userId: string, anchor: Element, roomId: string | null = null) {
  setProfileTarget({ userId, roomId, anchor: anchor.getBoundingClientRect() });
}

export const closeProfile = () => setProfileTarget(null);
