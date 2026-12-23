// The GIF tab of the composer panel: cards to browse by (trending, the
// provider's categories), and search. What a card or a search holds is one
// grid that loads more as it is scrolled.
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Async } from "./ui";
import { ArrowLeftIcon } from "./icons";
import {
  getSettings,
  gifCategories,
  searchGifs,
  sendGif,
  type Gif,
  type GifCategory,
  type GifProvider,
} from "./lib/api";

const PROVIDER_NAMES: Record<GifProvider, string> = { giphy: "GIPHY", klipy: "KLIPY" };
/** Wait before searching while typing: free API keys have tight rate limits. */
const SEARCH_DELAY_MS = 500;
/** How far below what is on screen the next page starts loading. */
const LOAD_AHEAD = "400px";

/** What is on show while nothing is searched for. */
type View = { kind: "home" } | { kind: "trending" } | { kind: "category"; category: GifCategory };

/** One request per provider while the app runs: they hardly change, and count against the key. */
const categoryCache = new Map<GifProvider, Promise<GifCategory[]>>();
function categoriesOf(provider: GifProvider) {
  let p = categoryCache.get(provider);
  if (!p) {
    p = gifCategories(provider);
    categoryCache.set(provider, p);
    // Don't keep a failure: coming back tries again.
    p.catch(() => categoryCache.delete(provider));
  }
  return p;
}

/**
 * Two columns, each item under the shorter one. Items keep their place when more
 * are added at the end, which CSS columns don't promise.
 */
function Columns<T extends object>(props: {
  items: T[];
  /** Height for a width of 1. */
  shape: (item: T) => number;
  children: (item: T) => JSX.Element;
}) {
  const split = createMemo(() => {
    const columns: [T[], T[]] = [[], []];
    const heights = [0, 0];
    for (const item of props.items) {
      const i = heights[1] < heights[0] ? 1 : 0;
      columns[i].push(item);
      heights[i] += props.shape(item);
    }
    return columns;
  });
  return (
    <div class="gif-grid">
      <div class="gif-column">
        <For each={split()[0]}>{(item) => props.children(item)}</For>
      </div>
      <div class="gif-column">
        <For each={split()[1]}>{(item) => props.children(item)}</For>
      </div>
    </div>
  );
}

const shapeOf = (size: { width: number | null; height: number | null }) =>
  size.width && size.height ? size.height / size.width : 1;

