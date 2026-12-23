// Emoji and sticker pickers, and the composer panel that holds them and the GIF one.
import { createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import { closeOnBackWhenNarrow } from "./lib/backClose";
import { isNarrow } from "./lib/platform";
import type { JSX } from "@solidjs/web";
import { Async, openLayers } from "./ui";
import { GifPicker } from "./GifPicker";
import {
  canThumbnail,
  mediaUrl,
  STICKER_CELL_SIZE,
  sendSticker,
  stickerPacks,
} from "./lib/api";
import {
  frequentEmoji,
  GROUPS,
  loadEmoji,
  rememberEmoji,
  searchEmoji,
  setSkinTone,
  skinTone,
  withTone,
  type Emoji,
} from "./lib/emoji";

/**
 * Close on Escape or on a click outside `el`. A control marked `data-keeps-open`
 * (the button that toggles the picker) is not "outside": it decides for itself.
 */
/** On a phone the dimmed area only closes the sheet: the tap must not press what is under it. */
function swallowClick() {
  const swallow = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  // A drag makes no click: don't keep this for the next tap.
  window.addEventListener("pointerdown", () => window.removeEventListener("click", swallow, true), { capture: true, once: true });
}

function useDismiss(el: () => HTMLElement | undefined, onClose: () => void) {
  onSettled(() => {
    // A window opened over the picker since takes Escape for itself.
    const under = openLayers();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || openLayers() > under) return;
      e.preventDefault(); // not for the window behind the picker
      onClose();
    };
    const onDown = (e: PointerEvent) => {
      const node = el();
      const target = e.target as Element;
      if (!node || node.contains(target) || target.closest?.("[data-keeps-open]")) return;
      if (isNarrow()) {
        // The press only closes the picker: it must not also start a swipe (or any
        // other gesture) on what is behind it, nor click it.
        e.stopPropagation();
        swallowClick();
      }
      onClose();
    };
    document.addEventListener("keydown", onKey);
    // Next tick, so the click that opened the picker doesn't close it.
    // Capture: before the conversation's own gesture handlers see the press.
    const timer = setTimeout(() => document.addEventListener("pointerdown", onDown, true));
    // The phone's back button closes the picker before it leaves the room.
    const release = closeOnBackWhenNarrow(() => onClose());
    return () => {
      clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
      release();
    };
  });
}

// ---------------------------------------------------------------------------
// Emoji
// ---------------------------------------------------------------------------

const TONES = ["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"];
/** Rows in the picker's "Frequently used" section. */
const FREQUENT_ROWS = 2;

