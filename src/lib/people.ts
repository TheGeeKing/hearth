// How users are named across the UI: private aliases and notes (kept by the
// backend in user_notes.json), display names learned from rooms, and which
// profile card is open.
import { createSignal, createStore, reconcile } from "solid-js";
import { initials } from "./format";
import { getUserNotes, listRoomMembers, setUserNote, type RoomSummary, type UserNote } from "./api";

const [notes, setNotes] = createStore<Record<string, UserNote>>({});
/** Room member display names fetched for reaction tooltips, by user ID. */
const [knownNames, setKnownNames] = createStore<Record<string, string>>({});

export { notes };

export async function loadUserNotes() {
  const all = await getUserNotes();
  setNotes((s) => {
    reconcile(all)(s);
  });
}

export async function saveUserNote(userId: string, alias: string, note: string) {
  const all = await setUserNote(userId, alias, note);
  setNotes((s) => {
    reconcile(all)(s);
  });
}

/** Forget everything learned for the signed-in account (when switching account). */
export function resetPeople() {
  setNotes((s) => {
    reconcile({})(s);
  });
  setKnownNames((s) => {
    reconcile({})(s);
  });
  setKnownAvatars((s) => {
    reconcile({})(s);
  });
  loadedRooms.clear();
  setProfileTarget(null);
}

export function rememberNames(names: Record<string, string>) {
  setKnownNames((s) => {
    Object.assign(s, names);
  });
}

/** Member avatars (mxc URLs) by user ID, loaded per room for read receipts. */
const [knownAvatars, setKnownAvatars] = createStore<Record<string, string>>({});
const loadedRooms = new Set<string>();

export const avatarOf = (userId: string): string | undefined => knownAvatars[userId];

/** The made-up room of the settings preview: nothing is asked about it. */
export const PREVIEW_ROOM = "!preview:hearth.invalid";

/** Learn names and avatars of a room's members, once per room. */
export function ensureRoomMembers(roomId: string) {
  if (roomId === PREVIEW_ROOM || loadedRooms.has(roomId)) return;
  loadedRooms.add(roomId);
  listRoomMembers(roomId).then(
    (r) => {
      const names: Record<string, string> = {};
      const avatars: Record<string, string> = {};
      for (const m of r.members) {
        if (m.display_name) names[m.user_id] = m.display_name;
        if (m.avatar) avatars[m.user_id] = m.avatar;
      }
      setKnownNames((s) => {
        Object.assign(s, names);
      });
      setKnownAvatars((s) => {
        Object.assign(s, avatars);
      });
    },
    () => loadedRooms.delete(roomId),
  );
}

export const hasKnownName = (userId: string) => userId in knownNames;

export const aliasOf = (userId: string): string | undefined => notes[userId]?.alias || undefined;

export function localpart(userId: string) {
  return userId.replace(/^@/, "").split(":")[0];
}

/** The name in a mention's text, or "" when the sender's client only wrote the user ID there. */
export function mentionName(userId: string, text: string): string {
  const name = text.replace(/^@/, "");
  return name === userId.slice(1) ? "" : name;
}

/** Alias if set, else the given or known display name, else the localpart. */
export function userName(userId: string, displayName?: string | null): string {
  return (aliasOf(userId) ?? displayName) || knownNames[userId] || localpart(userId);
}

/** What naming a room takes: a room of the list, or a search result. */
export type NamedRoom = Pick<RoomSummary, "name" | "dm_user"> & Partial<Pick<RoomSummary, "former_user">>;

/** Who a room is a conversation with, or was before they left it. */
const personIn = (room: NamedRoom) => room.dm_user ?? room.former_user ?? null;

/** A room's name, with the alias of the other person for a one-to-one DM. */
export function roomName(room: NamedRoom): string {
  const person = personIn(room);
  return (person && aliasOf(person)) || room.name;
}

/** The names the backend gives rooms that have none (see room_names.rs): no initials to take from them. */
const NAMELESS = ["Empty room", "Unnamed room"];

/** How a person or a room looks: the one rule behind every avatar. */
export type Identity = {
  /** The name on screen, private alias included. */
  name: string;
  /** What the colour is made from: the person for a DM, the room otherwise. */
  colorKey: string;
  /** Taken from `name`. */
  initials: string;
  /** The picture, for `mediaUrl`. */
  src: string | null;
};

/** `src` left out means "whatever picture we know"; `null` means they have none. */
export type Person = { userId: string; name?: string | null; src?: string | null };

export function identityOf(who: Person | RoomSummary): Identity {
  if ("userId" in who) {
    const name = userName(who.userId, who.name);
    const src = who.src === undefined ? (avatarOf(who.userId) ?? null) : who.src;
    return { name, colorKey: who.userId, initials: initials(name), src };
  }
  const name = roomName(who);
  return {
    name,
    colorKey: personIn(who) ?? who.room_id,
    initials: NAMELESS.includes(name) ? "?" : initials(name),
    src: who.avatar,
  };
}

export type ProfileTarget = { userId: string; roomId: string | null; anchor: DOMRect };

const [profileTarget, setProfileTarget] = createSignal<ProfileTarget | null>(null);
export { profileTarget };

/** Open the profile card of `userId` next to the element that was clicked. */
export function openProfile(userId: string, anchor: Element, roomId: string | null = null) {
  setProfileTarget({ userId, roomId, anchor: anchor.getBoundingClientRect() });
}

export const closeProfile = () => setProfileTarget(null);
