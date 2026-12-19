// The settings of a room, a space or a conversation: full screen, with tabs.
import { createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import { dynamic, type JSX } from "@solidjs/web";
import type { RoomSummary } from "./lib/api";
import { roomName } from "./lib/people";
import { RoomAvatar } from "./Avatar";
import { CloseIcon } from "./icons";
import Advanced from "./room-settings/Advanced";
import Banned from "./room-settings/Banned";
import General from "./room-settings/General";
import Notifications from "./room-settings/Notifications";
import Roles from "./room-settings/Roles";
import Security from "./room-settings/Security";
import { ErrorLine } from "./room-settings/parts";
import { createRoomSettings, type RoomSettingsState } from "./room-settings/state";
import { STAY } from "./lib/backClose";
import { BackCloses, keepTabInside, Modal, useEscape } from "./ui";
import "./styles/room-settings.css";

/** To add a tab, add a line. */
const TABS: { label: string; view: (props: { s: RoomSettingsState }) => JSX.Element }[] = [
  { label: "General", view: General },
  { label: "Security & privacy", view: Security },
  { label: "Roles & permissions", view: Roles },
  { label: "Banned", view: Banned },
  { label: "Notifications", view: Notifications },
  { label: "Advanced", view: Advanced },
];

export default function RoomSettingsDialog(props: {
  room: RoomSummary;
  /** Every room of the list, for the spaces among them. */
  rooms: RoomSummary[];
  onClose: () => void;
  /** The room was upgraded: open the new one. */
  onUpgraded: (roomId: string) => void;
}) {
  const [tab, setTab] = createSignal(TABS[0]);
  const View = dynamic(() => tab().view);
  /** What to do once it is clear that unsaved changes can go. */
  const [leaving, setLeaving] = createSignal<{ next: () => void } | null>(null);
  const leaveBy = (next: () => void) => {
    if (s.unsaved()) setLeaving({ next });
    else next();
  };
  const s = createRoomSettings({
    room: () => props.room,
    rooms: () => props.rooms,
    leaveBy,
    onUpgraded: (id) => props.onUpgraded(id),
  });
  const close = () => leaveBy(() => props.onClose());
  const title = () => (s.isSpace() ? "Space settings" : s.isDm() ? "Conversation settings" : "Room settings");

  // Like any window: it takes the keyboard, and gives it back where it was.
  let screen!: HTMLDivElement;
  const before = document.activeElement;
  onSettled(() => screen.focus());
  onCleanup(() =>
    queueMicrotask(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus();
    }),
  );
  useEscape(close);

  return (
    <>
    {/* Unsaved changes keep the screen open behind the confirmation: Back must not drop its layer. */}
    <BackCloses
      onClose={() => {
        const unsaved = s.unsaved();
        close();
        return unsaved ? STAY : undefined;
      }}
    />
    <div class="settings-screen" role="dialog" aria-modal="true" aria-label={title()} tabindex={-1} ref={screen} onKeyDown={(e) => keepTabInside(e, screen)}>
      <nav class="settings-nav" aria-label={title()}>
        <div class="settings-nav-inner">
          <div class="room-settings-head">
            <RoomAvatar room={props.room} size={32} />
            <strong title={roomName(props.room)}>{roomName(props.room)}</strong>
          </div>
          <For each={TABS}>
            {(t) => (
              <button
                class={["settings-nav-item", { active: tab() === t }]}
                aria-current={tab() === t ? "page" : undefined}
                onClick={() => setTab(t)}
              >
                {t.label}
              </button>
            )}
          </For>
        </div>
      </nav>

      <main class="settings-content">
        <div class="settings-content-inner">
          <section class="settings-page room-settings-page">
            <h2>{tab().label}</h2>
            <View s={s} />
          </section>
          <Show when={s.textsChanged()}>
            <div class="unsaved" role="region" aria-label="Unsaved changes">
              <ErrorLine text={s.saveError()} />
              <div class="unsaved-row">
                <span>Unsaved changes</span>
                <button class="link" disabled={s.saving()} onClick={s.reset}>
                  Reset
                </button>
                <button class="primary" disabled={s.saving()} onClick={s.save}>
                  {s.saving() ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
          </Show>
        </div>

        <button class="settings-close" title="Close (Esc)" aria-label="Close settings" onClick={close}>
          <span class="settings-close-circle">
            <CloseIcon size={18} />
          </span>
          <span class="settings-close-label">ESC</span>
        </button>
      </main>

      <Show when={leaving()} keyed>
        {({ next }) => (
          <Modal title="Discard your changes?" onClose={() => setLeaving(null)}>
            <p>You changed something here without saving it.</p>
            <div class="modal-actions">
              <button class="link" autofocus onClick={() => setLeaving(null)}>
                Keep editing
              </button>
              <button class="danger" onClick={next}>
                Discard
              </button>
            </div>
          </Modal>
        )}
      </Show>
    </div>
    </>
  );
}
