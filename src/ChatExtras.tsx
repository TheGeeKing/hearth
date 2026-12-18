import { createEffect, onCleanup, Show } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { resetPrefill } from "./lib/prefill";
import { noteOpened, resetRecentRooms } from "./lib/recentRooms";
import { helpOpen, resetShortcuts, switcherOpen } from "./lib/shortcuts";
import QuickSwitcher from "./QuickSwitcher";
import Shortcuts, { ShortcutHelp } from "./Shortcuts";
import type { View } from "./RoomList";

/** What lives in the chat without being part of its layout: windows and shortcuts. */
export default function ChatExtras(props: {
  rooms: readonly RoomSummary[];
  /** The open room. */
  selected: string | null;
  view: View;
  /** IDs of the rooms and spaces muted right now. */
  muted: Set<string>;
  /** The rooms of the sidebar as listed, top to bottom. */
  order: () => string[];
}) {
  // The latest rooms, for the switcher.
  createEffect(
    () => props.selected,
    (id) => {
      if (id) noteOpened(id);
    },
  );
  // Belongs to the account: gone with it. Disposal may not write signals, so just after.
  onCleanup(() =>
    queueMicrotask(() => {
      resetRecentRooms();
      resetPrefill();
      resetShortcuts();
    }),
  );
  return (
    <>
      <Shortcuts
        context={() => ({ rooms: props.rooms, selected: props.selected, muted: props.muted, order: props.order })}
      />
      <Show when={switcherOpen()}>
        <QuickSwitcher rooms={props.rooms} selected={props.selected} muted={props.muted} />
      </Show>
      <Show when={helpOpen()}>
        <ShortcutHelp />
      </Show>
    </>
  );
}
