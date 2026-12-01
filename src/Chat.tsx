import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { listen } from "@tauri-apps/api/event";
import RoomList from "./RoomList";
import Timeline from "./Timeline";
import {
  EncryptionBanner,
  RecoveryKeyDialog,
  SetupRecoveryDialog,
  VerificationDialog,
  type Dialog,
} from "./Encryption";
import {
  startEncryption,
  startSync,
  type EncryptionStatus,
  type RoomSummary,
  type UserInfo,
  type Verification,
} from "./lib/api";
import { applyDiffs, type ListDiff } from "./lib/listDiff";

export default function Chat(props: { user: UserInfo; onSignOut: () => void }) {
  const [rooms, setRooms] = createStore<RoomSummary[]>([]);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [error, setError] = createSignal("");
  const [encryption, setEncryption] = createSignal<EncryptionStatus | null>(null);
  const [verification, setVerification] = createSignal<Verification | null>(null);
  const [dialog, setDialog] = createSignal<Dialog>(null);

  const selectedRoom = () => rooms.find((r) => r.room_id === selectedId());

  onMount(async () => {
    // Listen before starting anything so no early event is missed.
    const unlisteners = await Promise.all([
      listen<ListDiff<RoomSummary>[]>("room-list", (e) => applyDiffs(setRooms, e.payload)),
      listen<EncryptionStatus>("encryption-status", (e) => setEncryption(e.payload)),
      listen<Verification>("verification", (e) => setVerification(e.payload)),
    ]);
    onCleanup(() => unlisteners.forEach((unlisten) => unlisten()));

    try {
      setEncryption(await startEncryption());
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
        <EncryptionBanner status={encryption()} onOpen={setDialog} />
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

      <Show when={dialog() === "recovery-key"}>
        <RecoveryKeyDialog onClose={() => setDialog(null)} />
      </Show>
      <Show when={dialog() === "setup-recovery"}>
        <SetupRecoveryDialog onClose={() => setDialog(null)} />
      </Show>
      <Show when={verification()}>
        {(v) => <VerificationDialog verification={v()} onClose={() => setVerification(null)} />}
      </Show>
    </div>
  );
}
