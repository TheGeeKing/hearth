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
import {
  ExploreDialog,
  InviteUserDialog,
  InviteView,
  LeaveRoomDialog,
  NewRoomDialog,
  StartChatDialog,
  type RoomDialog,
} from "./Rooms";

export default function Chat(props: { user: UserInfo; onSignOut: () => void }) {
  const [rooms, setRooms] = createStore<RoomSummary[]>([]);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [error, setError] = createSignal("");
  const [encryption, setEncryption] = createSignal<EncryptionStatus | null>(null);
  const [verification, setVerification] = createSignal<Verification | null>(null);
  const [dialog, setDialog] = createSignal<Dialog>(null);
  const [roomDialog, setRoomDialog] = createSignal<RoomDialog>(null);
  const [roomAction, setRoomAction] = createSignal<"invite" | "leave" | null>(null);
  const [menuOpen, setMenuOpen] = createSignal(false);

  const selectedRoom = () => rooms.find((r) => r.room_id === selectedId());

  /** A dialog created/joined/found a room: show it. */
  function openRoom(roomId: string) {
    setRoomDialog(null);
    setSelectedId(roomId);
  }

  function pick(next: RoomDialog) {
    setMenuOpen(false);
    setRoomDialog(next);
  }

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
        <div class="sidebar-actions">
          <button class="new-button" onClick={() => setMenuOpen(!menuOpen())} aria-expanded={menuOpen()}>
            + New
          </button>
          <Show when={menuOpen()}>
            <div class="menu" role="menu">
              <button role="menuitem" onClick={() => pick("start-chat")}>
                Start a chat
              </button>
              <button role="menuitem" onClick={() => pick("explore")}>
                Join or explore rooms
              </button>
              <button role="menuitem" onClick={() => pick("new-room")}>
                New room
              </button>
            </div>
          </Show>
        </div>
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
          {(_id) => (
            <Show
              when={selectedRoom()}
              fallback={<p class="muted center pad">Opening room…</p>}
            >
              {(room) => (
                <Show
                  when={!room().is_invite}
                  fallback={<InviteView room={room()} onDeclined={() => setSelectedId(null)} />}
                >
                  <Timeline
                    room={room()}
                    onInvite={() => setRoomAction("invite")}
                    onLeave={() => setRoomAction("leave")}
                  />
                </Show>
              )}
            </Show>
          )}
        </Show>
      </main>

      <Show when={roomDialog() === "start-chat"}>
        <StartChatDialog
          ownUserId={props.user.user_id}
          onClose={() => setRoomDialog(null)}
          onOpened={openRoom}
        />
      </Show>
      <Show when={roomDialog() === "explore"}>
        <ExploreDialog onClose={() => setRoomDialog(null)} onOpened={openRoom} />
      </Show>
      <Show when={roomDialog() === "new-room"}>
        <NewRoomDialog onClose={() => setRoomDialog(null)} onOpened={openRoom} />
      </Show>
      <Show when={roomAction() === "invite" && selectedRoom()}>
        {(room) => (
          <InviteUserDialog
            room={room()}
            ownUserId={props.user.user_id}
            onClose={() => setRoomAction(null)}
          />
        )}
      </Show>
      <Show when={roomAction() === "leave" && selectedRoom()}>
        {(room) => (
          <LeaveRoomDialog
            room={room()}
            onClose={() => setRoomAction(null)}
            onLeft={() => {
              setRoomAction(null);
              setSelectedId(null);
            }}
          />
        )}
      </Show>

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