/** Calls `onNear` once, when it is about to be scrolled into view. */
function NearEnd(props: { onNear: () => void }) {
  let el!: HTMLDivElement;
  onSettled(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        props.onNear();
      },
      { root: el.closest(".gif-scroll"), rootMargin: `0px 0px ${LOAD_AHEAD} 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
  });
  return <div class="gif-more" ref={el} />;
}

/** One GIF of the grid: click it to send it. */
function GifCell(props: { gif: Gif; sending: string | null; onSend: () => void }) {
  return (
    <button
      type="button"
      class={["gif-cell", { sending: props.sending === props.gif.id }]}
      title={props.gif.title}
      disabled={!!props.sending}
      onClick={props.onSend}
      style={{
        "aspect-ratio":
          props.gif.preview.width && props.gif.preview.height
            ? `${props.gif.preview.width} / ${props.gif.preview.height}`
            : "1",
      }}
    >
      <img src={props.gif.preview.url} alt={props.gif.title} loading="lazy" referrerpolicy="no-referrer" />
    </button>
  );
}

/** A card of the first page: its name over a picture. */
function Card(props: { name: string; onOpen: () => void; children?: JSX.Element }) {
  return (
    <button type="button" class="gif-card" onClick={props.onOpen}>
      {props.children}
      <span>{props.name}</span>
    </button>
  );
}

function Home(props: { provider: GifProvider; onOpen: (view: View) => void }) {
  const categories = createMemo(() => categoriesOf(props.provider));
  return (
    <div class="gif-scroll">
      <div class="gif-cards">
        <Card name="Trending" onOpen={() => props.onOpen({ kind: "trending" })} />
        <Async
          loading={<p class="muted center small gif-cards-note">Loading categories…</p>}
          failed="Couldn't load the categories"
        >
          <For each={categories()}>
            {(category) => (
              <Card name={category.name} onOpen={() => props.onOpen({ kind: "category", category })}>
                <Show when={category.preview_url}>
                  {(url) => <img src={url()} alt="" loading="lazy" referrerpolicy="no-referrer" />}
                </Show>
              </Card>
            )}
          </For>
        </Async>
      </div>
    </div>
  );
}

export function GifPicker(props: {
  roomId: string;
  threadId?: string;
  replyTo: string | null;
  onSent: () => void;
  onOpenSettings: () => void;
}) {
  const settings = createMemo(getSettings);
  const [opened, setOpened] = createSignal<View>({ kind: "home" });
  const [query, setQuery] = createSignal("");
  const [gifs, setGifs] = createSignal<Gif[]>([]);
  const [next, setNext] = createSignal<number | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");
  const [sending, setSending] = createSignal<string | null>(null);
  const [sendError, setSendError] = createSignal("");
  let requestId = 0;
  let scroller: HTMLDivElement | undefined;

  /** The one chosen in the settings, or the other when only that one has a key. */
  const provider = createMemo((): GifProvider | null => {
    const s = settings();
    const keys = { giphy: s.has_giphy_key, klipy: s.has_klipy_key };
    if (keys[s.gif_provider]) return s.gif_provider;
    return keys.giphy ? "giphy" : keys.klipy ? "klipy" : null;
  });
  const view = opened;
  const typed = () => query().trim();
  const onHome = () => view().kind === "home" && !typed();

  /** What the grid of the provider's GIFs holds. */
  const title = () => {
    const v = view();
    if (typed()) return `Results for “${typed()}”`;
    return v.kind === "category" ? v.category.name : "Trending";
  };

  function open(v: View) {
    setQuery("");
    setSendError("");
    setOpened(v);
  }

  /** Get the GIFs for `q` (none: the trending ones); with a cursor, the page after it is added to the list. */
  async function load(p: GifProvider, q: string, cursor: number | null) {
    const id = ++requestId;
    setLoading(true);
    setLoadError("");
    try {
      const page = await searchGifs(p, q, cursor);
      if (id !== requestId) return;
      // The provider's list can move between two pages: one GIF may come twice.
      const before = cursor === null ? [] : gifs();
      const seen = new Set(before.map((g) => g.id));
      const added = page.gifs.filter((g) => !seen.has(g.id) && seen.add(g.id));
      setGifs([...before, ...added]);
      // A page with nothing new is the end, whatever the provider says.
      setNext(added.length > 0 ? page.next : null);
      if (cursor === null) scroller?.scrollTo({ top: 0 });
    } catch (e) {
      if (id === requestId) setLoadError(String(e));
    } finally {
      if (id === requestId) setLoading(false);
    }
  }

  /** The provider's GIFs to show: whose, what to ask for, and whether it is being typed. */
  const wantedProvider = () => (onHome() ? null : provider());
  const wantedQuery = () => {
    const v = view();
    return typed() || (v.kind === "category" ? v.category.query : "");
  };
  const loadMore = () => {
    const p = wantedProvider();
    if (p) void load(p, wantedQuery(), next());
  };

  // A card loads right away; a query waits for typing to pause.
  const wanted = createMemo(() => JSON.stringify([wantedProvider(), wantedQuery(), typed() !== ""]));
  createEffect(wanted, (now) => {
    const [p, q, waits] = JSON.parse(now) as [GifProvider | null, string, boolean];
    // Whatever is on its way is for something else.
    requestId++;
    setNext(null);
    setLoadError("");
    setLoading(p !== null);
    if (!waits) setGifs([]);
    if (!p) return;
    if (!waits) {
      void load(p, q, null);
      return;
    }
    const timer = setTimeout(() => load(p, q, null), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  });

  async function send(gif: Gif) {
    const p = provider();
    if (!p || sending()) return;
    setSending(gif.id);
    setSendError("");
    try {
      await sendGif(props.roomId, p, gif, props.replyTo, props.threadId ?? null);
      props.onSent();
    } catch (e) {
      setSendError(String(e));
    } finally {
      setSending(null);
    }
  }

  return (
    <div class="gif-picker">
      <Async loading={<p class="muted center small">Loading…</p>} failed="Couldn't load the GIF settings">
        <Show
          when={provider()}
          fallback={
            <div class="picker-empty">
              <p>GIF search needs a free API key from GIPHY or KLIPY.</p>
              <button type="button" onClick={props.onOpenSettings}>
                Open GIF settings
              </button>
            </div>
          }
        >
          <div class="picker-search">
            <Show when={!onHome()}>
              <button
                type="button"
                class="gif-back"
                title="All categories"
                aria-label="All categories"
                // The card that had the focus is gone: keep the keyboard in the panel.
                ref={(el) => view().kind !== "home" && queueMicrotask(() => el.focus())}
                onClick={() => open({ kind: "home" })}
              >
                <ArrowLeftIcon size={18} />
              </button>
            </Show>
            <input
              type="search"
              placeholder={`Search ${PROVIDER_NAMES[provider()!]}`}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <Show when={sendError()}>
            <p class="error small pad-x">{sendError()}</p>
          </Show>
          <Show when={onHome() && provider()}>{(p) => <Home provider={p()} onOpen={open} />}</Show>
          <Show when={wantedProvider()}>
            <div class="gif-scroll" ref={scroller}>
              <h4 class="gif-title">{title()}</h4>
              <Columns items={gifs()} shape={(gif) => shapeOf(gif.preview)}>
                {(gif) => <GifCell gif={gif} sending={sending()} onSend={() => send(gif)} />}
              </Columns>
              <Show when={loading()}>
                <p class="muted center small">Loading…</p>
              </Show>
              <Show when={loadError()}>
                <div class="center pad-y">
                  <p class="error small">{loadError()}</p>
                  <button type="button" onClick={loadMore}>
                    Try again
                  </button>
                </div>
              </Show>
              <Show when={!loading() && !loadError() && gifs().length === 0}>
                <p class="muted center small">No GIFs found.</p>
              </Show>
              <Show when={!loading() && !loadError() && next() !== null}>
                <NearEnd onNear={loadMore} />
              </Show>
            </div>
          </Show>
          <div class="picker-footer small muted">
            <span>{sending() ? "Sending…" : onHome() ? "Categories" : "Click a GIF to send it"}</span>
            <strong class="attribution">Powered by {PROVIDER_NAMES[provider()!]}</strong>
          </div>
        </Show>
      </Async>
    </div>
  );
}
