// The GIF tab of the composer panel: cards to browse by (favourites, trending,
// the provider's categories), and search. What a card or a search holds is one
// grid that loads more as it is scrolled.
import { createEffect, createMemo, createSignal, For, Loading, onSettled, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Async } from "./ui";
import { FavouriteStar } from "./FavouriteStar";
import { ArrowLeftIcon } from "./icons";
import { fetchPreview, gifOf } from "./LinkPreview";
import { favouriteGifs, favouriteId, favouriteTitle, type FavouriteGif } from "./lib/favouriteGifs";
import { prefs } from "./lib/prefs";
import {
  getSettings,
  gifCategories,
  mediaUrl,
  searchGifs,
  sendGif,
  sendMessage,
  sendSavedGif,
  type Gif,
  type GifCategory,
  type GifProvider,
  type Media,
} from "./lib/api";

const PROVIDER_NAMES: Record<GifProvider, string> = { giphy: "GIPHY", klipy: "KLIPY" };
/** Wait before searching while typing: free API keys have tight rate limits. */
const SEARCH_DELAY_MS = 500;
/** How far below what is on screen the next page starts loading. */
const LOAD_AHEAD = "400px";

/** What is on show while nothing is searched for. */
type View = { kind: "home" } | { kind: "favourites" } | { kind: "trending" } | { kind: "category"; category: GifCategory };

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

const favouriteShape = (f: FavouriteGif) =>
  f.kind === "provider" ? shapeOf(f.gif.preview) : f.kind === "media" ? shapeOf(f.media) : 1;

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

/** One GIF of a grid: click it to send it, or its star to keep it. */
function GifCell(props: {
  gif: FavouriteGif;
  width: number | null;
  height: number | null;
  sending: string | null;
  onSend: () => void;
  children: JSX.Element;
}) {
  return (
    <div class="gif-item">
      <button
        type="button"
        class={["gif-cell", { sending: props.sending === favouriteId(props.gif) }]}
        title={favouriteTitle(props.gif)}
        disabled={!!props.sending}
        onClick={props.onSend}
        style={{ "aspect-ratio": props.width && props.height ? `${props.width} / ${props.height}` : "1" }}
      >
        {props.children}
      </button>
      <FavouriteStar gif={props.gif} />
    </div>
  );
}

const ProviderImage = (props: { gif: Gif }) => (
  <img src={props.gif.preview.url} alt={props.gif.title} loading="lazy" referrerpolicy="no-referrer" />
);

/** A favourite that came from a chat. It plays as the "Animated images" setting says, or while hovered. */
function SavedImage(props: { media: Media }) {
  const [over, setOver] = createSignal(false);
  const src = () =>
    over() || prefs().animatedImages === "always"
      ? mediaUrl(props.media.src, { mime: props.media.mime })
      : mediaUrl(props.media.src, { thumb: 200, still: true, mime: props.media.mime });
  return (
    <img
      src={src()}
      alt={props.media.filename}
      loading="lazy"
      onMouseEnter={() => setOver(true)}
      onMouseLeave={() => setOver(false)}
    />
  );
}

const providedGif = (f: FavouriteGif) => (f.kind === "provider" ? f.gif : null);

/** The file of a favourite from a chat. The homeserver fetches a linked one, as it did for its message. */
async function savedMedia(f: FavouriteGif): Promise<Media | null> {
  if (f.kind === "media") return f.media;
  if (f.kind === "provider") return null;
  const preview = await fetchPreview(f.url);
  return preview && gifOf(f.url, preview);
}

