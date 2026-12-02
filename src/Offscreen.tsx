import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";

/** Content this far (px) from the visible area stays loaded. */
const KEEP_MARGIN_PX = 2000;
/** Content must stay out of range this long (ms) before it is unloaded. */
const UNLOAD_DELAY_MS = 3000;
/** A remounted row keeps its last known height this long (ms), while its media loads again. */
const SETTLE_MS = 6000;

/** Last measured size of each row, so a remounted row never starts smaller. */
const knownSizes = new Map<string, { width: number; height: number }>();

type Listener = (near: boolean) => void;

/** One observer per scroll container, shared by every gated element in it. */
const observers = new WeakMap<Element | Document, { io: IntersectionObserver; listeners: Map<Element, Listener> }>();

function observe(el: Element, listener: Listener): () => void {
  const root = el.closest(".timeline-scroll") ?? document;
  let entry = observers.get(root);
  if (!entry) {
    const listeners = new Map<Element, Listener>();
    const io = new IntersectionObserver(
      (records) => {
        for (const r of records) listeners.get(r.target)?.(r.isIntersecting);
      },
      {
        root: root instanceof Document ? null : root,
        rootMargin: `${KEEP_MARGIN_PX}px 0px`,
      },
    );
    entry = { io, listeners };
    observers.set(root, entry);
  }
  entry.listeners.set(el, listener);
  entry.io.observe(el);
  const { io, listeners } = entry;
  return () => {
    listeners.delete(el);
    io.unobserve(el);
  };
}

/**
 * Keeps its children (a message row) in the DOM only while near the visible
 * area. Far away they are unmounted, freeing the DOM nodes, listeners and
 * decoded images, and the box keeps its measured size so the scroll position
 * holds. Scrolling back into range mounts them again.
 */
export function Offscreen(props: { children: JSX.Element; class?: string; id?: string }) {
  const known = props.id ? knownSizes.get(props.id) : undefined;
  const [near, setNear] = createSignal(true);
  const [size, setSize] = createSignal<{ width: number; height: number } | null>(known ?? null);
  // Rows that were unloaded before start with their old height as a floor:
  // content shrinking while media reloads would otherwise shrink the scroll
  // range and make the view jump when scrolling up near the top.
  const [floor, setFloor] = createSignal<number | null>(known ? known.height : null);
  let box!: HTMLDivElement;
  let timer: number | undefined;
  let settleTimer: number | undefined;

  onMount(() => {
    if (floor() !== null) settleTimer = window.setTimeout(() => setFloor(null), SETTLE_MS);
    const stop = observe(box, (isNear) => {
      clearTimeout(timer);
      timer = undefined;
      if (isNear) {
        if (!near() && size()) {
          setFloor(size()!.height);
          clearTimeout(settleTimer);
          settleTimer = window.setTimeout(() => setFloor(null), SETTLE_MS);
        }
        setNear(true);
        return;
      }
      timer = window.setTimeout(() => {
        timer = undefined;
        const rect = box.getBoundingClientRect();
        if (rect.height > 0) {
          const measured = { width: rect.width, height: rect.height };
          setSize(measured);
          if (props.id) knownSizes.set(props.id, measured);
        }
        clearTimeout(settleTimer);
        setFloor(null);
        setNear(false);
      }, UNLOAD_DELAY_MS);
    });
    onCleanup(() => {
      clearTimeout(timer);
      clearTimeout(settleTimer);
      stop();
    });
  });

  return (
    <div
      ref={box}
      class={`offscreen ${props.class ?? ""}`}
      style={
        near() || !size()
          ? floor() !== null
            ? { "min-height": `${floor()}px` }
            : undefined
          : { width: `${size()!.width}px`, height: `${size()!.height}px` }
      }
    >
      <Show when={near()}>{props.children}</Show>
    </div>
  );
}
