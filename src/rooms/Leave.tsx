import { createSignal, For, onSettled, Show, untrack } from "solid-js";
import {
  leaveInfo,
  leaveRoom,
  leaveSpace,
  leaveSpacePreview,
  type LeaveSpaceRoom,
  type RoomSummary,
} from "../lib/api";
import { RoomAvatar } from "../Avatar";
import { roomName } from "../lib/people";
import { plainRoom } from "../lib/spaces";
import { Choices } from "../room-settings/parts";
import { Modal, useAction } from "../ui";
import "../styles/room-settings.css";

/** How long leaving waits to know whether to warn. It must stay possible when the server doesn't answer. */
const CHECK_MS = 3_000;

export function LeaveRoomDialog(props: {
  room: RoomSummary;
  /** The room list, to name conversations the way the list does. */
  rooms?: readonly RoomSummary[];
  onClose: () => void;
  onLeft: () => void;
}) {
  return (
    <Show when={props.room.is_space} fallback={<LeaveOneDialog {...props} />}>
      <LeaveSpaceDialog {...props} />
    </Show>
  );
}

function LeaveOneDialog(props: {
  room: RoomSummary;
  onClose: () => void;
  onLeft: () => void;
}) {
  const { busy, error, run } = useAction();
  // In a conversation, or alone, there is nobody to leave without an admin.
  const matters = untrack(() => !props.room.is_dm && !props.room.is_empty);
  const [checking, setChecking] = createSignal(matters);
  const [lastAdmin, setLastAdmin] = createSignal(false);

  onSettled(() => {
    if (!matters) return;
    const timer = setTimeout(() => setChecking(false), CHECK_MS);
    leaveInfo(props.room.room_id)
      .then((info) => setLastAdmin(info.last_admin))
      .catch((e) => console.warn("could not check who stays in the room", e))
      .finally(() => setChecking(false));
    return () => clearTimeout(timer);
  });

  const consequence = () => {
    if (props.room.is_dm) return "You'll leave this conversation. You can be invited again later.";
    if (props.room.is_space) return "You stay in its rooms. If the space is private, you'll need a new invite to rejoin.";
    if (props.room.is_empty) return "Nobody else is here. Once you leave, you may not be able to come back.";
    return "If the room is private, you'll need a new invite to rejoin.";
  };

  async function leave() {
    await run(() => leaveRoom(props.room.room_id));
    if (!error()) props.onLeft();
  }

  return (
    <Modal title={`Leave ${roomName(props.room)}?`} onClose={props.onClose}>
      <p class="muted">{consequence()}</p>
      <Show when={lastAdmin()}>
        <p class="notice" role="alert">
          You are the only admin here. Once you leave, nobody can manage this {props.room.is_space ? "space" : "room"}{" "}
          any more. Make someone else an admin first.
        </p>
      </Show>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onClose()} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={leave} disabled={busy() || checking()}>
          {busy() ? "Leaving…" : lastAdmin() ? "Leave anyway" : "Leave"}
        </button>
      </div>
    </Modal>
  );
}

type Mode = "none" | "all" | "choose";

