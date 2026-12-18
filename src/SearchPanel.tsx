import { createEffect, createSignal, For, Show } from "solid-js";
import { onSettledAsync } from "./lib/lifecycle";
import { listen } from "@tauri-apps/api/event";
import {
  searchMessages,
  searchStatus,
  type SearchHit,
  type SearchIndexProgress,
} from "./lib/api";
import { roomName, userName } from "./lib/people";
import { formatStamp } from "./lib/format";
import { CloseIcon, SearchIcon } from "./icons";
import { openLayers } from "./ui";

/** The body with the matched words marked. */
function Highlighted(props: { text: string; ranges: [number, number][] }) {
  const parts = () => {
    const out: { text: string; hit: boolean }[] = [];
    let at = 0;
    for (const [from, to] of props.ranges) {
      if (from < at) continue;
      if (from > at) out.push({ text: props.text.slice(at, from), hit: false });
      out.push({ text: props.text.slice(from, to), hit: true });
      at = to;
    }
    if (at < props.text.length) out.push({ text: props.text.slice(at), hit: false });
    return out;
  };
  return (
    <For each={parts()}>{(p) => (p.hit ? <mark>{p.text}</mark> : <>{p.text}</>)}</For>
  );
}

/**
 * The side panel for searching messages: this room or all of them. Typos,
 * accents and half-typed words still find things.
 */
export default function SearchPanel(props: {
  roomId: string;
  roomName: string;
  /** What the panel starts with, when it is opened to look for something. */
  initial?: { query: string; everywhere: boolean };
  onOpen: (hit: SearchHit) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = createSignal(props.initial?.query ?? "");
  const [everywhere, setEverywhere] = createSignal(props.initial?.everywhere ?? false);
  const [hits, setHits] = createSignal<SearchHit[]>([]);
  const [error, setError] = createSignal("");
  const [enabled, setEnabled] = createSignal(true);
  const [indexed, setIndexed] = createSignal(0);
  const [reading, setReading] = createSignal<SearchIndexProgress | null>(null);
  let input!: HTMLInputElement;
  let latest = 0;

  async function refreshStatus() {
    try {
      const s = await searchStatus();
      setEnabled(s.enabled);
      setIndexed(s.indexed);
    } catch {
      /* the panel still works without the counter */
    }
  }

  onSettledAsync(async (cleanup) => {
    input.focus();
    // Ctrl+F opens this panel; pressed again, it goes back to the box. Not from a window over it.
    const onFind = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f" && openLayers() === 0) input.focus();
    };
    window.addEventListener("keydown", onFind);
    cleanup(() => window.removeEventListener("keydown", onFind));
    refreshStatus();
    const unlisten = await listen<SearchIndexProgress>("search-index", (e) => {
      setReading(e.payload.running ? e.payload : null);
      setIndexed(e.payload.indexed);
    });
    cleanup(unlisten);
  });

  // Search as the user types, after a short pause; the newest request wins.
  createEffect(
    () => ({ q: query().trim(), scope: everywhere() ? null : props.roomId }),
    ({ q, scope }) => {
      if (!q) {
        setHits([]);
        setError("");
        return;
      }
      const timer = setTimeout(async () => {
        const mine = ++latest;
        try {
          const found = await searchMessages(q, scope);
          if (mine === latest) {
            setHits(found);
            setError("");
          }
        } catch (e) {
          if (mine === latest) setError(String(e));
        }
      }, 150);
      return () => clearTimeout(timer);
    },
  );

  return (
    <aside class="thread-panel search-panel" aria-label="Search messages">
      <header class="thread-header">
        <span class="header-icon">
          <SearchIcon size={20} />
        </span>
        <strong class="thread-title">Search</strong>
        <button class="icon-button" title="Close" onClick={() => props.onClose()}>
          <CloseIcon />
        </button>
      </header>
      <div class="search-controls">
        <input
          ref={input}
          type="search"
          placeholder={everywhere() ? "Search all rooms" : `Search ${props.roomName}`}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Escape" && props.onClose()}
        />
        <label class="search-scope">
          <input
            type="checkbox"
            checked={everywhere()}
            onChange={(e) => setEverywhere(e.currentTarget.checked)}
          />
          <span>All rooms</span>
        </label>
      </div>
      <div class="thread-scroll">
        <Show when={!enabled()}>
          <p class="muted small pad">Search is turned off. Turn it on in Settings, under Messages &amp; search.</p>
        </Show>
        <Show when={error()}>
          <p class="error small pad">{error()}</p>
        </Show>
        <Show when={enabled() && query().trim() && hits().length === 0 && !error()}>
          <p class="muted small center pad">Nothing found.</p>
        </Show>
        <For each={hits()}>
          {(hit) => (
            <button class="search-hit" onClick={() => props.onOpen(hit)}>
              <span class="pinned-meta">
                <strong>{userName(hit.sender, hit.sender_name)}</strong>
                <Show when={everywhere()}>
                  <span class="muted small">in {roomName({ name: hit.room_name, dm_user: hit.dm_user })}</span>
                </Show>
                <time class="muted small">{formatStamp(hit.timestamp)}</time>
              </span>
              <span class="search-hit-body">
                <Highlighted text={hit.body} ranges={hit.highlights} />
              </span>
            </button>
          )}
        </For>
      </div>
      <footer class="search-footer muted small">
        <Show
          when={reading()}
          fallback={<>{indexed().toLocaleString()} messages searchable on this device</>}
        >
          {(p) => (
            <>
              Reading older messages… {p().rooms_done}/{p().rooms_total} rooms,{" "}
              {p().indexed.toLocaleString()} searchable
            </>
          )}
        </Show>
      </footer>
    </aside>
  );
}
