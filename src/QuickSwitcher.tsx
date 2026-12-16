import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { RoomAvatar } from "./Avatar";
import type { RoomSummary } from "./lib/api";
import { explore, openRoom, startChat } from "./lib/navigation";
import { offerText } from "./lib/prefill";
import { localpart, roomName } from "./lib/people";
import { recentRooms } from "./lib/recentRooms";
import { roomKeys } from "./lib/roomKeys";
import { closeSwitcher } from "./lib/shortcuts";
import { findPlaces, MAX_PLACES } from "./lib/switcher";
import { CompassIcon, SearchIcon, UsersIcon } from "./icons";
import { Dialog } from "./ui";
import "./styles/finding.css";

/** What a row does when it is chosen. */
type Option = {
  id: string;
  key: string;
  run: () => void;
  /** A place to go to... */
  room?: RoomSummary;
  /** ...or something to do with the text. */
  action?: { label: string; icon: "search" | "people" | "explore" };
};

/**
 * Go to a room, a conversation or a space by typing a few letters of its name.
 * Below the rooms, with a text typed: look for it in messages, people or public rooms.
 */
export default function QuickSwitcher(props: {
  rooms: readonly RoomSummary[];
  /** The open room. */
  selected: string | null;
  muted: Set<string>;
}) {
  const uid = createUniqueId();
  const [text, setText] = createSignal("");
  /** Who the arrows reached, and what was typed then. */
  const [pointed, setPointed] = createSignal<{ key: string; text: string } | null>(null);
  let list!: HTMLDivElement;

  const typed = () => text().trim();
  const places = createMemo(() => findPlaces(props.rooms, typed(), recentRooms(props.selected)).slice(0, MAX_PLACES));
  /** The room on screen has a search to put the text in. */
  const canSearchHere = roomKeys() !== null;
  /** The name of the space that lists a room, for the line under its name. */
  const spaceOf = createMemo(() => {
    const names = new Map<string, string>();
    for (const space of props.rooms) {
      if (!space.is_space) continue;
      for (const child of space.children) if (!names.has(child)) names.set(child, roomName(space));
    }
    return names;
  });

  const options = createMemo<Option[]>(() => {
    const found: Option[] = places().map(({ room }) => ({
      id: `${uid}-${room.room_id}`,
      key: room.room_id,
      room,
      // A space we are in shows its home, an invitation to one its own view.
      run: () => openRoom(room.room_id),
    }));
    const q = typed();
    if (!q) return found;
    const action = (key: string, label: string, icon: "search" | "people" | "explore", run: () => void): Option => ({
      id: `${uid}-${key}`,
      key,
      action: { label, icon },
      run,
    });
    return [
      ...found,
      ...(canSearchHere ? [action("search", `Search messages for “${q}”`, "search", () => roomKeys()?.find(q))] : []),
      action("people", `Find people named “${q}”`, "people", () => {
        offerText("people", q);
        startChat();
      }),
      action("explore", `Explore public rooms for “${q}”`, "explore", () => {
        offerText("explore", q);
        explore();
      }),
    ];
  });

  /** What Enter takes: the one pointed at, else the first. */
  const active = createMemo(() => {
    const at = pointed();
    return options().find((o) => at?.text === typed() && o.key === at.key) ?? options()[0];
  });

  function choose(option: Option | undefined) {
    if (!option) return;
    closeSwitcher();
    option.run();
  }

  function move(step: number) {
    const all = options();
    if (all.length === 0) return;
    const at = all.findIndex((o) => o.key === active()?.key);
    const next = all[(at + step + all.length) % all.length];
    setPointed({ key: next.key, text: typed() });
    document.getElementById(next.id)?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    // These keys first belong to an input method that is composing.
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      choose(active());
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    }
  }

  const unread = (room: RoomSummary) =>
    props.muted.has(room.room_id) ? 0 : room.unread_mentions || room.unread_notifications;
  /** The line under a name: who it is with, or where it lives. */
  const detail = (room: RoomSummary) =>
    room.is_invite
      ? "Invitation"
      : room.is_knocked
        ? "Request sent"
        : room.is_space
          ? "Space"
          : room.dm_user
            ? room.dm_user
            : (spaceOf().get(room.room_id) ?? room.aliases[0] ?? localpart(room.room_id));

  return (
    <Dialog label="Go to" class="switcher" onClose={closeSwitcher}>
      <input
        role="combobox"
        aria-label="Go to a room or a person"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={`${uid}-list`}
        aria-activedescendant={active()?.id}
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={onKeyDown}
        placeholder="Go to a room, a person or a space"
        autocomplete="off"
        spellcheck="false"
        autofocus
      />
      <div class="switcher-results" ref={list}>
        <div role="listbox" id={`${uid}-list`} aria-label="Places">
          <For each={options()} keyed={(o) => o.key}>
            {(option) => (
              <div
                role="option"
                id={option().id}
                class={["switcher-row", { active: active()?.key === option().key, action: !!option().action }]}
                aria-selected={active()?.key === option().key ? "true" : "false"}
                // The keyboard stays in the box.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(option())}
              >
                <Show
                  when={option().room}
                  keyed
                  fallback={
                    <Show when={option().action}>
                      {(action) => (
                        <>
                          <span class="switcher-icon">
                            <Show when={action().icon === "search"}>
                              <SearchIcon size={20} />
                            </Show>
                            <Show when={action().icon === "people"}>
                              <UsersIcon size={20} />
                            </Show>
                            <Show when={action().icon === "explore"}>
                              <CompassIcon size={20} />
                            </Show>
                          </span>
                          <span class="switcher-text">
                            <strong>{action().label}</strong>
                          </span>
                        </>
                      )}
                    </Show>
                  }
                >
                  {(room) => (
                    <>
                      <RoomAvatar room={room} size={32} />
                      <span class="switcher-text">
                        <strong>{roomName(room)}</strong>
                        <span class="muted small">{detail(room)}</span>
                      </span>
                      <Show when={unread(room) > 0}>
                        <span class="badge mention">{unread(room)}</span>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            )}
          </For>
        </div>
        <div class="people-status small muted" role="status">
          <Show when={places().length === 0}>
            <p>{typed() ? "No room or conversation matches." : "You have no rooms yet."}</p>
          </Show>
        </div>
      </div>
    </Dialog>
  );
}