/** Leaving a space: its rooms stay, all go, or some do. Leaving can't be undone. */
function LeaveSpaceDialog(props: {
  room: RoomSummary;
  rooms?: readonly RoomSummary[];
  onClose: () => void;
  onLeft: () => void;
}) {
  // The window is for the space it was opened for, even once the list drops it.
  const space = untrack(() => props.room);
  const [rooms, setRooms] = createSignal<LeaveSpaceRoom[] | null>(null);
  const [problem, setProblem] = createSignal("");
  const [lastOwner, setLastOwner] = createSignal(false);
  const [mode, setMode] = createSignal<Mode>("none");
  const [ticked, setTicked] = createSignal<Set<string>>(new Set());
  /** What could not be left. The space was left unless it is in here. */
  const [failures, setFailures] = createSignal<{ room_id: string; error: string }[] | null>(null);
  const { busy, error, run } = useAction();

  onSettled(() => {
    leaveSpacePreview(space.room_id).then(
      (preview) => {
        setRooms(preview.rooms);
        setLastOwner(preview.space_last_owner);
      },
      (e) => setProblem(String(e)),
    );
  });

  const nameOf = (r: LeaveSpaceRoom) => {
    const known = props.rooms?.find((k) => k.room_id === r.room_id);
    return known ? roomName(known) : r.name;
  };
  /** What "all" means: no conversation, and no room where we are the only admin. */
  const allIds = () => (rooms() ?? []).filter((r) => !r.is_dm && !r.last_owner).map((r) => r.room_id);
  /** The rooms that go, in the order they are listed. */
  const going = (): string[] => {
    if (mode() === "all") return allIds();
    if (mode() === "choose") return (rooms() ?? []).filter((r) => ticked().has(r.room_id)).map((r) => r.room_id);
    return [];
  };
  const spaceLeft = () => failures() !== null && !failures()!.some((f) => f.room_id === space.room_id);
  const nameFor = (id: string) => {
    const found = rooms()?.find((r) => r.room_id === id);
    return found ? nameOf(found) : id;
  };

  const toggle = (id: string, on: boolean) =>
    setTicked((all) => {
      const next = new Set(all);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function leave() {
    // Trying again: the rooms left the first time are not in the space any more.
    const before = failures();
    const ids = before ? before.map((f) => f.room_id).filter((id) => id !== space.room_id) : going();
    const result = await run(() => leaveSpace(space.room_id, ids));
    if (!result) return;
    if (result.length === 0) return props.onLeft();
    setFailures(result);
  }

  const close = () => (spaceLeft() ? props.onLeft() : props.onClose());
  const label = () => {
    const n = going().length;
    if (busy()) return "Leaving…";
    return n === 0 ? "Leave space" : `Leave space and ${n} room${n === 1 ? "" : "s"}`;
  };

  return (
    <Modal title={`Leave ${roomName(space)}?`} onClose={close}>
      <Show
        when={failures() === null}
        fallback={
          <>
            <Show when={spaceLeft()}>
              <p class="notice">You left {roomName(space)}, but some of its rooms could not be left:</p>
            </Show>
            <Show when={!spaceLeft()}>
              <p class="error small">Could not leave {roomName(space)}. Some rooms were left before that:</p>
            </Show>
            <ul class="invite-problems" role="alert">
              <For each={failures()!}>
                {(f) => (
                  <li class="error small">
                    {f.room_id === space.room_id ? roomName(space) : nameFor(f.room_id)}: {f.error}
                  </li>
                )}
              </For>
            </ul>
            <div class="modal-actions">
              <button onClick={close}>{spaceLeft() ? "Close" : "Cancel"}</button>
              <Show when={!spaceLeft()}>
                <button class="danger" onClick={() => void leave()} disabled={busy()}>
                  {busy() ? "Leaving…" : "Try again"}
                </button>
              </Show>
            </div>
          </>
        }
      >
        <p class="muted">If the space is private, you'll need a new invite to rejoin. Leaving can't be undone.</p>
        <Show when={lastOwner()}>
          <p class="notice" role="alert">
            You are the only admin of this space. Once you leave, nobody can manage it any more. Make someone else an
            admin first.
          </p>
        </Show>
        <Show when={problem()}>
          <p class="error small">Could not list its rooms: {problem()}. You can still leave the space itself.</p>
        </Show>
        <Show when={rooms() === null && !problem()}>
          <p class="muted small">Loading its rooms…</p>
        </Show>
        <Show when={(rooms()?.length ?? 0) > 0}>
          <Choices<Mode>
            label="Its rooms"
            value={mode()}
            disabled={busy()}
            onPick={setMode}
            options={[
              { value: "none", label: "Don't leave its rooms", description: "You stay in every room of the space." },
              {
                value: "all",
                label: "Leave all its rooms",
                description: "Conversations and rooms where you are the only admin stay.",
              },
              { value: "choose", label: "Choose", description: "Pick the rooms to leave." },
            ]}
          />
          <Show when={mode() !== "none"}>
            <ul class="add-rooms-list" aria-label="Rooms of the space">
              <For each={rooms()!} keyed={(r) => r.room_id}>
                {(r) => (
                  <li>
                    <label class="add-room">
                      <input
                        type="checkbox"
                        checked={going().includes(r().room_id)}
                        disabled={busy() || mode() === "all"}
                        onChange={(e) => toggle(r().room_id, e.currentTarget.checked)}
                      />
                      <RoomAvatar
                        room={plainRoom({ ...r(), name: nameOf(r()) })}
                        size={24}
                      />
                      <span class="room-name">{nameOf(r())}</span>
                      <Show when={r().last_owner}>
                        <span class="muted small">You're the only admin</span>
                      </Show>
                      <Show when={r().is_dm}>
                        <span class="muted small">Conversation</span>
                      </Show>
                    </label>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <div class="modal-actions">
          <button class="link" onClick={props.onClose} disabled={busy()}>
            Cancel
          </button>
          <button class="danger" onClick={() => void leave()} disabled={busy()}>
            {label()}
          </button>
        </div>
      </Show>
    </Modal>
  );
}
