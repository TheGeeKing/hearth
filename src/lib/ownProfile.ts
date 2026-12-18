// The name and picture of the signed-in account, as everyone sees them. Kept by
// user ID, so switching account can never show the other one's.
import { createSignal } from "solid-js";
import { getUserProfile } from "./api";

export type OwnProfile = {
  name: string | null;
  /** The picture, for `mediaUrl`. */
  avatar: string | null;
};

const [profiles, setProfiles] = createSignal<Record<string, OwnProfile>>({});
/** Changes made here, by user ID: an answer asked for before one is out of date. */
const changes = new Map<string, number>();
const changesOf = (userId: string) => changes.get(userId) ?? 0;

/** Undefined until it is known. */
export const ownProfile = (userId: string): OwnProfile | undefined => profiles()[userId];

export async function loadOwnProfile(userId: string): Promise<void> {
  const before = changesOf(userId);
  const p = await getUserProfile(userId, null);
  if (before !== changesOf(userId)) return loadOwnProfile(userId);
  setProfiles((all) => ({ ...all, [userId]: { name: p.display_name, avatar: p.avatar } }));
}

/** The homeserver accepted this change. */
export function ownProfileChanged(userId: string, change: Partial<OwnProfile>) {
  changes.set(userId, changesOf(userId) + 1);
  setProfiles((all) => ({ ...all, [userId]: { ...(all[userId] ?? { name: null, avatar: null }), ...change } }));
}
