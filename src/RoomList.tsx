import { createMemo, createSignal, For, Show } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { prefs, setPref } from "./lib/prefs";
import { RoomAvatar } from "./Avatar";
import { HashIcon } from "./icons";
import { roomName } from "./lib/people";
import { roomsInSpaces, spaceRoomIds } from "./lib/spaces";
import { openRoomMenu } from "./RoomMenu";
import PresenceDot from "./PresenceDot";

/** "home" lists people, "rooms" lists group rooms, a space ID lists that space's rooms. */
export type View = "home" | "rooms" | `!${string}`;

export const isSpaceView = (view: View): view is `!${string}` => view.startsWith("!");

export type ListSection = { title: string; rooms: RoomSummary[] };

const isUnread = (r: RoomSummary, muted: Set<string>) =>
  !muted.has(r.room_id) && (r.unread_notifications > 0 || r.marked_unread);

/** The rooms of one section, in the order chosen. Sorts `list` in place. */
function sorted(list: RoomSummary[], muted: Set<string>): RoomSummary[] {
  const recent = (a: RoomSummary, b: RoomSummary) => (b.last_activity ?? 0) - (a.last_activity ?? 0);
  switch (prefs().roomSort) {
    case "az":
      return list.sort((a, b) => roomName(a).localeCompare(roomName(b), undefined, { sensitivity: "base" }));
    case "custom": {
      const order = prefs().roomOrder;
      const rank = (r: RoomSummary) => {
        const i = order.indexOf(r.room_id);
        return i < 0 ? order.length : i;
      };
      // Not placed yet: after the placed ones, newest first.
      return list.sort((a, b) => rank(a) - rank(b) || recent(a, b));
    }
    case "unread":
      return list.sort((a, b) => Number(isUnread(b, muted)) - Number(isUnread(a, muted)) || recent(a, b));
    default:
      return list.sort(recent);
  }
}

/**
 * What the sidebar lists for a view, top to bottom. Sections with no room are left out.
 * A room that `filter` refuses is not listed, whatever its section; a space view still
 * holds what the space lists.
 */
export function listSections(
  rooms: RoomSummary[],
  view: View,
  muted: Set<string>,
  filter?: (room: RoomSummary) => boolean,
): ListSection[] {
  const space = isSpaceView(view) ? spaceRoomIds(rooms, view) : null;
  const inSpaces = roomsInSpaces(rooms);
  const shown = (r: RoomSummary) => !filter || filter(r);
  const invites = rooms.filter((r) => r.is_invite && (!space || space.has(r.room_id)) && shown(r));
  const visible = rooms.filter((r) => {
    if (r.is_invite || !shown(r)) return false;
    if (space) return space.has(r.room_id);
    if (r.is_space) return false;
    if (view === "home") return r.is_dm;
    // In the Rooms view, optionally leave out rooms that live in a space.
    return !r.is_dm && !(prefs().hideSpaceRooms && inSpaces.has(r.room_id));
  });
  // Rooms with no tag stay in their usual section.
  const plain = visible.filter((r) => !r.favourite && !r.low_priority && !r.is_knocked && !r.is_space);
  const requests = { title: "Requests sent", rooms: visible.filter((r) => r.is_knocked) };
  const favourites = { title: "Favourites", rooms: visible.filter((r) => r.favourite) };
  const lowPriority = { title: "Low priority", rooms: visible.filter((r) => r.low_priority) };
  const sections = space
    ? [requests, favourites, { title: "Invites", rooms: invites }, { title: "Rooms", rooms: plain }, lowPriority]
    : [
        { title: "Invites", rooms: invites },
        requests,
        favourites,
        { title: view === "home" ? "Direct messages" : "Text rooms", rooms: plain },
        lowPriority,
      ];
  return sections.filter((s) => s.rooms.length > 0).map((s) => ({ ...s, rooms: sorted(s.rooms, muted) }));
}

type Props = {
  rooms: RoomSummary[];
  /** IDs of the rooms and spaces muted right now. */
  muted: Set<string>;
  view: View;
  selected: string | null;
  onSelect: (roomId: string) => void;
  /** A right-click beside the rooms. */
  onListMenu?: (e: MouseEvent) => void;
  /** Rooms it refuses are not listed. */
  filter?: (room: RoomSummary) => boolean;
};

const [roomDrag, setRoomDrag] = createSignal<{ id: string; over: number; section: string } | null>(null);
let justDragged = false;

