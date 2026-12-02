// Right-click menu of a room or space: mute its notifications.
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { setRoomUnread, type RoomSummary } from "./lib/api";
import { describeMute, isMutedNow, MUTE_CHOICES, muteEnd, muteRoom, unmuteRoom } from "./lib/mute";

type Open = { roomId: string; name: string; room?: RoomSummary; x: number; y: number };

const [open, setOpen] = createSignal<Open | null>(null);

/**
 * `onContextMenu` handler for a room or space button. Pass the room itself
 * (not a space) to offer "Mark as unread / read".
 */
export function roomMenuHandler(roomId: string, name: string, room?: RoomSummary) {
  return (e: MouseEvent) => {
    e.preventDefault();
    setOpen({ roomId, name, room, x: e.clientX, y: e.clientY });
  };
}

/** Mount once: draws the menu opened by `roomMenuHandler`. */
export default function RoomMenu() {
  let menu: HTMLDivElement | undefined;
  const close = () => setOpen(null);

  onMount(() => {
    const onDown = (e: Event) => {
      if (!menu?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    // Capture, so a right-click on another room closes this menu first.
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    onCleanup(() => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    });
  });

  /** Keep the menu inside the window once it is measured. */
  const place = (el: HTMLDivElement) => {
    menu = el;
    const o = open();
    if (!o) return;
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
          <div class="context-menu" role="menu" ref={place}>
            <Show when={o().room}>
              {(room) => {
                const unread = () => room().marked_unread || room().unread_notifications > 0;
                return (
                  <>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setRoomUnread(o().roomId, !unread()).catch((e) =>
                          console.warn("could not change the unread state", e),
                        );
                        close();
                      }}
                    >
                      {unread() ? "Mark as read" : "Mark as unread"}
                    </button>
                    <div class="context-menu-separator" role="separator" />
                  </>
                );
              }}
            </Show>
            <Show
              when={isMutedNow(o().roomId)}
              fallback={
                <>
                  <div class="context-menu-title">Mute {o().name}</div>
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
