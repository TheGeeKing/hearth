// Invites, joining, creating and leaving rooms.
import { createResource, createSignal, For, onMount, Show } from "solid-js";
import {
  acceptInvite,
  createRoom,
  declineInvite,
  inviteDetails,
  inviteUser,
  joinRoom,
  leaveRoom,
  searchPublicRooms,
  startDm,
  type PublicRoom,
  type RoomSummary,
} from "./lib/api";
import { avatarColor, initials, normalizeUserId } from "./lib/format";
import { Modal, useAction } from "./ui";

export type RoomDialog = "start-chat" | "explore" | "new-room" | null;

/** Shown instead of the timeline for rooms we're invited to. */
export function InviteView(props: { room: RoomSummary; onDeclined: () => void }) {
  const [info] = createResource(() => props.room.room_id, inviteDetails);
  const { busy, error, run } = useAction();
  const inviter = () => info()?.inviter_name ?? info()?.inviter_id ?? "Someone";

  return (
    <section class="invite-view">
      <span class="avatar large" style={{ background: avatarColor(props.room.room_id) }}>
        {initials(props.room.name)}
      </span>
      <h2>{props.room.name}</h2>
      <p class="muted">
        <Show when={!info.loading} fallback="Loading invite…">
          <strong>{inviter()}</strong>{" "}
          {info()?.is_dm ? "wants to chat with you." : "invited you to join this room."}
          <Show when={info()?.inviter_name && info()?.inviter_id}>
            <br />
            <span class="small">{info()?.inviter_id}</span>
          </Show>
        </Show>
      </p>
      <div class="row">
        <button
          class="danger"
          disabled={busy()}
          onClick={async () => {
            await run(() => declineInvite(props.room.room_id));
            if (!error()) props.onDeclined();
          }}
        >
          Decline
        </button>
        {/* Once joined, the room list update swaps this view for the timeline. */}
        <button disabled={busy()} onClick={() => run(() => acceptInvite(props.room.room_id))}>
          {busy() ? "Joining…" : "Accept"}
        </button>
      </div>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </section>
  );
}

