import { createMemo, createSignal, For, Show } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { prefs, setPref } from "./lib/prefs";
import { RoomAvatar } from "./Avatar";
import { ChevronRightIcon, HashIcon, VideoIcon } from "./icons";
import { roomName } from "./lib/people";
import { roomsInSpaces, spaceTree, type SpaceNode } from "./lib/spaces";
import { openRoomMenu } from "./RoomMenu";
import PresenceDot from "./PresenceDot";
import "./styles/spaces.css";

/** "home" lists people, "rooms" lists group rooms, a space ID lists that space's rooms. */
export type View = "home" | "rooms" | `!${string}`;

export const isSpaceView = (view: View): view is `!${string}` => view.startsWith("!");

/** A sub-space drawn as a group of rooms under a header. */
export type SpaceGroup = {
  space: RoomSummary;
  /** 1 for a space inside the one being viewed. */
  depth: number;
  folded: boolean;
  /** What is new inside, shown while it is folded: a count of mentions, or just a dot. */
  unread: number | boolean;
};

export type ListSection = {
  title: string;
  /** Tells sections apart: a sub-space can show under two parents. */
  key: string;
  rooms: RoomSummary[];
  group?: SpaceGroup;
};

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

/** Every room of a node and of the spaces inside it, once. */
function roomsUnder(node: SpaceNode, into = new Map<string, RoomSummary>()) {
  node.rooms.forEach((r) => into.set(r.room_id, r));
  node.children.forEach((c) => roomsUnder(c, into));
  return into;
}

/** Mentions inside, else whether anything is new. Muted rooms don't count. */
function newInside(inside: RoomSummary[], muted: Set<string>): number | boolean {
  const live = inside.filter((r) => !muted.has(r.room_id));
  const mentions = live.reduce((n, r) => n + r.unread_mentions, 0);
  if (mentions > 0) return mentions;
  return live.some((r) => r.is_invite || r.unread_notifications > 0 || r.marked_unread);
}

/**
 * The sub-spaces of a node as groups, each followed by its own rooms and then by
 * the spaces inside it. A folded group draws no more than its header, and the
 * selected room when it is inside.
 */
function groupSections(
  node: SpaceNode,
  depth: number,
  path: string,
  muted: Set<string>,
  shown: (r: RoomSummary) => boolean,
  filtered: boolean,
  selected: string | null | undefined,
  out: ListSection[],
) {
  for (const child of node.children) {
    const inside = [...roomsUnder(child).values()];
    // With a filter on, a group with nothing to show is not worth a header.
    if (filtered && !inside.some(shown)) continue;
    const id = child.space.room_id;
    const folded = prefs().collapsedSpaces.includes(id);
    const key = `${path}/${id}`;
    const rooms = folded
      ? inside.filter((r) => r.room_id === selected && shown(r))
      : sorted(child.rooms.filter(shown), muted);
    out.push({
      title: roomName(child.space),
      key,
      rooms,
      group: { space: child.space, depth, folded, unread: newInside(inside, muted) },
    });
    if (!folded) groupSections(child, depth + 1, key, muted, shown, filtered, selected, out);
  }
}

/**
 * What the sidebar lists for a view, top to bottom. Sections with no room are left out.
 * A room that `filter` refuses is not listed, whatever its section. A space view lists the
 * space's own rooms in sections, then each sub-space as a group; a group that is folded
 * draws only its header, or the `selected` room if that is inside it. The rooms of
 * the sections, in order, are exactly the rows drawn.
 */
