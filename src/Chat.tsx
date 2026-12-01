import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { listen } from "@tauri-apps/api/event";
import RoomList from "./RoomList";
import Timeline from "./Timeline";
import { startSync, type RoomSummary, type UserInfo } from "./lib/api";
import { applyDiffs, type ListDiff } from "./lib/listDiff";

export default function Chat(props: { user: UserInfo; onSignOut: () => void }) {
  const [rooms, setRooms] = createStore<RoomSummary[]>([]);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [error, setError] = createSignal("");

  const selectedRoom = () => rooms.find((r) => r.room_id === selectedId());

  onMount(async () => {
    // Listen before starting sync so the first full list isn't missed.
    const unlisten = await listen<ListDiff<RoomSummary>[]>("room-list", (e) =>
      applyDiffs(setRooms, e.payload),
    );
    onCleanup(unlisten);
    try {
      await startSync();
    } catch (e) {
      setError(`Could not start sync: ${e}`);
    }
  });

  return (
    <div class="chat">
      <aside class="sidebar">
        <header class="sidebar-header">
          <span class="me" title={props.user.device_id}>
            {props.user.user_id}
          </span>
          <button class="link" onClick={props.onSignOut}>
            Sign out
          </button>
        </header>
        <Show when={error()}>
          <p class="error pad">{error()}</p>
        </Show>
        <RoomList rooms={rooms} selected={selectedId()} onSelect={setSelectedId} />
      </aside>

      <main class="main">
        {/* Keyed on the room ID only: a new timeline per room, but unread or
            name updates of the same room must not remount it. */}
        <Show
          when={selectedId()}
          keyed
          fallback={<p class="muted center pad">Pick a room on the left.</p>}
        >
          {(_id) => <Show when={selectedRoom()}>{(room) => <Timeline room={room()} />}</Show>}
        </Show>
      </main>
    </div>
  );
}