export function EmojiPicker(props: { onPick: (emoji: string) => void; autofocus?: boolean }) {
  const all = createMemo(loadEmoji);
  const [query, setQuery] = createSignal("");
  const [tone, setTone] = createSignal(skinTone());
  /** Columns in the emoji grid, which depends on the picker's width. */
  const [columns, setColumns] = createSignal(8);
  /** Bumped on each pick, so the "Frequently used" rows re-rank. */
  const [usageVersion, setUsageVersion] = createSignal(0);
  const frequent = () => (usageVersion(), frequentEmoji(columns() * FREQUENT_ROWS));
  const [hovered, setHovered] = createSignal<Emoji | null>(null);
  let grid!: HTMLDivElement;
  const results = () => (query().trim() ? searchEmoji(all(), query()) : []);
  const byGroup = (group: number) => all().filter((e) => e.group === group);

  function pick(emoji: string) {
    rememberEmoji(emoji);
    setUsageVersion((v) => v + 1);
    props.onPick(emoji);
  }

  function jumpTo(group: number) {
    setQuery("");
    queueMicrotask(() =>
      grid.querySelector(`[data-group="${group}"]`)?.scrollIntoView({ block: "start" }),
    );
  }

  /** Track how many columns the (auto-fill) grid has, to fill exactly 2 rows. */
  function measureColumns(el: HTMLDivElement) {
    const measure = () => {
      const n = getComputedStyle(el).gridTemplateColumns.split(" ").filter(Boolean).length;
      if (n > 0 && n !== columns()) setColumns(n);
    };
    gridObserver?.disconnect();
    gridObserver = new ResizeObserver(measure);
    gridObserver.observe(el);
  }
  // Registered here, not in the ref callback, where cleanups are not allowed.
  let gridObserver: ResizeObserver | undefined;
  onCleanup(() => gridObserver?.disconnect());

  /** A component of its own: it settles, and can take the focus, once the emoji are loaded. */
  const Search = () => {
    let input!: HTMLInputElement;
    onSettled(() => {
      // On a phone the keyboard would cover half the emoji: search is a tap away.
      if (props.autofocus && !isNarrow()) input.focus();
    });
    return (
      <input
        ref={input}
        type="search"
        placeholder="Search emoji"
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && results()[0]) {
            e.preventDefault();
            pick(withTone(results()[0], tone()));
          }
        }}
      />
    );
  };

  const Cell = (p: { emoji: Emoji }) => {
    const value = () => withTone(p.emoji, tone());
    return (
      <button
        type="button"
        class="emoji-cell"
        title={p.emoji.label}
        onClick={() => pick(value())}
        onMouseEnter={() => setHovered(p.emoji)}
      >
        {value()}
      </button>
    );
  };

  return (
    <Async
      loading={
        <div class="emoji-picker">
          <p class="muted center small">Loading emoji…</p>
        </div>
      }
      failed="Couldn't load emoji"
    >
    <div class="emoji-picker">
      <div class="picker-search">
        <Search />
        <select
          class="tone-select"
          title="Skin tone"
          value={tone()}
          onChange={(e) => {
            const value = Number(e.currentTarget.value);
            setTone(value);
            setSkinTone(value);
          }}
        >
          <For each={TONES}>{(hand, i) => <option value={i()}>{hand}</option>}</For>
        </select>
      </div>
      <Show when={!query().trim()}>
        <nav class="emoji-groups">
          <button type="button" title="Frequently used" onClick={() => jumpTo(-1)}>
            🕘
          </button>
          <For each={GROUPS}>
            {(g) => (
              <button type="button" title={g.name} onClick={() => jumpTo(g.id)}>
                {g.icon}
              </button>
            )}
          </For>
        </nav>
      </Show>
      <div class="emoji-grid-scroll" ref={grid}>
          <Show
            when={!query().trim()}
            fallback={
              <Show when={results().length > 0} fallback={<p class="muted center small">No emoji found.</p>}>
                <div class="emoji-grid">
                  <For each={results().slice(0, 400)}>{(e) => <Cell emoji={e} />}</For>
                </div>
              </Show>
            }
          >
            <h4 data-group="-1">Frequently used</h4>
            <div class="emoji-grid" ref={measureColumns}>
              <For each={frequent()}>
                {(e) => (
                  <button type="button" class="emoji-cell" onClick={() => pick(e)}>
                    {e}
                  </button>
                )}
              </For>
            </div>
            <For each={GROUPS}>
              {(g) => (
                <>
                  <h4 data-group={g.id}>{g.name}</h4>
                  <div class="emoji-grid">
                    <For each={byGroup(g.id)}>{(e) => <Cell emoji={e} />}</For>
                  </div>
                </>
              )}
            </For>
          </Show>
      </div>
      <div class="picker-footer small muted">
        {hovered() ? `${withTone(hovered()!, tone())} ${hovered()!.label}` : "Pick an emoji"}
      </div>
    </div>
    </Async>
  );
}

