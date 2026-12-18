import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { chipFor, listFilterText, setListFilterText, type RoomFilter } from "./lib/listFilter";
import { prefs, setPref, type ListChip } from "./lib/prefs";
import { listSections, type View } from "./RoomList";
import { CloseIcon, SearchIcon } from "./icons";
import "./styles/finding.css";

const CHIPS: { chip: ListChip; label: string; empty: string }[] = [
  { chip: "all", label: "All", empty: "" },
  { chip: "unread", label: "Unread", empty: "No unread conversations" },
  { chip: "favourites", label: "Favourites", empty: "No favourite conversations" },
  { chip: "people", label: "People", empty: "No direct messages" },
];

/** The row above the room list that narrows it: a chip, and some text to look for. */
export default function ListFilter(props: {
  rooms: readonly RoomSummary[];
  view: View;
  muted: Set<string>;
  /** What the chip and the text let through: the list below shows the same. */
  filter?: RoomFilter;
}) {
  const [searching, setSearching] = createSignal(untrack(listFilterText) !== "");
  let input: HTMLInputElement | undefined;

  /** The Rooms view lists no people. */
  const chips = () => CHIPS.filter((c) => c.chip !== "people" || props.view !== "rooms");
  const chip = (): ListChip => chipFor(prefs().listFilter, props.view);

  const nothing = createMemo(
    () => !!props.filter && listSections([...props.rooms], props.view, props.muted, props.filter).length === 0,
  );
  const emptyText = () =>
    listFilterText().trim() ? "Nothing matches" : (CHIPS.find((c) => c.chip === chip())?.empty ?? "Nothing to show");

  function showAll() {
    setPref("listFilter", "all");
    setListFilterText("");
    setSearching(false);
  }

  function closeSearch() {
    setListFilterText("");
    setSearching(false);
  }

  return (
    <div class="list-filter">
      <div class="list-filter-row">
        <div
          class="list-chips"
          role="group"
          aria-label="Filter the list"
          onWheel={(e) => {
            const el = e.currentTarget;
            // A mouse wheel scrolls up and down: move the chips sideways instead.
            if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY;
          }}
        >
          <For each={chips()}>
            {(c) => (
              <button
                type="button"
                class={["list-chip", { active: chip() === c.chip }]}
                aria-pressed={chip() === c.chip ? "true" : "false"}
                onClick={() => setPref("listFilter", c.chip)}
              >
                {c.label}
              </button>
            )}
          </For>
        </div>
        <button
          type="button"
          class={["icon-button list-search-button", { active: searching() }]}
          title="Filter by name"
          aria-label="Filter by name"
          aria-expanded={searching() ? "true" : "false"}
          onClick={() => {
            if (searching()) closeSearch();
            else {
              setSearching(true);
              queueMicrotask(() => input?.focus());
            }
          }}
        >
          <SearchIcon size={14} />
        </button>
      </div>
      <Show when={searching()}>
        <div class="list-search">
          <input
            ref={input}
            type="search"
            aria-label="Filter the list by name"
            placeholder="Filter by name"
            value={listFilterText()}
            autocomplete="off"
            spellcheck="false"
            autofocus
            onInput={(e) => setListFilterText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              // Leaves the window behind it as it is.
              e.preventDefault();
              closeSearch();
            }}
          />
          <Show when={listFilterText()}>
            <button type="button" class="icon-button" title="Clear" aria-label="Clear the filter" onClick={() => setListFilterText("")}>
              <CloseIcon size={14} />
            </button>
          </Show>
        </div>
      </Show>
      <Show when={nothing()}>
        <p class="list-empty small muted" role="status">
          {emptyText()}
          <button type="button" class="link-button" onClick={showAll}>
            Show all
          </button>
        </p>
      </Show>
    </div>
  );
}