function FavouriteCell(props: { gif: FavouriteGif; sending: string | null; onSend: () => void }) {
  const media = createMemo(() => savedMedia(props.gif));
  const named = () => (
    <GifCell gif={props.gif} width={null} height={null} sending={props.sending} onSend={props.onSend}>
      <span class="gif-name small">{favouriteTitle(props.gif)}</span>
    </GifCell>
  );
  return (
    <Show
      when={providedGif(props.gif)}
      fallback={
        <Loading fallback={named()}>
          <Show when={media()} fallback={named()}>
            {(m) => (
              <GifCell gif={props.gif} width={m().width} height={m().height} sending={props.sending} onSend={props.onSend}>
                <SavedImage media={m()} />
              </GifCell>
            )}
          </Show>
        </Loading>
      }
    >
      {(gif) => (
        <GifCell
          gif={props.gif}
          width={gif().preview.width}
          height={gif().preview.height}
          sending={props.sending}
          onSend={props.onSend}
        >
          <ProviderImage gif={gif()} />
        </GifCell>
      )}
    </Show>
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

/** The picture of the favourites card: the GIF starred last. */
function FavouriteCover(props: { gif: FavouriteGif }) {
  const media = createMemo(() => savedMedia(props.gif));
  return (
    <Show
      when={providedGif(props.gif)}
      fallback={
        <Loading>
          <Show when={media()}>{(m) => <SavedImage media={m()} />}</Show>
        </Loading>
      }
    >
      {(gif) => <ProviderImage gif={gif()} />}
    </Show>
  );
}

function Home(props: { provider: GifProvider; onOpen: (view: View) => void }) {
  const categories = createMemo(() => categoriesOf(props.provider));
  return (
    <div class="gif-scroll">
      <div class="gif-cards">
        <Show when={favouriteGifs()[0]}>
          {(latest) => (
            <Card name="Favourites" onOpen={() => props.onOpen({ kind: "favourites" })}>
              <FavouriteCover gif={latest()} />
            </Card>
          )}
        </Show>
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
  /** Favourites need no API key: without one they are all there is. */
  const view = (): View => (provider() ? opened() : { kind: "favourites" });
  const typed = () => query().trim();
  const onFavourites = () => view().kind === "favourites";
  const onHome = () => view().kind === "home" && !typed();

  const favourites = createMemo(() => {
    const words = typed().toLowerCase().split(/\s+/).filter(Boolean);
    return favouriteGifs().filter((f) => {
      const title = favouriteTitle(f).toLowerCase();
      return words.every((w) => title.includes(w));
    });
  });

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
  const wantedProvider = () => (onFavourites() || onHome() ? null : provider());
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

  async function send(f: FavouriteGif) {
    if (sending()) return;
    setSending(favouriteId(f));
    setSendError("");
    const thread = props.threadId ?? null;
    try {
      if (f.kind === "provider") await sendGif(props.roomId, f.provider, f.gif, props.replyTo, thread);
      else if (f.kind === "link") await sendMessage(props.roomId, f.url, props.replyTo, [], false, thread);
      else await sendSavedGif(props.roomId, f.media.src, f.media.filename, props.replyTo, thread);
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
          when={provider() || favouriteGifs().length > 0}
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
            <Show when={provider() && !onHome()}>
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
              placeholder={onFavourites() ? "Search favourites" : `Search ${PROVIDER_NAMES[provider()!]}`}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <Show when={sendError()}>
            <p class="error small pad-x">{sendError()}</p>
          </Show>
          <Show when={onHome() && provider()}>{(p) => <Home provider={p()} onOpen={open} />}</Show>
          <Show when={onFavourites()}>
            <div class="gif-scroll">
              <h4 class="gif-title">Favourites</h4>
              <Columns items={favourites()} shape={favouriteShape}>
                {(f) => <FavouriteCell gif={f} sending={sending()} onSend={() => send(f)} />}
              </Columns>
              <Show when={favourites().length === 0}>
                <p class="muted center small">
                  {typed() ? "No favourite matches." : "Star a GIF here or in a chat to keep it."}
                </p>
              </Show>
            </div>
          </Show>
          <Show when={wantedProvider()}>
            <div class="gif-scroll" ref={scroller}>
              <h4 class="gif-title">{title()}</h4>
              <Columns items={gifs()} shape={(gif) => shapeOf(gif.preview)}>
                {(gif) => {
                  const f: FavouriteGif = { kind: "provider", provider: untrack(provider)!, gif };
                  return (
                    <GifCell
                      gif={f}
                      width={gif.preview.width}
                      height={gif.preview.height}
                      sending={sending()}
                      onSend={() => send(f)}
                    >
                      <ProviderImage gif={gif} />
                    </GifCell>
                  );
                }}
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
            <Show when={!onFavourites() && provider()}>
              {(p) => <strong class="attribution">Powered by {PROVIDER_NAMES[p()]}</strong>}
            </Show>
          </div>
        </Show>
      </Async>
    </div>
  );
}