export function listSections(
  rooms: RoomSummary[],
  view: View,
  muted: Set<string>,
  filter?: (room: RoomSummary) => boolean,
  selected?: string | null,
): ListSection[] {
  const tree = isSpaceView(view) ? spaceTree(rooms, view) : undefined;
  if (isSpaceView(view) && !tree) return [];
  const inSpaces = roomsInSpaces(rooms);
  const shown = (r: RoomSummary) => !filter || filter(r);
  const own = tree ? tree.rooms : rooms;
  const invites = own.filter((r) => r.is_invite && shown(r));
  const visible = own.filter((r) => {
    if (r.is_invite || !shown(r)) return false;
    if (tree) return true;
    // A space lives on the left, once we are in it.
    if (r.is_space && !r.is_knocked) return false;
    if (view === "home") return r.is_dm;
    // In the Rooms view, optionally leave out rooms that live in a space.
    return !r.is_dm && !(prefs().hideSpaceRooms && inSpaces.has(r.room_id));
  });
  // Rooms with no tag stay in their usual section.
  const plain = visible.filter((r) => !r.favourite && !r.low_priority && !r.is_knocked && !r.is_space);
  const requests = { title: "Requests sent", rooms: visible.filter((r) => r.is_knocked) };
  const favourites = { title: "Favourites", rooms: visible.filter((r) => r.favourite) };
  const lowPriority = { title: "Low priority", rooms: visible.filter((r) => r.low_priority) };
  const sections = tree
    ? [requests, favourites, { title: "Invites", rooms: invites }, { title: "Rooms", rooms: plain }, lowPriority]
    : [
        { title: "Invites", rooms: invites },
        requests,
        favourites,
        { title: view === "home" ? "Direct messages" : "Text rooms", rooms: plain },
        lowPriority,
      ];
  const result = sections
    .filter((s) => s.rooms.length > 0)
    .map((s): ListSection => ({ ...s, key: s.title, rooms: sorted(s.rooms, muted) }));
  if (tree) groupSections(tree, 1, "", muted, shown, !!filter, selected, result);
  return result;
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
  /** A click on the name of a sub-space: show its home. */
  onOpenSpace?: (spaceId: string) => void;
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

/** The header of a sub-space: fold it, open its home, or right-click for its menu. */
function GroupHeader(props: { group: SpaceGroup; onOpenSpace?: (spaceId: string) => void }) {
  const space = () => props.group.space;
  const toggle = () => {
    const id = space().room_id;
    const open = prefs().collapsedSpaces;
    setPref("collapsedSpaces", open.includes(id) ? open.filter((c) => c !== id) : [...open, id]);
  };
  return (
    <div
      class={["space-group", { folded: props.group.folded }]}
      style={{ "--depth": Math.min(props.group.depth, 3) }}
      onContextMenu={(e) => void openRoomMenu(e, space())}
    >
      <button
        class="space-group-chevron"
        aria-expanded={props.group.folded ? "false" : "true"}
        aria-label={`${props.group.folded ? "Unfold" : "Fold"} ${roomName(space())}`}
        onClick={toggle}
      >
        <ChevronRightIcon size={16} />
      </button>
      <button class="space-group-name" title="Open the space home" onClick={() => props.onOpenSpace?.(space().room_id)}>
        <RoomAvatar room={space()} size={20} />
        <span class="room-name">{roomName(space())}</span>
      </button>
      <Show when={props.group.folded && props.group.unread}>
        <Show when={typeof props.group.unread === "number"} fallback={<span class="space-group-dot" aria-label="Unread" />}>
          <span class="badge mention">{props.group.unread as number}</span>
        </Show>
      </Show>
    </div>
  );
}

function Section(props: Props & { id: string; section: ListSection; shown: RoomSummary[] }) {
  return (
    <>
      <Show
        when={props.section.group}
        fallback={<h3 class="room-section">{props.section.title}</h3>}
      >
        {(group) => <GroupHeader group={group()} onOpenSpace={props.onOpenSpace} />}
      </Show>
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
                "drop-before": roomDrag()?.section === props.id && roomDrag()?.over === index(),
                "drop-after":
                  roomDrag()?.section === props.id &&
                  roomDrag()?.over === props.shown.length &&
                  index() === props.shown.length - 1,
              }]}
              data-room-id={room.room_id}
              data-section={props.id}
              onPointerDown={(e) => startRoomDrag(e, room.room_id, props.id, () => props.shown.map((r) => r.room_id))}
              onDragStart={(e) => e.preventDefault()}
              onClick={() => !justDragged && props.onSelect(room.room_id)}
              onContextMenu={(e) => void openRoomMenu(e, room)}
              title={room.room_id}
            >
              <Show
                when={usesAvatar()}
                fallback={
                  <span class="channel-icon" {...(room.is_video_room ? { role: "img", "aria-label": "Video room" } : {})}>
                    <Show when={room.is_video_room} fallback={<HashIcon size={20} />}>
                      <VideoIcon size={20} />
                    </Show>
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
  const sections = createMemo(() => listSections(props.rooms, props.view, props.muted, props.filter, props.selected));
  return (
    <nav
      class="room-list"
      onContextMenu={(e) => {
        if (!(e.target as Element).closest(".room-item, .space-group")) props.onListMenu?.(e);
      }}
    >
      {/* By key: a section keeps its rows while what is in it changes. */}
      <For each={sections().map((s) => s.key)}>
        {(key) => {
          const section = () => sections().find((s) => s.key === key);
          return (
            <Show when={section()}>
              {(s) => <Section {...props} id={key} section={s()} shown={s().rooms} />}
            </Show>
          );
        }}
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