export function StartChatDialog(props: {
  ownUserId: string;
  onClose: () => void;
  onOpened: (roomId: string) => void;
}) {
  const [userId, setUserId] = createSignal("");
  const { busy, error, run } = useAction();

  async function submit() {
    const roomId = await run(() => startDm(normalizeUserId(userId(), props.ownUserId)));
    if (roomId) props.onOpened(roomId);
  }

  return (
    <Modal title="Start a chat" onClose={props.onClose}>
      <p class="muted">Enter the person's Matrix ID. The chat is end-to-end encrypted.</p>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={userId()}
          onInput={(e) => setUserId(e.currentTarget.value)}
          placeholder="@name:server.org"
          autocomplete="off"
          spellcheck={false}
          autofocus
          disabled={busy()}
        />
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <div class="modal-actions">
          <button type="button" class="link" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy() || !userId().trim()}>
            {busy() ? "Starting…" : "Start chat"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ExploreDialog(props: { onClose: () => void; onOpened: (roomId: string) => void }) {
  const [query, setQuery] = createSignal("");
  const [server, setServer] = createSignal("");
  const [rooms, setRooms] = createSignal<PublicRoom[]>([]);
  const [nextBatch, setNextBatch] = createSignal<string | null>(null);
  const [address, setAddress] = createSignal("");
  const search = useAction();
  const join = useAction();
  let debounce: number | undefined;

  async function load(append: boolean) {
    const page = await search.run(() =>
      searchPublicRooms(query(), server().trim() || null, append ? nextBatch() : null),
    );
    if (!page) return;
    setRooms(append ? [...rooms(), ...page.rooms] : page.rooms);
    setNextBatch(page.next_batch);
  }

  function scheduleSearch() {
    clearTimeout(debounce);
    debounce = window.setTimeout(() => load(false), 350);
  }

  async function joinTarget(target: string) {
    const roomId = await join.run(() => joinRoom(target));
    if (roomId) props.onOpened(roomId);
  }

  onMount(() => load(false));

  return (
    <Modal title="Join or explore rooms" onClose={props.onClose}>
      <form
        class="row-form"
        onSubmit={(e) => {
          e.preventDefault();
          joinTarget(address());
        }}
      >
        <input
          value={address()}
          onInput={(e) => setAddress(e.currentTarget.value)}
          placeholder="#room:server.org or matrix.to link"
          spellcheck={false}
          disabled={join.busy()}
        />
        <button type="submit" disabled={join.busy() || !address().trim()}>
          Join
        </button>
      </form>
      <Show when={join.error()}>
        <p class="error small">{join.error()}</p>
      </Show>

      <h3 class="room-section">Public rooms</h3>
      <div class="row-form">
        <input
          value={query()}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            scheduleSearch();
          }}
          placeholder="Search"
          autofocus
        />
        <input
          class="server-input"
          value={server()}
          onInput={(e) => {
            setServer(e.currentTarget.value);
            scheduleSearch();
          }}
          placeholder="Your server"
          title="Server whose directory to search (empty: your own)"
        />
      </div>
      <Show when={search.error()}>
        <p class="error small">{search.error()}</p>
      </Show>

      <ul class="directory">
        <For
          each={rooms()}
          fallback={
            <li class="muted small">{search.busy() ? "Searching…" : "No public rooms found."}</li>
          }
        >
          {(room) => (
            <li class="directory-item">
              <span class="avatar" style={{ background: avatarColor(room.room_id) }}>
                {initials(room.name ?? room.alias ?? "?")}
              </span>
              <div class="directory-text">
                <strong>{room.name ?? room.alias ?? room.room_id}</strong>
                <span class="muted small">
                  {room.alias ? `${room.alias} · ` : ""}
                  {room.members} member{room.members === 1 ? "" : "s"}
                </span>
                <Show when={room.topic}>
                  <span class="small topic">{room.topic}</span>
                </Show>
              </div>
              <Show
                when={!room.joined}
                fallback={<button onClick={() => props.onOpened(room.room_id)}>View</button>}
              >
                <button disabled={join.busy()} onClick={() => joinTarget(room.alias ?? room.room_id)}>
                  Join
                </button>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={nextBatch()}>
        <button class="link" disabled={search.busy()} onClick={() => load(true)}>
          {search.busy() ? "Loading…" : "Load more"}
        </button>
      </Show>
      <div class="modal-actions">
        <button onClick={props.onClose}>Close</button>
      </div>
    </Modal>
  );
}

export function NewRoomDialog(props: { onClose: () => void; onOpened: (roomId: string) => void }) {
  const [name, setName] = createSignal("");
  const [topic, setTopic] = createSignal("");
  const [isPublic, setPublic] = createSignal(false);
  const [encrypted, setEncrypted] = createSignal(true);
  const { busy, error, run } = useAction();

  async function submit() {
    const roomId = await run(() =>
      createRoom({
        name: name(),
        topic: topic().trim() || null,
        public: isPublic(),
        encrypted: encrypted(),
      }),
    );
    if (roomId) props.onOpened(roomId);
  }

  return (
    <Modal title="New room" onClose={props.onClose}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          placeholder="Room name"
          autofocus
          disabled={busy()}
        />
        <input
          value={topic()}
          onInput={(e) => setTopic(e.currentTarget.value)}
          placeholder="Topic (optional)"
          disabled={busy()}
        />
        <label class="check">
          <input
            type="checkbox"
            checked={isPublic()}
            onChange={(e) => {
              setPublic(e.currentTarget.checked);
              // Public rooms are usually unencrypted: anyone can join and read.
              setEncrypted(!e.currentTarget.checked);
            }}
          />
          Public: listed in the directory, anyone can join
        </label>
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
          <button type="button" class="link" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy() || !name().trim()}>
            {busy() ? "Creating…" : "Create room"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function InviteUserDialog(props: {
  room: RoomSummary;
  ownUserId: string;
  onClose: () => void;
}) {
  const [userId, setUserId] = createSignal("");
  const [sent, setSent] = createSignal<string[]>([]);
  const { busy, error, run } = useAction();

  async function submit() {
    const id = normalizeUserId(userId(), props.ownUserId);
    await run(() => inviteUser(props.room.room_id, id));
    if (!error()) {
      setSent([...sent(), id]);
      setUserId("");
    }
  }

  return (
    <Modal title={`Invite to ${props.room.name}`} onClose={props.onClose}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={userId()}
          onInput={(e) => setUserId(e.currentTarget.value)}
          placeholder="@name:server.org"
          autocomplete="off"
          spellcheck={false}
          autofocus
          disabled={busy()}
        />
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <For each={sent()}>{(id) => <p class="small muted">✓ Invited {id}</p>}</For>
        <div class="modal-actions">
          <button type="button" class="link" onClick={props.onClose}>
            Done
          </button>
          <button type="submit" disabled={busy() || !userId().trim()}>
            Invite
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function LeaveRoomDialog(props: {
  room: RoomSummary;
  onClose: () => void;
  onLeft: () => void;
}) {
  const { busy, error, run } = useAction();

  async function leave() {
    await run(() => leaveRoom(props.room.room_id));
    if (!error()) props.onLeft();
  }

  return (
    <Modal title={`Leave ${props.room.name}?`} onClose={props.onClose}>
      <p class="muted">
        {props.room.is_dm
          ? "You'll leave this conversation. You can be invited again later."
          : "If the room is private, you'll need a new invite to rejoin."}
      </p>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={props.onClose} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={leave} disabled={busy()}>
          {busy() ? "Leaving…" : "Leave"}
        </button>
      </div>
    </Modal>
  );
}
