// Putting rooms we are in into a space: a search, and boxes to tick. Used as the
// second step of a new space, and as its own window for an existing one.
import { createSignal, For, Show } from "solid-js";
import { setSpaceChild, type RoomSummary } from "../lib/api";
import { RoomAvatar } from "../Avatar";
import { roomName } from "../lib/people";
import { Modal } from "../ui";

type Failure = { room: RoomSummary; reason: string };

/** The rooms to offer: ours, not conversations, not spaces, and not already in. */
export function addableRooms(rooms: readonly RoomSummary[], alreadyIn: readonly string[]): RoomSummary[] {
  return rooms
    .filter((r) => !r.is_dm && !r.is_space && !r.is_invite && !r.is_knocked && !alreadyIn.includes(r.room_id))
    .sort((a, b) => roomName(a).localeCompare(roomName(b), undefined, { sensitivity: "base" }));
}

/**
 * The choice and the work. `onDone` runs when everything ticked was added, or
 * when the person skips. Rooms that could not be added stay ticked, with why.
 */
export function AddRoomsStep(props: {
  spaceId: string;
  spaceName: string;
  rooms: readonly RoomSummary[];
  alreadyIn: readonly string[];
  /** "Skip" in the steps of a new space, "Cancel" in a window of its own. */
  skip: string;
  onDone: () => void;
}) {
  const [query, setQuery] = createSignal("");
  const [ticked, setTicked] = createSignal<Set<string>>(new Set());
  /** Rooms added already, whatever the room list says yet. */
  const [added, setAdded] = createSignal<Set<string>>(new Set());
  const [failures, setFailures] = createSignal<Failure[]>([]);
  const [busy, setBusy] = createSignal(false);

  const offered = () => addableRooms(props.rooms, [...props.alreadyIn, ...added()]);
  const shown = () => {
    const q = query().trim().toLowerCase();
    return q ? offered().filter((r) => roomName(r).toLowerCase().includes(q)) : offered();
  };

  const toggle = (id: string, on: boolean) =>
    setTicked((all) => {
      const next = new Set(all);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function add() {
    const chosen = offered().filter((r) => ticked().has(r.room_id));
    if (chosen.length === 0 || busy()) return;
    setBusy(true);
    const failed: Failure[] = [];
    const done = new Set(added());
    for (const room of chosen) {
      try {
        await setSpaceChild(props.spaceId, room.room_id, true);
        done.add(room.room_id);
      } catch (e) {
        failed.push({ room, reason: String(e) });
      }
    }
    setBusy(false);
    setAdded(done);
    setFailures(failed);
    setTicked(new Set(failed.map((f) => f.room.room_id)));
    if (failed.length === 0) props.onDone();
  }

  return (
    <div class="stack add-rooms">
      <input
        type="search"
        aria-label="Search your rooms"
        placeholder="Search your rooms"
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
        disabled={busy()}
        autofocus
      />
      <ul class="add-rooms-list" aria-label={`Rooms to add to ${props.spaceName}`}>
        <For each={shown()} keyed={(r) => r.room_id}>
          {(room) => (
            <li>
              <label class="add-room">
                <input
                  type="checkbox"
                  checked={ticked().has(room().room_id)}
                  disabled={busy()}
                  onChange={(e) => toggle(room().room_id, e.currentTarget.checked)}
                />
                <RoomAvatar room={room()} size={28} />
                <span class="room-name">{roomName(room())}</span>
              </label>
            </li>
          )}
        </For>
      </ul>
      <Show when={shown().length === 0}>
        <p class="muted small">
          {offered().length === 0 ? "You have no other rooms to add." : `No room matches "${query().trim()}".`}
        </p>
      </Show>
      <Show when={failures().length > 0}>
        <ul class="invite-problems" role="alert">
          <For each={failures()}>
            {(f) => (
              <li class="error small">
                {roomName(f.room)}: {f.reason}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="modal-actions">
        <button type="button" class="link" onClick={props.onDone} disabled={busy()}>
          {props.skip}
        </button>
        <button type="button" onClick={() => void add()} disabled={busy() || ticked().size === 0}>
          {busy()
            ? "Adding…"
            : failures().length > 0
              ? "Try again"
              : ticked().size > 0
                ? `Add ${ticked().size} room${ticked().size === 1 ? "" : "s"}`
                : "Add"}
        </button>
      </div>
    </div>
  );
}

/** A window to add rooms to a space that exists. */
export function AddRoomsDialog(props: { space: RoomSummary; rooms: readonly RoomSummary[]; onClose: () => void }) {
  return (
    <Modal title={`Add rooms to ${roomName(props.space)}`} onClose={props.onClose}>
      <AddRoomsStep
        spaceId={props.space.room_id}
        spaceName={roomName(props.space)}
        rooms={props.rooms}
        alreadyIn={props.space.children}
        skip="Cancel"
        onDone={props.onClose}
      />
    </Modal>
  );
}
