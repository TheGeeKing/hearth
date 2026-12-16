// A new space: what it is, then the rooms to start it with.
import { createSignal, onCleanup, Show } from "solid-js";
import { createSpace, setRoomAvatar, type RoomSummary } from "../lib/api";
import { roomName } from "../lib/people";
import { Choices } from "../room-settings/parts";
import { Modal, useAction } from "../ui";
import { AddRoomsStep } from "./AddRooms";
import "../styles/room-settings.css";

type Made = { id: string; name: string };

export function NewSpaceDialog(props: {
  /** The space this one goes in, if any. */
  parent?: RoomSummary;
  rooms: readonly RoomSummary[];
  onClose: () => void;
  /** Show the new space. */
  onOpened: (spaceId: string) => void;
}) {
  const [name, setName] = createSignal("");
  const [topic, setTopic] = createSignal("");
  const [kind, setKind] = createSignal<"private" | "public">("private");
  const [picture, setPicture] = createSignal<File | null>(null);
  const [preview, setPreview] = createSignal<string | null>(null);
  const [made, setMade] = createSignal<Made | null>(null);
  const [notice, setNotice] = createSignal("");
  const { busy, error, run } = useAction();
  onCleanup(() => {
    const url = preview();
    if (url) URL.revokeObjectURL(url);
  });

  function pick(file: File | undefined) {
    const old = preview();
    if (old) URL.revokeObjectURL(old);
    setPicture(file ?? null);
    setPreview(file ? URL.createObjectURL(file) : null);
  }

  async function create() {
    const created = await run(() =>
      createSpace({
        name: name(),
        topic: topic().trim() || null,
        public: kind() === "public",
        parentId: props.parent?.room_id ?? null,
      }),
    );
    if (!created) return;
    const problems = created.warning ? [created.warning] : [];
    const file = picture();
    if (file) {
      try {
        await setRoomAvatar(created.room_id, file);
      } catch (e) {
        problems.push(`The space was created, but its picture could not be set: ${e}`);
      }
    }
    setNotice(problems.join(" "));
    setMade({ id: created.room_id, name: name().trim() });
  }

  const finish = () => {
    const space = made();
    if (space) props.onOpened(space.id);
    else props.onClose();
  };

  return (
    <Modal title={made() ? `Add rooms to ${made()!.name}` : "New space"} onClose={finish}>
      <Show
        when={made()}
        fallback={
          <form
            class="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <Show when={props.parent}>
              <p class="muted small">It will be listed in {roomName(props.parent!)}.</p>
            </Show>
            <label class="picture-pick">
              <span class="picture-preview" aria-hidden="true">
                <Show when={preview()}>{(src) => <img src={src()} alt="" />}</Show>
              </span>
              <span class="muted small">Picture (optional)</span>
              <input
                type="file"
                accept="image/*"
                aria-label="Picture"
                disabled={busy()}
                onChange={(e) => pick(e.currentTarget.files?.[0])}
              />
            </label>
            <input
              aria-label="Space name"
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
              placeholder="Space name"
              autofocus
              disabled={busy()}
            />
            <input
              aria-label="Topic"
              value={topic()}
              onInput={(e) => setTopic(e.currentTarget.value)}
              placeholder="Topic (optional)"
              disabled={busy()}
            />
            <Choices<"private" | "public">
              label="Who can find it"
              value={kind()}
              disabled={busy()}
              onPick={setKind}
              options={[
                { value: "private", label: "Private", description: "Only people you invite." },
                { value: "public", label: "Public", description: "Listed in the directory, anyone can look at it." },
              ]}
            />
            <Show when={error()}>
              <p class="error small">{error()}</p>
            </Show>
            <div class="modal-actions">
              <button type="button" class="link" onClick={() => props.onClose()}>
                Cancel
              </button>
              <button type="submit" disabled={busy() || !name().trim()}>
                {busy() ? "Creating…" : "Create space"}
              </button>
            </div>
          </form>
        }
      >
        {(space) => (
          <>
            <Show when={notice()}>
              <p class="notice" role="alert">
                {notice()}
              </p>
            </Show>
            <p class="muted small">
              Choose some of your rooms to start it with. You can add more later.
            </p>
            <AddRoomsStep
              spaceId={space().id}
              spaceName={space().name}
              rooms={props.rooms}
              alreadyIn={[]}
              skip="Skip"
              onDone={finish}
            />
          </>
        )}
      </Show>
    </Modal>
  );
}
