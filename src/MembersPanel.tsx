import { createMemo, createSignal, Errored, flush, For, Loading, onSettled, Show, untrack } from "solid-js";
import { listRoomPeople, roomPermissions, type RoomMember } from "./lib/api";
import { notes, userName } from "./lib/people";
import { groupOf, memberGroups, type GroupKey } from "./lib/memberGroups";
import { openDialog } from "./lib/dialogs";
import { onSettledAsync } from "./lib/lifecycle";
import { CloseIcon, SearchIcon, UserPlusIcon, UsersIcon } from "./icons";
import { UserAvatar } from "./Avatar";
import PresenceDot from "./PresenceDot";
import BannedPeople, { createBanned } from "./BannedPeople";
import { Async } from "./ui";
import { watchPresence } from "./lib/presence";
import { listen } from "@tauri-apps/api/event";
import type { ListDiff } from "./lib/listDiff";
import { memberChanges, openUserMenu } from "./UserActions";
import "./styles/members.css";

/** Rows drawn above and below what can be seen. */
const OVERSCAN = 10;
/** Until a real row has been measured. */
const FALLBACK_ROW = 48;
const FALLBACK_VIEW = 600;

type Row =
  | { kind: "heading"; key: string; title: string; count: number }
  | { kind: "person"; key: string; person: RoomMember; group: GroupKey };

const BADGES: Partial<Record<GroupKey, string>> = { admins: "Admin", moderators: "Mod" };

/**
 * The side panel listing a room's people: joined and invited, by rank. Only
 * the rows that can be seen are drawn, so a room of thousands stays light.
 * Clicking one opens their profile; right-click opens what can be done.
 */