/** Emoji picker floating next to an element (used for reactions). */
export function FloatingEmojiPicker(props: {
  anchor: DOMRect;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  let el: HTMLDivElement | undefined;
  useDismiss(() => el, () => props.onClose());
  const WIDTH = 340;
  const HEIGHT = 400;
  const style = () => {
    const left = Math.max(8, Math.min(props.anchor.right - WIDTH, window.innerWidth - WIDTH - 8));
    const below = props.anchor.bottom + 4;
    const top = below + HEIGHT < window.innerHeight ? below : Math.max(8, props.anchor.top - HEIGHT - 4);
    return { left: `${left}px`, top: `${top}px`, width: `${WIDTH}px`, height: `${HEIGHT}px` };
  };
  return (
    <div class="floating-picker" ref={el} style={style()}>
      <EmojiPicker autofocus onPick={props.onPick} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stickers
// ---------------------------------------------------------------------------

export function StickerPicker(props: {
  roomId: string;
  threadId?: string;
  onSent: () => void;
  onOpenStore: () => void;
}) {
  const packs = createMemo(() => stickerPacks(props.roomId));
  const [error, setError] = createSignal("");
  const [sending, setSending] = createSignal(false);
  let scroller!: HTMLDivElement;

  async function send(packId: string, shortcode: string) {
    if (sending()) return;
    setSending(true);
    setError("");
    try {
      await sendSticker(props.roomId, packId, shortcode, props.threadId ?? null);
      props.onSent();
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
    }
  }

  return (
    <div class="sticker-picker">
      <Async loading={<p class="muted center small">Loading sticker packs…</p>} failed="Couldn't load sticker packs">
        <Show
          when={packs().length > 0}
          fallback={
            <div class="picker-empty">
              <p>No sticker packs yet.</p>
              <button type="button" onClick={props.onOpenStore}>
                Browse packs
              </button>
            </div>
          }
        >
          <nav class="emoji-groups">
            <button type="button" title="Browse and add packs" onClick={() => props.onOpenStore()}>
              ＋
            </button>
            <For each={packs()}>
              {(pack, i) => (
                <button
                  type="button"
                  title={pack.name}
                  onClick={() =>
                    scroller
                      .querySelector(`[data-pack="${i()}"]`)
                      ?.scrollIntoView({ block: "start" })
                  }
                >
                  <Show when={pack.avatar} fallback={pack.name.slice(0, 2)}>
                    <img class="pack-icon" src={mediaUrl(pack.avatar!, { thumb: 32 })} alt="" />
                  </Show>
                </button>
              )}
            </For>
          </nav>
          <Show when={error()}>
            <p class="error small pad-x">{error()}</p>
          </Show>
          <div class="emoji-grid-scroll" ref={scroller}>
            <For each={packs()}>
              {(pack, i) => (
                <>
                  <h4 data-pack={i()}>{pack.name}</h4>
                  <div class="sticker-grid">
                    <For each={pack.stickers}>
                      {(s) => (
                        <button
                          type="button"
                          class="sticker-cell"
                          title={s.body}
                          disabled={sending()}
                          onClick={() => send(pack.id, s.shortcode)}
                        >
                          <img
                            src={mediaUrl(s.src, { thumb: canThumbnail(s.mime) && STICKER_CELL_SIZE, mime: s.mime })}
                            alt={s.body}
                            loading="lazy"
                          />
                        </button>
                      )}
                    </For>
                  </div>
                </>
              )}
            </For>
          </div>
        </Show>
      </Async>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The composer's panel
// ---------------------------------------------------------------------------

type Tab = "emoji" | "gif" | "sticker";
/** Remember the last tab while the app runs. */
const [lastTab, setLastTab] = createSignal<Tab>("emoji");

export function ExpressionPanel(props: {
  roomId: string;
  threadId?: string;
  replyTo: string | null;
  onEmoji: (emoji: string) => void;
  onSent: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenStore: () => void;
}) {
  let el: HTMLDivElement | undefined;
  useDismiss(() => el, () => props.onClose());

  const TabButton = (p: { tab: Tab; children: JSX.Element }) => (
    <button
      type="button"
      role="tab"
      aria-selected={lastTab() === p.tab ? "true" : "false"}
      class={{ active: lastTab() === p.tab }}
      onClick={() => setLastTab(p.tab)}
    >
      {p.children}
    </button>
  );

  return (
    <div class="expression-panel" ref={el}>
      <div class="panel-tabs" role="tablist">
        <TabButton tab="emoji">Emoji</TabButton>
        <TabButton tab="gif">GIFs</TabButton>
        <TabButton tab="sticker">Stickers</TabButton>
      </div>
      <Show when={lastTab() === "emoji"}>
        <EmojiPicker autofocus onPick={props.onEmoji} />
      </Show>
      <Show when={lastTab() === "gif"}>
        <GifPicker
          roomId={props.roomId}
          threadId={props.threadId}
          replyTo={props.replyTo}
          onSent={props.onSent}
          onOpenSettings={props.onOpenSettings}
        />
      </Show>
      <Show when={lastTab() === "sticker"}>
        <StickerPicker roomId={props.roomId} threadId={props.threadId} onSent={props.onSent} onOpenStore={props.onOpenStore} />
      </Show>
    </div>
  );
}
