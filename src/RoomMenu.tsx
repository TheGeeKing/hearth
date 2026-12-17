// Right-click menu of a room or space: mute its notifications.
import { createSignal, Errored, For, Loading, onSettled, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { isNarrow } from "./lib/platform";
import { BackCloses } from "./ui";
import {
  roomPushMode,
  setRoomPushMode,
  setRoomTag,
  setRoomUnread,
  type PushMode,
  type RoomSummary,
} from "./lib/api";
import { describeMute, isMutedNow, MUTE_CHOICES, muteEnd, muteRoom, unmuteRoom } from "./lib/mute";

type Open = {
  roomId: string;
  name: string;
  room?: RoomSummary;
  onSettings?: () => void;
  x: number;
  y: number;
  /** On a phone: a sheet along the bottom. */
  sheet: boolean;
};

const [open, setOpen] = createSignal<Open | null>(null);
const [muteOpen, setMuteOpen] = createSignal(false);

/**
 * `onContextMenu` handler for a room or space button. Pass the room itself
 * (not a space) to offer "Mark as read" when it has unread messages, and
 * `onSettings` to offer its settings.
 */
export function roomMenuHandler(
  roomId: string,
  name: string,
  room?: RoomSummary,
  onSettings?: () => void,
) {
  return (e: MouseEvent) => {
    e.preventDefault();
    setMuteOpen(false);
    if (isNarrow()) navigator.vibrate?.(10);
    setOpen({ roomId, name, room, onSettings, x: e.clientX, y: e.clientY, sheet: isNarrow() });
  };
}

const PUSH_CHOICES: { mode: PushMode; label: string }[] = [
  { mode: "all", label: "Every message" },
  { mode: "mentions", label: "Mentions and keywords" },
  { mode: "mute", label: "Nothing" },
];

/** What the account's push rules do for one room, changeable here. */
function RoomPushChoices(props: { roomId: string; onDone: () => void }) {
  const [mode, setMode] = createSignal(() => roomPushMode(props.roomId));
  const choose = (next: PushMode | null) =>
    setRoomPushMode(props.roomId, next)
      .then((m) => setMode(m))
      .catch((e) => console.warn("could not change the notification mode", e))
      .finally(props.onDone);
  const label = (m: PushMode) => PUSH_CHOICES.find((c) => c.mode === m)?.label ?? m;
  // Without the account's rules there is nothing to choose: the section stays out.
  return (
    <Errored fallback={null}>
    <Loading>
    <Show when={mode()}>
      {(m) => (
        <>
          <div class="context-menu-title">Notify me about</div>
          <button role="menuitem" onClick={() => choose(null)}>
            {m().custom === null ? "✓ " : ""}Account default ({label(m().effective).toLowerCase()})
          </button>
          <For each={PUSH_CHOICES}>
            {(c) => (
              <button role="menuitem" onClick={() => choose(c.mode)}>
                {m().custom === c.mode ? "✓ " : ""}
                {c.label}
              </button>
            )}
          </For>
          <div class="context-menu-separator" role="separator" />
        </>
      )}
    </Show>
    </Loading>
    </Errored>
  );
}

/** Mount once: draws the menu opened by `roomMenuHandler`. */
export default function RoomMenu() {
  let menu: HTMLDivElement | undefined;
  const close = () => setOpen(null);

  onSettled(() => {
    const onDown = (e: Event) => {
      // The sheet's backdrop closes it on its own click, which then reaches nothing below.
      if (!menu?.contains(e.target as Node) && !(e.target as Element).closest?.(".sheet-backdrop")) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !open()) return;
      e.preventDefault(); // not for the window behind the menu
      close();
    };
    // Capture, so a right-click on another room closes this menu first.
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  });

  /** Keep the menu inside the window once it is measured. */
  const place = (el: HTMLDivElement) => {
    menu = el;
    const o = open();
    if (!o || o.sheet) return;
    // `ref` runs before the items are inserted: measure once they are in.
    const fit = () => {
      el.style.left = `${Math.max(4, Math.min(o.x, window.innerWidth - el.offsetWidth - 4))}px`;
      el.style.top = `${Math.max(4, Math.min(o.y, window.innerHeight - el.offsetHeight - 4))}px`;
    };
    fit();
    queueMicrotask(fit);
  };

  return (
    <Show when={open()}>
      {(o) => (
        <Portal>
          <Show when={o().sheet}>
            <div class="sheet-backdrop" onClick={close} />
            <BackCloses onClose={close} />
          </Show>
          <div class={["context-menu", { sheet: o().sheet }]} role="menu" ref={place}>
            <Show when={o().sheet}>
              <div class="context-menu-title sheet-title">{o().name}</div>
            </Show>
            <Show when={o().room?.marked_unread || (o().room?.unread_notifications ?? 0) > 0}>
              <button
                role="menuitem"
                onClick={() => {
                  setRoomUnread(o().roomId, false).catch((e) =>
                    console.warn("could not mark the room as read", e),
                  );
                  close();
                }}
              >
                Mark as read
              </button>
              <div class="context-menu-separator" role="separator" />
            </Show>
            <Show when={o().room && !o().room!.is_space}>
              <button
                role="menuitem"
                onClick={() => {
                  const room = o().room!;
                  setRoomTag(o().roomId, room.favourite ? null : "favourite").catch((e) =>
                    console.warn("could not change the tag", e),
                  );
                  close();
                }}
              >
                {o().room!.favourite ? "Remove from favourites" : "Add to favourites"}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  const room = o().room!;
                  setRoomTag(o().roomId, room.low_priority ? null : "low_priority").catch((e) =>
                    console.warn("could not change the tag", e),
                  );
                  close();
                }}
              >
                {o().room!.low_priority ? "Remove from low priority" : "Move to low priority"}
              </button>
              <div class="context-menu-separator" role="separator" />
              <RoomPushChoices roomId={o().roomId} onDone={close} />
            </Show>
            <Show when={o().onSettings}>
              <button
                role="menuitem"
                onClick={() => {
                  o().onSettings!();
                  close();
                }}
              >
                {o().room?.is_space || !o().room ? "Space settings" : "Room settings"}
              </button>
              <div class="context-menu-separator" role="separator" />
            </Show>
            <Show
              when={isMutedNow(o().roomId)}
              fallback={
                <>
                  <button
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={muteOpen() ? "true" : "false"}
                    class="context-menu-submenu-toggle"
                    onClick={() => setMuteOpen(!muteOpen())}
                  >
                    <span>Mute {o().name}</span>
                    <span aria-hidden="true">{muteOpen() ? "⌄" : "›"}</span>
                  </button>
                  <Show when={muteOpen()}>
                    <div class="context-menu-submenu" role="menu">
                      <For each={MUTE_CHOICES}>
                        {(choice) => (
                          <button
                            role="menuitem"
                            onClick={() => {
                              muteRoom(o().roomId, choice.ms);
                              close();
                            }}
                          >
                            {choice.label}
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </>
              }
            >
              <div class="context-menu-title">
                Muted {describeMute(muteEnd(o().roomId) ?? 0)}
              </div>
              <button
                role="menuitem"
                onClick={() => {
                  unmuteRoom(o().roomId);
                  close();
                }}
              >
                Unmute
              </button>
            </Show>
          </div>
        </Portal>
      )}
    </Show>
  );
}
