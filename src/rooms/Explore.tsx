import { createSignal, For, onSettled, Show } from "solid-js";
import { joinRoom, knockRoom, searchPublicRooms, type PublicRoom } from "../lib/api";
import { RoomAvatar } from "../Avatar";
import { plainRoom } from "../lib/spaces";
import { takeText } from "../lib/prefill";
import { Modal, useAction } from "../ui";

export function ExploreDialog(props: { onClose: () => void; onOpened: (roomId: string) => void }) {
  const [query, setQuery] = createSignal(takeText("explore"));
  const [server, setServer] = createSignal("");
  const [rooms, setRooms] = createSignal<PublicRoom[]>([]);
  const [nextBatch, setNextBatch] = createSignal<string | null>(null);
  const [address, setAddress] = createSignal("");
  const search = useAction();
  const join = useAction();
  /** The room being asked to join, and what the asker writes to the admins. */
  const [asking, setAsking] = createSignal<string | null>(null);
  const [reason, setReason] = createSignal("");
  let debounce: number | undefined;
  /** Counts the searches started and the texts typed: an answer to anything but the latest is not wanted. */
  let latest = 0;

  async function load(append: boolean) {
    const mine = ++latest;
    const page = await search.run(() =>
      searchPublicRooms(query(), server().trim() || null, append ? nextBatch() : null),
    );
    if (!page || mine !== latest) return;
    setRooms(append ? [...rooms(), ...page.rooms] : page.rooms);
    setNextBatch(page.next_batch);
  }

  function scheduleSearch() {
    // What was asked is replaced: its answer and its next page are no longer wanted.
    latest++;
    setNextBatch(null);
    clearTimeout(debounce);
    debounce = window.setTimeout(() => load(false), 350);
  }

  async function joinTarget(target: string) {
    const roomId = await join.run(() => joinRoom(target));
    if (roomId) props.onOpened(roomId);
  }

  async function knockTarget(target: string) {
    const roomId = await join.run(() => knockRoom(target, reason().trim() || null));
    if (roomId) props.onOpened(roomId);
  }

  onSettled(() => {
    void load(false);
  });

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
          spellcheck="false"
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
              <RoomAvatar
                room={plainRoom({ room_id: room.room_id, name: room.name ?? room.alias ?? "", avatar: null, is_space: false })}
                size={32}
              />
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
                <Show
                  when={room.join_rule === "knock"}
                  fallback={
                    <button disabled={join.busy()} onClick={() => joinTarget(room.alias ?? room.room_id)}>
                      Join
                    </button>
                  }
                >
                  <Show
                    when={!room.requested}
                    fallback={<button disabled>Requested</button>}
                  >
                    <button
                      disabled={join.busy()}
                      title="This room needs an admin's approval"
                      onClick={() => {
                        setReason("");
                        setAsking(asking() === room.room_id ? null : room.room_id);
                      }}
                    >
                      Ask to join
                    </button>
                  </Show>
                </Show>
              </Show>
              <Show when={asking() === room.room_id}>
                <form
                  class="row-form knock-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    knockTarget(room.alias ?? room.room_id);
                  }}
                >
                  <input
                    value={reason()}
                    onInput={(e) => setReason(e.currentTarget.value)}
                    placeholder="Say why you'd like to join (optional)"
                    maxlength={500}
                    autofocus
                  />
                  <button type="submit" disabled={join.busy()}>
                    Send request
                  </button>
                </form>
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
        <button onClick={() => props.onClose()}>Close</button>
      </div>
    </Modal>
  );
}