export default function MembersPanel(props: {
  roomId: string;
  onOpenProfile: (userId: string, anchor: Element) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = createSignal("");
  const [showBanned, setShowBanned] = createSignal(false);
  const [reloads, setReloads] = createSignal(0);

  // The old list stays on screen while the new one is on its way.
  const data = createMemo(() => {
    reloads();
    memberChanges();
    return listRoomPeople(props.roomId);
  });
  const perms = createMemo(() => roomPermissions(props.roomId).catch(() => null));
  const { banned, mayUnban } = createBanned(() => props.roomId, reloads);
  const bannedCount = createMemo(() => banned().length);

  // The room's member count changes: somebody joined, left or was removed.
  onSettledAsync(async (cleanup, gone) => {
    /** Unknown at first: the first update may be the change itself, so it reads the list again too. */
    let count: number | null = null;
    const unlisten = await listen<ListDiff<{ room_id: string; member_count: number }>[]>("room-list", (e) => {
      for (const diff of e.payload) {
        const values = "values" in diff ? diff.values : "value" in diff ? [diff.value] : [];
        for (const room of values) {
          if (room.room_id !== props.roomId || room.member_count === count) continue;
          count = room.member_count;
          setReloads((n) => n + 1);
        }
      }
    });
    if (gone()) unlisten();
    else cleanup(unlisten);
  });

  // Sorting and searching look at the alias of everybody: follow the few aliases there are,
  // not one source for each of thousands of people.
  const aliases = createMemo(() => JSON.stringify(Object.entries(notes).map(([id, note]) => [id, note?.alias ?? ""])));
  const groups = createMemo(() => {
    aliases();
    const [people, typed] = [data(), query()];
    return untrack(() => memberGroups(people, typed));
  });
  const rows = createMemo<Row[]>(() =>
    groups().flatMap((g) => [
      { kind: "heading" as const, key: `heading:${g.key}`, title: g.title, count: g.people.length },
      ...g.people.map((person) => ({ kind: "person" as const, key: person.user_id, person, group: g.key })),
    ]),
  );
  const at = createMemo(() => new Map(rows().map((row, i) => [row.key, i])));
  const peopleAt = createMemo(() => rows().flatMap((row, i) => (row.kind === "person" ? [i] : [])));

  // --- Which rows are drawn: one fixed height, measured on a real row ---
  const [rowHeight, setRowHeight] = createSignal(FALLBACK_ROW);
  const [scrolled, setScrolled] = createSignal(0);
  const [seen, setSeen] = createSignal(FALLBACK_VIEW);
  let scroller!: HTMLDivElement;
  let probe!: HTMLDivElement;
  onSettled(() => {
    const measure = () => {
      setSeen(scroller.clientHeight || FALLBACK_VIEW);
      setRowHeight(probe.offsetHeight || FALLBACK_ROW);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(probe);
    return () => observer.disconnect();
  });
  const first = () => Math.max(0, Math.floor(scrolled() / rowHeight()) - OVERSCAN);
  const last = () => Math.min(rows().length, Math.ceil((scrolled() + seen()) / rowHeight()) + OVERSCAN);
  const drawn = createMemo(() => rows().slice(first(), last()));
  watchPresence(() => drawn().flatMap((row) => (row.kind === "person" ? [row.person.user_id] : [])));

  // --- Keyboard: one tab stop for the list ---
  const [chosen, setChosen] = createSignal<string | null>(null);
  const current = () => {
    const key = chosen();
    if (key !== null && at().has(key)) return key;
    const [firstPerson] = peopleAt();
    return firstPerson === undefined ? null : rows()[firstPerson].key;
  };
  /** The row that takes the Tab key: the one we are at, or the first one in sight when that has scrolled away. */
  const stop = () => {
    const key = current();
    const index = key === null ? undefined : at().get(key);
    if (index !== undefined && index >= first() && index < last()) return key;
    const near = peopleAt().find((i) => i >= first() && i < last());
    return near === undefined ? null : rows()[near].key;
  };

  function focusPerson(key: string, scrollToStart = false) {
    const index = at().get(key);
    if (index === undefined) return;
    // Bring it in first: only drawn rows can take the focus.
    const top = scrollToStart ? 0 : index * rowHeight();
    const bottom = (index + 1) * rowHeight();
    let to = scroller.scrollTop;
    if (scrollToStart || top < to) to = top;
    else if (bottom > to + seen()) to = bottom - seen();
    scroller.scrollTop = to;
    setScrolled(to);
    setChosen(key);
    flush();
    [...scroller.querySelectorAll<HTMLElement>(".member-item")].find((b) => b.dataset.key === key)?.focus();
  }

  function onKeyDown(e: KeyboardEvent) {
    const list = peopleAt();
    if (list.length === 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    const key = current();
    const place = Math.max(0, list.indexOf(key === null ? -1 : (at().get(key) ?? -1)));
    const to = {
      ArrowDown: Math.min(list.length - 1, place + 1),
      ArrowUp: Math.max(0, place - 1),
      Home: 0,
      End: list.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    focusPerson(rows()[list[to]].key, e.key === "Home");
  }

  return (
    <aside class="thread-panel members-panel" aria-label="Members">
      <header class="thread-header">
        <span class="header-icon">
          <UsersIcon size={20} />
        </span>
        <strong class="thread-title">
          <Errored fallback="Members">
            <Loading fallback="Members">Members — {data().length}</Loading>
          </Errored>
        </strong>
        <Loading fallback={null}>
          <Show when={perms()?.can_invite}>
            <button
              class="icon-button"
              title="Invite people"
              aria-label="Invite people"
              onClick={() => openDialog({ kind: "invite", roomId: props.roomId })}
            >
              <UserPlusIcon />
            </button>
          </Show>
        </Loading>
        <button class="icon-button" title="Close" onClick={() => props.onClose()}>
          <CloseIcon />
        </button>
      </header>
      <div class="members-tools">
        <label class="members-search">
          <SearchIcon size={16} />
          <input
            type="search"
            aria-label="Search members"
            placeholder="Search members"
            value={query()}
            autocomplete="off"
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </label>
        <Errored fallback={null}>
          <Loading fallback={null}>
            <Show when={bannedCount() > 0 && mayUnban()}>
              <button
                class="members-banned"
                aria-pressed={showBanned() ? "true" : "false"}
                onClick={() => setShowBanned(!showBanned())}
              >
                Banned ({bannedCount()})
              </button>
            </Show>
          </Loading>
        </Errored>
      </div>
      <Show
        when={!showBanned()}
        fallback={
          <div class="thread-scroll members-banned-list">
            <BannedPeople roomId={props.roomId} />
          </div>
        }
      >
        <div
          class="thread-scroll member-scroll"
          ref={scroller}
          aria-label="People in this room"
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop)}
          onKeyDown={onKeyDown}
        >
          <div class="member-probe" ref={probe} aria-hidden="true">
            <span class="avatar-probe" />
            <span class="probe-text">
              <strong>Ag</strong>
              <span class="muted small">@ag:hs</span>
            </span>
          </div>
          <Async failed="Couldn't load the member list">
            <Show when={rows().length === 0}>
              <p class="muted small members-empty">{query().trim() ? "Nobody matches." : "Nobody is here."}</p>
            </Show>
            <div style={{ height: `${first() * rowHeight()}px` }} aria-hidden="true" />
            <div class="member-rows" style={{ "--member-row": `${rowHeight()}px` }}>
              <For each={drawn()} keyed={(row) => row.key}>
                {(row) => (
                  <Show
                    when={row().kind === "person" && (row() as Extract<Row, { kind: "person" }>)}
                    fallback={
                      <h3 class="member-heading">
                        {(row() as Extract<Row, { kind: "heading" }>).title} ·{" "}
                        {(row() as Extract<Row, { kind: "heading" }>).count}
                      </h3>
                    }
                  >
                    {(entry) => {
                      const m = () => entry().person;
                      return (
                        <button
                          class="member-item"
                          data-key={m().user_id}
                          tabindex={stop() === m().user_id ? 0 : -1}
                          onFocus={() => setChosen(m().user_id)}
                          onClick={(e) => props.onOpenProfile(m().user_id, e.currentTarget)}
                          onContextMenu={(e) =>
                            openUserMenu(e, {
                              userId: m().user_id,
                              roomId: props.roomId,
                              name: m().display_name ?? undefined,
                              anchor: e.currentTarget,
                            })
                          }
                        >
                          <span class="presence-wrap">
                            <UserAvatar userId={m().user_id} name={m().display_name} src={m().avatar} size={32} />
                            <PresenceDot userId={m().user_id} />
                          </span>
                          <span class="member-text">
                            <strong>{userName(m().user_id, m().display_name)}</strong>
                            <span class="muted small">{m().user_id}</span>
                          </span>
                          <Show when={BADGES[groupOf(m())]}>
                            {(badge) => <span class="member-badge">{badge()}</span>}
                          </Show>
                        </button>
                      );
                    }}
                  </Show>
                )}
              </For>
            </div>
            <div style={{ height: `${Math.max(0, rows().length - last()) * rowHeight()}px` }} aria-hidden="true" />
          </Async>
        </div>
      </Show>
    </aside>
  );
}
