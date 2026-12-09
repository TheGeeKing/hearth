import { createMemo, createSignal, For, refresh, Show } from "solid-js";
import {
  mediaUrl,
  removeRoomAvatar,
  roomSettings,
  setRoomAvatar,
  updateRoomSettings,
  type RoomSettings,
  type RoomSummary,
} from "./lib/api";
import { avatarColor, initials } from "./lib/format";
import { Async, Modal, useAction } from "./ui";
import RoomAliasesSection from "./RoomAliases";
import RoomPermissionsSection from "./RoomPermissions";
import RoomUpgradeSection from "./RoomUpgrade";

const JOIN_RULES: [RoomSettings["join_rule"], string][] = [
  ["invite", "Invited people only"],
  ["public", "Anyone who finds the room"],
];

const HISTORY: [RoomSettings["history"], string][] = [
  ["shared", "Members, including what was said before they joined"],
  ["joined", "Members, from when they joined"],
  ["invited", "Members, from when they were invited"],
  ["world_readable", "Anyone, even without joining"],
];

/** Edit a room's picture, name, topic and who can join or read it. */
export default function RoomSettingsDialog(props: {
  room: RoomSummary;
  onClose: () => void;
  /** The room was upgraded: open the new one. */
  onUpgraded: (roomId: string) => void;
}) {
  const roomId = () => props.room.room_id;
  const settings = createMemo(() => roomSettings(roomId()));
  const refetch = () => refresh(settings);
  const { busy, error, setError, run } = useAction();
  const [name, setName] = createSignal<string | null>(null);
  const [topic, setTopic] = createSignal<string | null>(null);
  const [joinRule, setJoinRule] = createSignal<string | null>(null);
  const [history, setHistory] = createSignal<string | null>(null);
  let picker!: HTMLInputElement;

  const dirty = () => name() !== null || topic() !== null || joinRule() !== null || history() !== null;

  async function save() {
    const change: Parameters<typeof updateRoomSettings>[1] = {};
    if (name() !== null) change.name = name()!;
    if (topic() !== null) change.topic = topic()!;
    if (joinRule() !== null) change.join_rule = joinRule() as RoomSettings["join_rule"];
    if (history() !== null) change.history = history() as RoomSettings["history"];
    const done = await run(async () => {
      await updateRoomSettings(roomId(), change);
      return true;
    });
    if (done) props.onClose();
  }

  async function changePicture(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Pick an image file.");
      return;
    }
    await run(() => setRoomAvatar(roomId(), file));
    if (!error()) refetch();
  }

  async function removePicture() {
    await run(() => removeRoomAvatar(roomId()));
    if (!error()) refetch();
  }

  return (
    <Modal title="Room settings" onClose={props.onClose}>
      <Async failed="Could not load the settings">
      <Show when={settings()}>
        {(s) => (
          <>
            <div class="room-settings-picture">
              <Show
                when={s().avatar}
                fallback={
                  <span class="avatar large" style={{ background: avatarColor(roomId()) }}>
                    {initials(props.room.name)}
                  </span>
                }
              >
                {(src) => <img class="avatar large avatar-img" src={mediaUrl(src(), { thumb: 96 })} alt="" />}
              </Show>
              <Show when={s().can_edit_avatar}>
                <div class="room-settings-picture-actions">
                  <input
                    ref={picker}
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={(e) => {
                      changePicture(e.currentTarget.files?.[0]);
                      e.currentTarget.value = "";
                    }}
                  />
                  <button type="button" disabled={busy()} onClick={() => picker.click()}>
                    Change picture
                  </button>
                  <Show when={s().avatar}>
                    <button type="button" class="link" disabled={busy()} onClick={removePicture}>
                      Remove
                    </button>
                  </Show>
                </div>
              </Show>
            </div>

            <label class="profile-field">
              <span class="profile-label">Name</span>
              <input
                value={name() ?? s().name}
                maxlength={255}
                disabled={!s().can_edit_name || busy()}
                onInput={(e) => setName(e.currentTarget.value === s().name ? null : e.currentTarget.value)}
              />
            </label>
            <label class="profile-field">
              <span class="profile-label">Topic</span>
              <textarea
                rows={3}
                value={topic() ?? s().topic}
                disabled={!s().can_edit_topic || busy()}
                onInput={(e) => setTopic(e.currentTarget.value === s().topic ? null : e.currentTarget.value)}
              />
            </label>
            <label class="profile-field">
              <span class="profile-label">Who can join</span>
              <select
                disabled={!s().can_edit_join_rule || busy()}
                onChange={(e) => setJoinRule(e.currentTarget.value === s().join_rule ? null : e.currentTarget.value)}
              >
                <Show when={s().join_rule === "other"}>
                  <option value="other" selected>
                    Set up elsewhere (spaces or requests)
                  </option>
                </Show>
                <For each={JOIN_RULES}>
                  {([value, label]) => (
                    <option value={value} selected={s().join_rule === value}>
                      {label}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <label class="profile-field">
              <span class="profile-label">Who can read the history</span>
              <select
                disabled={!s().can_edit_history || busy()}
                onChange={(e) => setHistory(e.currentTarget.value === s().history ? null : e.currentTarget.value)}
              >
                <Show when={s().history === "other"}>
                  <option value="other" selected>
                    Custom
                  </option>
                </Show>
                <For each={HISTORY}>
                  {([value, label]) => (
                    <option value={value} selected={s().history === value}>
                      {label}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <RoomAliasesSection roomId={roomId()} />
            <RoomPermissionsSection roomId={roomId()} />
            <RoomUpgradeSection roomId={roomId()} onUpgraded={props.onUpgraded} />
            <Show
              when={
                !s().can_edit_name &&
                !s().can_edit_topic &&
                !s().can_edit_avatar &&
                !s().can_edit_join_rule &&
                !s().can_edit_history
              }
            >
              <p class="muted small">You don't have permission to change this room's settings.</p>
            </Show>
          </>
        )}
      </Show>
      </Async>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onClose()} disabled={busy()}>
          {dirty() ? "Cancel" : "Close"}
        </button>
        <button onClick={save} disabled={busy() || !dirty()}>
          {busy() ? "Saving…" : "Save"}
        </button>
      </div>
    </Modal>
  );
}
