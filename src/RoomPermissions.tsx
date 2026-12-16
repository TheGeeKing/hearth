// Which rank each action in a room needs, inside the room settings.
// Changes apply at once.
import { createSignal, For, Show } from "solid-js";
import {
  roomRequirements,
  updateRoomPermissions,
  type RoomPermissionsView,
  type RoomRequirements,
} from "./lib/api";
import { Async, useAction } from "./ui";

const ROWS: { key: keyof RoomRequirements; label: string }[] = [
  { key: "send_messages", label: "Send messages" },
  { key: "invite", label: "Invite people" },
  { key: "kick", label: "Remove people" },
  { key: "ban", label: "Ban people" },
  { key: "delete_messages", label: "Delete other people's messages" },
  { key: "room_name", label: "Change the room name" },
  { key: "room_avatar", label: "Change the room picture" },
  { key: "room_topic", label: "Change the topic" },
  { key: "other_settings", label: "Change other settings" },
];

/** Nobody writes in a space, but it has rooms to manage. */
const SPACE_ROWS: typeof ROWS = [
  { key: "space_rooms", label: "Add and remove rooms" },
  { key: "invite", label: "Invite people" },
  { key: "kick", label: "Remove people" },
  { key: "ban", label: "Ban people" },
  { key: "room_name", label: "Change the space name" },
  { key: "room_avatar", label: "Change the space picture" },
  { key: "room_topic", label: "Change the topic" },
  { key: "other_settings", label: "Change other settings" },
];

const RANKS: [number, string][] = [
  [0, "Everyone"],
  [50, "Moderators"],
  [100, "Admins"],
];

export default function RoomPermissionsSection(props: { roomId: string; isSpace?: boolean }) {
  const [data, setData] = createSignal(() => roomRequirements(props.roomId));
  const { busy, error, run } = useAction();

  // What was picked while the change is on its way: the box shows it, then
  // goes back to what the room says (the new level, or the old one if refused).
  const [picked, setPicked] = createSignal<Partial<Record<keyof RoomRequirements, number>>>({});

  async function change(key: keyof RoomRequirements, level: number) {
    setPicked({ ...picked(), [key]: level });
    await run(async () => {
      setData(await updateRoomPermissions(props.roomId, { [key]: level }));
      return true;
    });
    const { [key]: _done, ...rest } = picked();
    setPicked(rest);
  }

  const options = (d: RoomPermissionsView, current: number | null) => {
    const list = RANKS.filter(([level]) => d.my_level === null || level <= d.my_level);
    // Keep a level the room already uses, even when it is not one of ours.
    if (current !== null && !list.some(([level]) => level === current)) {
      const known = RANKS.find(([level]) => level === current);
      list.push([current, known ? known[1] : `Rank ${current}`]);
      list.sort((a, b) => a[0] - b[0]);
    }
    return list;
  };

  return (
    <div class="profile-field room-permissions">
      <span class="profile-label">Who can…</span>
      <Async loading={<span class="muted small">Loading…</span>} failed="Could not load the permissions">
      <Show when={data()}>
        {(d) => (
          <>
            <For each={props.isSpace ? SPACE_ROWS : ROWS}>
              {(row) => (
                <label class="settings-field">
                  <span>{row.label}</span>
                  <select
                    disabled={!d().can_edit || busy() || d()[row.key] === null}
                    onChange={(e) => change(row.key, Number(e.currentTarget.value))}
                  >
                    <For each={options(d(), d()[row.key])}>
                      {([level, label]) => (
                        <option value={level} selected={(picked()[row.key] ?? d()[row.key]) === level}>
                          {label}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
              )}
            </For>
            <span class="muted small">
              {d().can_edit
                ? "Someone needs at least the rank you pick. You can't pick a rank above your own. Changes apply immediately."
                : "Only people who may change permissions can edit this."}
            </span>
          </>
        )}
      </Show>
      </Async>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </div>
  );
}
