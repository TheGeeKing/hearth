// The home of a space: what it is, and every room it lists, also those we are
// not in, with a way in. Shown in the main area while a space is open and no
// room is. What other servers say about a room is shown as plain text.
import { createEffect, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { openLink } from "./lib/share";
import {
  joinSpaceChild,
  knockSpaceChild,
  removeSpaceChild,
  roomMenuInfo,
  spaceHome,
  type RoomMenuInfo,
  type RoomSummary,
  type SpaceChild,
} from "./lib/api";
import { RoomAvatar } from "./Avatar";
import { openContextMenuAt, type MenuItem } from "./ContextMenu";
import { GearIcon, HashIcon, LayersIcon, PlusIcon, UserPlusIcon, VideoIcon } from "./icons";
import { openDialog } from "./lib/dialogs";
import { hrefOf, splitLinks } from "./lib/links";
import { parseMatrixLink } from "./lib/matrixLink";
import { openRoomLink } from "./lib/roomLinks";
import { roomName } from "./lib/people";
import { plainRoom } from "./lib/spaces";
import { showToast } from "./lib/toast";
import { openRoomMenu } from "./RoomMenu";
import { Modal, useAction } from "./ui";
import "./styles/spaces.css";

/** The part of the answer that says a page came for a list that was replaced. */
const REPLACED = "This list was replaced";

/** Text with its links: rooms open here, the rest in the browser. */
function Linked(props: { text: string }) {
  return (
    <For each={splitLinks(props.text)}>
      {(part) =>
        typeof part === "string" ? (
          part
        ) : (
          <a
            href={hrefOf(part.url)}
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              const link = parseMatrixLink(hrefOf(part.url));
              if (link?.kind === "room") openRoomLink(link);
              else openLink(hrefOf(part.url));
            }}
          >
            {part.url}
          </a>
        )
      }
    </For>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function SpaceHome(props: {
  space: RoomSummary;
  /** The room list: right-clicking a joined room opens its menu. */
  rooms: readonly RoomSummary[];
  onOpenRoom: (roomId: string) => void;
  /** Show the home of a space inside this one. */
  onOpenSpace: (spaceId: string) => void;
}) {
  // The page keys this by space: a home is made for one space only.
  const spaceId = untrack(() => props.space.room_id);
  const [children, setChildren] = createSignal<SpaceChild[]>([]);
  const [endReached, setEndReached] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [info, setInfo] = createSignal<RoomMenuInfo | null>(null);
  /** The row being asked to join, and what the asker writes. */
  const [asking, setAsking] = createSignal<string | null>(null);
  const [reason, setReason] = createSignal("");
  const [removing, setRemoving] = createSignal<SpaceChild | null>(null);
  const joining = useAction();
  let disposed = false;
  /** Counts the loads, so that an answer that was overtaken is dropped. */
  let turn = 0;
  onCleanup(() => (disposed = true));

  async function load(more: boolean) {
    const mine = ++turn;
    setLoading(true);
    setError("");
    try {
      const page = await spaceHome(spaceId, more);
      if (disposed || mine !== turn) return;
      setChildren(page.rooms);
      setEndReached(page.end_reached);
      setLoaded(true);
    } catch (e) {
      if (disposed || mine !== turn) return;
      // The account or the space changed under the request: not an error to show.
      if (!String(e).includes(REPLACED)) setError(String(e));
    } finally {
      if (!disposed && mine === turn) setLoading(false);
    }
  }

  onSettled(() => {
    void load(false);
    roomMenuInfo(spaceId).then(
      (found) => disposed || setInfo(found),
      () => {},
    );
  });

  // The space lists other rooms now: what is shown is out of date.
  let seen: string | undefined;
  createEffect(
    () => props.space.children.join("\n"),
    (key) => {
      if (seen !== undefined && seen !== key) void load(false);
      seen = key;
    },
  );

  const shown = () => {
    const q = query().trim().toLowerCase();
    if (!q) return children();
    return children().filter((c) => `${c.name}\n${c.topic ?? ""}`.toLowerCase().includes(q));
  };

  /** One row changed, without loading the page again: the list keeps its place. */
  const setState = (id: string, state: SpaceChild["state"]) =>
    setChildren((all) => all.map((c) => (c.room_id === id ? { ...c, state } : c)));

  async function join(child: SpaceChild) {
    const id = await joining.run(() => joinSpaceChild(spaceId, child.room_id));
    if (id && !disposed) setState(child.room_id, "joined");
  }

  async function ask(child: SpaceChild) {
    const id = await joining.run(() => knockSpaceChild(spaceId, child.room_id, reason().trim() || null));
    if (!id || disposed) return;
    setAsking(null);
    setState(child.room_id, "knocked");
  }

  function open(child: SpaceChild) {
    if (child.is_space) props.onOpenSpace(child.room_id);
    else props.onOpenRoom(child.room_id);
  }

  const listed = (child: SpaceChild) => props.rooms.find((r) => r.room_id === child.room_id);

  function openAddMenu(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const items: MenuItem[] = [
      { label: "New room", icon: () => <HashIcon size={18} />, onClick: () => openDialog({ kind: "new-room", roomId: spaceId }) },
      { label: "New video room", icon: () => <VideoIcon size={18} />, onClick: () => openDialog({ kind: "new-room", roomId: spaceId, video: true }) },
      { label: "New space", icon: () => <LayersIcon size={18} />, onClick: () => openDialog({ kind: "new-space", roomId: spaceId }) },
      { label: "Existing rooms", icon: () => <PlusIcon size={18} />, onClick: () => openDialog({ kind: "add-rooms", roomId: spaceId }) },
    ];
    openContextMenuAt(rect.left, rect.bottom + 4, items, { keyboard: e.detail === 0 });
  }

  return (
    <section class="space-home" aria-label={`${roomName(props.space)} home`}>
      <header class="space-home-header">
        <RoomAvatar room={props.space} size={72} />
        <div class="space-home-title">
          <h2>{roomName(props.space)}</h2>
          <Show when={props.space.topic}>
            {(topic) => (
              <p class="space-home-topic">
                <Linked text={topic()} />
              </p>
            )}
          </Show>
          <p class="muted small">{plural(props.space.member_count, "member")}</p>
          <div class="row space-home-actions">
            <Show when={info()?.can_invite}>
              <button onClick={() => openDialog({ kind: "invite", roomId: spaceId })}>
                <UserPlusIcon size={16} /> Invite
              </button>
            </Show>
            <button onClick={() => openDialog({ kind: "settings", roomId: spaceId })}>
              <GearIcon size={16} /> Settings
            </button>
            <Show when={info()?.can_edit_space}>
              <button aria-haspopup="menu" onClick={openAddMenu}>
                <PlusIcon size={16} /> Add
              </button>
            </Show>
          </div>
        </div>
      </header>

      <input
        class="space-home-search"
        type="search"
        aria-label="Search the rooms of this space"
        placeholder="Search by name or topic"
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
      />
      <Show when={joining.error()}>
        <p class="error small" role="alert">
          {joining.error()}
        </p>
      </Show>

      <div class="space-home-list">
        <Show when={loaded()}>
          <Show
            when={shown().length > 0}
            fallback={
              <p class="muted pad">
                {children().length === 0
                  ? "Nothing is in this space yet."
                  : `No room matches "${query().trim()}".`}
              </p>
            }
          >
            <ul class="space-rooms">
              <For each={shown()} keyed={(c) => c.room_id}>
                {(child) => (
                  <li
                    class="space-room"
                    onContextMenu={(e) => {
                      const room = listed(child());
                      if (child().state === "joined" && room) void openRoomMenu(e, room);
                    }}
                  >
                    <RoomAvatar room={plainRoom({ ...child(), member_count: child().members })} size={40} />
                    <div class="space-room-text">
                      <strong class="room-name">
                        {child().name}
                        <Show when={child().suggested}>
                          <span class="space-suggested">Suggested</span>
                        </Show>
                      </strong>
                      <Show when={child().topic}>
                        <span class="muted small space-room-topic">{child().topic}</span>
                      </Show>
                      <span class="muted small">
                        {child().is_space ? `Space · ${plural(child().children_count, "room")} · ` : ""}
                        {plural(child().members, "member")}
                      </span>
                    </div>
                    <Show when={info()?.can_edit_space}>
                      <button
                        class="link"
                        aria-label={`Remove ${child().name} from this space`}
                        onClick={() => setRemoving(child())}
                      >
                        Remove
                      </button>
                    </Show>
                    <Show
                      when={child().state === null}
                      fallback={
                        <Show
                          when={child().state === "knocked"}
                          fallback={
                            <button onClick={() => (child().state === "invited" ? props.onOpenRoom(child().room_id) : open(child()))}>
                              {child().state === "invited" ? "View invitation" : "Open"}
                            </button>
                          }
                        >
                          <button disabled>Requested</button>
                        </Show>
                      }
                    >
                      <Show
                        when={child().access !== "closed"}
                        fallback={<span class="muted small">Invite only</span>}
                      >
                        <Show
                          when={child().access === "ask"}
                          fallback={
                            <button disabled={joining.busy()} onClick={() => void join(child())}>
                              Join
                            </button>
                          }
                        >
                          <button
                            disabled={joining.busy()}
                            title="This room needs an admin's approval"
                            onClick={() => {
                              setReason("");
                              setAsking(asking() === child().room_id ? null : child().room_id);
                            }}
                          >
                            Ask to join
                          </button>
                        </Show>
                      </Show>
                    </Show>
                    <Show when={asking() === child().room_id}>
                      <form
                        class="row-form knock-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void ask(child());
                        }}
                      >
                        <input
                          aria-label="Why you'd like to join"
                          value={reason()}
                          onInput={(e) => setReason(e.currentTarget.value)}
                          placeholder="Say why you'd like to join (optional)"
                          maxlength={500}
                          autofocus
                        />
                        <button type="submit" disabled={joining.busy()}>
                          Send request
                        </button>
                      </form>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
        <Show when={loading() && !loaded()}>
          <p class="muted pad">Loading rooms…</p>
        </Show>
        <Show when={error()}>
          <div class="pad">
            <p class="error small" role="alert">
              Could not load the rooms of this space: {error()}
            </p>
            <button onClick={() => void load(loaded())}>Try again</button>
          </div>
        </Show>
        <Show when={loaded() && !endReached() && !error()}>
          <button class="link" disabled={loading()} onClick={() => void load(true)}>
            {loading() ? "Loading…" : "Load more"}
          </button>
        </Show>
      </div>

      <Show when={removing()}>
        {(child) => (
          <RemoveDialog
            spaceName={roomName(props.space)}
            child={child()}
            spaceId={spaceId}
            onClose={() => setRemoving(null)}
            onRemoved={() => {
              setRemoving(null);
              setChildren((all) => all.filter((c) => c.room_id !== child().room_id));
              showToast(`Removed ${child().name} from ${roomName(props.space)}`);
            }}
          />
        )}
      </Show>
    </section>
  );
}

function RemoveDialog(props: {
  spaceName: string;
  child: SpaceChild;
  spaceId: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { busy, error, run } = useAction();
  async function remove() {
    const done = await run(async () => {
      await removeSpaceChild(props.spaceId, props.child.room_id);
      return true;
    });
    if (done) props.onRemoved();
  }
  return (
    <Modal title={`Remove ${props.child.name}?`} onClose={props.onClose}>
      <p class="muted">
        It will no longer be listed in {props.spaceName}. The {props.child.is_space ? "space" : "room"} itself stays as
        it is, with everything in it.
      </p>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={props.onClose} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={() => void remove()} disabled={busy()}>
          {busy() ? "Removing…" : "Remove from this space"}
        </button>
      </div>
    </Modal>
  );
}
