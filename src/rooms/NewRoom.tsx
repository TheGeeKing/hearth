import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { createRoom, roomMenuInfo, type NewRoomAccess, type RoomSummary } from "../lib/api";
import { roomName } from "../lib/people";
import { showToast } from "../lib/toast";
import { Choices } from "../room-settings/parts";
import { Modal, useAction } from "../ui";
import "../styles/room-settings.css";

/** A room, in a space if one is picked. `space` is where it starts. */
export function NewRoomDialog(props: {
  space?: RoomSummary;
  /** Make a video room. */
  video?: boolean;
  rooms: readonly RoomSummary[];
  onClose: () => void;
  onOpened: (roomId: string) => void;
}) {
  const [name, setName] = createSignal("");
  const [topic, setTopic] = createSignal("");
  const [spaceId, setSpaceId] = createSignal(untrack(() => props.space?.room_id ?? ""));
  const [picked, setPicked] = createSignal<NewRoomAccess | null>(null);
  const [askToJoin, setAskToJoin] = createSignal(false);
  const [address, setAddress] = createSignal("");
  const [encrypted, setEncrypted] = createSignal(true);
  /** The spaces whose list we may change, once known. */
  const [editable, setEditable] = createSignal<Set<string> | null>(null);
  const { busy, error, run } = useAction();

  onSettled(() => {
    const spaces = props.rooms.filter((r) => r.is_space && !r.is_invite && !r.is_knocked);
    void Promise.all(
      spaces.map((s) =>
        roomMenuInfo(s.room_id).then(
          (info) => (info.can_edit_space ? s.room_id : null),
          () => null,
        ),
      ),
    ).then((ids) => {
      const found = new Set(ids.filter((id): id is string => id !== null));
      setEditable(found);
      // The space it started in turned out to be one we may not change.
      if (spaceId() && !found.has(spaceId())) setSpaceId("");
    });
  });

  /** The spaces to choose from: the one it started in, until we know which we may change. */
  const spaces = createMemo(() => {
    const ok = editable();
    return props.rooms
      .filter((r) => r.is_space && !r.is_invite && !r.is_knocked && (ok ? ok.has(r.room_id) : r.room_id === props.space?.room_id))
      .sort((a, b) => roomName(a).localeCompare(roomName(b), undefined, { sensitivity: "base" }));
  });
  const space = () => props.rooms.find((r) => r.room_id === spaceId());
  /** What was picked, or the likely choice: the space's members when it is in one. */
  const access = (): NewRoomAccess => {
    const choice = picked();
    if (choice === "space" && !space()) return "invite";
    return choice ?? (space() ? "space" : "invite");
  };

  function pickAccess(value: NewRoomAccess) {
    setPicked(value);
    // Public rooms are usually unencrypted: anyone can join and read.
    setEncrypted(value !== "public");
  }

  async function submit() {
    const created = await run(() =>
      createRoom({
        name: name(),
        topic: topic().trim() || null,
        public: access() === "public",
        encrypted: encrypted(),
        placement: {
          space_id: space()?.room_id ?? null,
          access: access(),
          address: access() === "public" ? address().trim() || null : null,
          ask_to_join: access() !== "public" && askToJoin(),
        },
        ...(props.video ? { video: true } : {}),
      }),
    );
    if (!created) return;
    // The room exists: say what went wrong after, and still open it.
    if (created.warning) showToast(created.warning, "error");
    props.onOpened(created.room_id);
  }

  return (
    <Modal title={props.video ? "New video room" : "New room"} onClose={props.onClose}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          aria-label="Room name"
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          placeholder="Room name"
          autofocus
          disabled={busy()}
        />
        <Show when={props.video}>
          <p class="muted small">People join its call from the room. Its messages are the call's chat.</p>
        </Show>
        <input
          aria-label="Topic"
          value={topic()}
          onInput={(e) => setTopic(e.currentTarget.value)}
          placeholder="Topic (optional)"
          disabled={busy()}
        />
        <label class="field">
          <span class="muted small">Where</span>
          <select
            aria-label="Where"
            value={spaceId()}
            disabled={busy()}
            onChange={(e) => setSpaceId(e.currentTarget.value)}
          >
            <option value="">No space</option>
            <For each={spaces()}>{(s) => <option value={s.room_id}>{roomName(s)}</option>}</For>
          </select>
        </label>
        <Choices<NewRoomAccess>
          label="Who can join"
          value={access()}
          disabled={busy()}
          onPick={pickAccess}
          options={[
            ...(space()
              ? [{ value: "space" as const, label: `Members of ${roomName(space()!)}`, description: "Anyone in the space can find and join it." }]
              : []),
            { value: "invite", label: "Only invited people", description: "Nobody comes in without an invitation." },
            { value: "public", label: "Anyone", description: "Listed in the directory: anyone can join and read." },
          ]}
        />
        <Show when={access() !== "public"}>
          <label class="check">
            <input
              type="checkbox"
              checked={askToJoin()}
              onChange={(e) => setAskToJoin(e.currentTarget.checked)}
            />
            People can ask to join
          </label>
        </Show>
        <Show when={access() === "public"}>
          <input
            aria-label="Address"
            value={address()}
            onInput={(e) => setAddress(e.currentTarget.value)}
            placeholder="Address, like #garden (optional)"
            spellcheck={false}
            disabled={busy()}
          />
        </Show>
        <label class="check">
          <input
            type="checkbox"
            checked={encrypted()}
            onChange={(e) => setEncrypted(e.currentTarget.checked)}
          />
          End-to-end encrypted (can't be turned off later)
        </label>
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <div class="modal-actions">
          <button type="button" class="link" onClick={() => props.onClose()}>
            Cancel
          </button>
          <button type="submit" disabled={busy() || !name().trim()}>
            {busy() ? "Creating…" : props.video ? "Create video room" : "Create room"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
