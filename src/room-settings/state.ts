// What the tabs of the room settings share. Anything typed or picked but not
// saved lives here: it survives a change of tab, and closing asks about it.
import { createSignal, untrack } from "solid-js";
import {
  roomAccess,
  roomSettings,
  updateRoomSettings,
  type RoomAccess,
  type RoomSettings,
  type RoomSummary,
  type RoomText,
} from "../lib/api";
import { useAction } from "../ui";

/** Who may come in through a space, being edited. */
export type SpacesDraft = { spaces: string[]; ask: boolean };

export type RoomSettingsState = ReturnType<typeof createRoomSettings>;

export function createRoomSettings(opts: {
  room: () => RoomSummary;
  rooms: () => RoomSummary[];
  /** Do this once it is settled that nothing unsaved is lost. */
  leaveBy: (next: () => void) => void;
  onUpgraded: (roomId: string) => void;
}) {
  const id = untrack(() => opts.room().room_id);
  const [settings, setSettings] = createSignal(() => roomSettings(id));
  const [access, setAccess] = createSignal(() => roomAccess(id));

  // Null means untouched, so that only what was edited is sent.
  const [name, setName] = createSignal<string | null>(null);
  const [topic, setTopic] = createSignal<string | null>(null);
  const [spaces, setSpaces] = createSignal<SpacesDraft | null>(null);
  const saving = useAction();

  /** What we just changed, shown without waiting for it to come back with the next sync. */
  const patch = (change: Partial<RoomSettings>) => setSettings({ ...untrack(settings), ...change });
  const patchAccess = (change: Partial<RoomAccess>) => setAccess({ ...untrack(access), ...change });

  const textsChanged = () => name() !== null || topic() !== null;

  const reset = () => {
    setName(null);
    setTopic(null);
    saving.setError("");
  };

  async function save() {
    const change: Partial<Record<RoomText, string>> = {};
    if (name() !== null) change.name = name()!;
    if (topic() !== null) change.topic = topic()!;
    await saving.run(async () => {
      const { saved, failed } = await updateRoomSettings(id, change);
      const now: Partial<RoomSettings> = {};
      for (const field of saved) now[field] = change[field]!.trim();
      patch(now);
      if (saved.includes("name")) setName(null);
      if (saved.includes("topic")) setTopic(null);
      if (failed.length === 0) return;
      throw [
        ...saved.map((field) => `The ${field} was saved.`),
        ...failed.map(({ field, error }) => `Could not save the ${field}: ${error}`),
      ].join(" ");
    });
  }

  return {
    id,
    room: opts.room,
    rooms: opts.rooms,
    isSpace: () => opts.room().is_space,
    isDm: () => opts.room().is_dm,
    /** "this room", "this space"… */
    noun: () => (opts.room().is_space ? "space" : opts.room().is_dm ? "conversation" : "room"),
    settings,
    patch,
    access,
    patchAccess,
    reloadAccess: async () => setAccess(await roomAccess(id)),
    name,
    setName,
    topic,
    setTopic,
    spaces,
    setSpaces,
    textsChanged,
    unsaved: () => textsChanged() || spaces() !== null,
    saving: saving.busy,
    saveError: saving.error,
    save,
    reset,
    leaveBy: opts.leaveBy,
    onUpgraded: opts.onUpgraded,
  };
}