/** Drag a room within its list (custom sort). Pointer events: file drops take the webview's own drag. */
function startRoomDrag(e: PointerEvent, id: string, section: string, ids: () => string[]) {
  if (e.button !== 0 || prefs().roomSort !== "custom") return;
  const startY = e.clientY;
  let active = false;
  const slots = () =>
    [...document.querySelectorAll<HTMLElement>("[data-room-id]")].filter((el) => el.dataset.section === section);
  const slotAt = (y: number) => {
    const found = slots().findIndex((el) => {
      const r = el.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return found < 0 ? slots().length : found;
  };
  const move = (ev: PointerEvent) => {
    if (!active && Math.abs(ev.clientY - startY) > 6) active = true;
    if (active) setRoomDrag({ id, over: slotAt(ev.clientY), section });
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    setRoomDrag(null);
    if (!active) return;
    justDragged = true;
    setTimeout(() => (justDragged = false), 0);
    const list = ids();
    const from = list.indexOf(id);
    const over = slotAt(ev.clientY);
    list.splice(from, 1);
    list.splice(over > from ? over - 1 : over, 0, id);
    // Rooms of this list first, in their new order; the rest keep their places.
    setPref("roomOrder", [...list, ...prefs().roomOrder.filter((r) => !list.includes(r))]);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

function Section(props: Props & { title: string; shown: RoomSummary[] }) {
  return (
    <>
      <h3 class="room-section">{props.title}</h3>
      <For each={props.shown}>
        {(room, index) => {
          const muted = () => props.muted.has(room.room_id);
          const unread = () => (muted() ? 0 : room.unread_notifications || (room.marked_unread ? 1 : 0));
          const usesAvatar = () => room.is_dm || room.is_invite;
          return (
            <button
              class={["room-item", {
                selected: props.selected === room.room_id,
                unread: unread() > 0 || room.is_invite,
                channel: !usesAvatar(),
                muted: muted(),
                dragging: roomDrag()?.id === room.room_id,
                "drop-before": roomDrag()?.section === props.title && roomDrag()?.over === index(),
                "drop-after":
                  roomDrag()?.section === props.title &&
                  roomDrag()?.over === props.shown.length &&
                  index() === props.shown.length - 1,
              }]}
              data-room-id={room.room_id}
              data-section={props.title}
              onPointerDown={(e) => startRoomDrag(e, room.room_id, props.title, () => props.shown.map((r) => r.room_id))}
              onDragStart={(e) => e.preventDefault()}
              onClick={() => !justDragged && props.onSelect(room.room_id)}
              onContextMenu={(e) => void openRoomMenu(e, room)}
              title={room.room_id}
            >
              <Show
                when={usesAvatar()}
                fallback={
                  <span class="channel-icon">
                    <HashIcon size={20} />
                  </span>
                }
              >
                <span class="presence-wrap">
                  <RoomAvatar room={room} size={32} />
                  <Show when={room.dm_user && !room.is_invite}>
                    <PresenceDot userId={room.dm_user!} />
                  </Show>
                </span>
              </Show>
              <span class="room-name">{roomName(room)}</span>
              <Show when={room.is_empty && roomName(room) !== "Empty room"}>
                <span class="room-empty" title="Nobody else is in this conversation">
                  empty
                </span>
              </Show>
              <Show when={!muted() && (room.unread_mentions > 0 || (room.is_dm && room.unread_notifications > 0))}>
                <span class="badge mention">{room.unread_mentions || room.unread_notifications}</span>
              </Show>
            </button>
          );
        }}
      </For>
    </>
  );
}

export default function RoomList(props: Props) {
  const sections = createMemo(() => listSections(props.rooms, props.view, props.muted, props.filter));
  return (
    <nav
      class="room-list"
      onContextMenu={(e) => {
        if (!(e.target as Element).closest(".room-item")) props.onListMenu?.(e);
      }}
    >
      {/* By title: a section keeps its rows while what is in it changes. */}
      <For each={sections().map((s) => s.title)}>
        {(title) => (
          <Section {...props} title={title} shown={sections().find((s) => s.title === title)?.rooms ?? []} />
        )}
      </For>
      <Show when={props.rooms.length === 0}>
        <p class="muted pad">Loading rooms…</p>
      </Show>
      <Show when={props.rooms.length > 0 && sections().length === 0 && !props.filter}>
        <p class="muted pad small">
          {props.view === "home"
            ? "No direct messages yet."
            : isSpaceView(props.view)
              ? "You haven't joined any room of this space."
              : "You're not in any rooms yet."}
        </p>
      </Show>
    </nav>
  );
}
