// Drag an item within a list to reorder it: spaces on the rail, rooms in the
// room list.
//
// Pointer events, not the webview's own drag-and-drop (taken by file drops).
// A mouse drags as soon as it moves. A finger first holds still for a moment
// (a quick move is a scroll), then the item lifts and follows it; a hold with
// no move opens the item's menu instead, as a long press does elsewhere.
//
// While dragging, the item follows the pointer and its neighbours slide aside
// to show where it will land. The list scrolls when the pointer nears its edge.

export type ReorderOptions = {
  /** The item being dragged. */
  el: HTMLElement;
  /** Every item of the list, in order, the dragged one included. */
  items: () => HTMLElement[];
  /** The direction the list runs in. */
  axis: "x" | "y";
  /** The element that scrolls the list, if any. */
  scroller?: HTMLElement | null;
  /** Dragging started (true) or ended (false). */
  onActive?: (active: boolean) => void;
  /** Dropped: the index the item now takes among `items` (before removing it). */
  onDrop: (index: number) => void;
  /** A finger held the item and let go without moving: open its menu. */
  onHold?: (x: number, y: number) => void;
};

/** How long a finger holds still before the item lifts (ms). */
export const HOLD_MS = 320;
/** How far a finger may wander while holding (px). */
const HOLD_SLOP = 10;
/** How far the mouse (or a lifted item) moves before it counts as a drag (px). */
const DRAG_SLOP = 6;
/** Within this distance of the list's edge, the list scrolls (px). */
const EDGE = 48;

let justDropped = false;

/** True right after a drag ended: the click that follows must not open the item. */
export const reorderJustEnded = () => justDropped;

/** Start watching a press on `o.el`; call from its `pointerdown`. */
export function startReorder(e: PointerEvent, o: ReorderOptions) {
  if (e.button !== 0) return;
  const touch = e.pointerType !== "mouse";
  const pointerId = e.pointerId;
  const along = (ev: { clientX: number; clientY: number }) => (o.axis === "x" ? ev.clientX : ev.clientY);
  const x0 = e.clientX;
  const y0 = e.clientY;
  let pos = along(e);
  let lifted = !touch; // a mouse needs no hold
  let dragging = false;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;

  // Positions of the items when the drag started, along the axis, in the
  // scroller's content (so scrolling during the drag keeps them right).
  let starts: number[] = [];
  let sizes: number[] = [];
  let from = -1;
  let step = 0;
  let scroll0 = 0;
  let over = -1;
  let frame = 0;
  /** The items as they were when the drag began. */
  let measured: HTMLElement[] = [];

  const scrollPos = () => (o.scroller ? (o.axis === "x" ? o.scroller.scrollLeft : o.scroller.scrollTop) : 0);

  function measure() {
    const list = o.items();
    measured = list;
    from = list.indexOf(o.el);
    scroll0 = scrollPos();
    const rects = list.map((el) => el.getBoundingClientRect());
    starts = rects.map((r) => (o.axis === "x" ? r.left : r.top));
    sizes = rects.map((r) => (o.axis === "x" ? r.width : r.height));
    // The room the item takes, gap included: the distance to its neighbour.
    const next = from + 1 < list.length ? from + 1 : from - 1;
    step = next >= 0 && next !== from ? Math.abs(starts[next] - starts[from]) : sizes[from];
  }

  /** The index the item would take: before the first other item whose middle is past the pointer. */
  function slotAt(p: number) {
    const shift = scrollPos() - scroll0;
    for (let i = 0; i < starts.length; i++) {
      if (i === from) continue;
      if (p < starts[i] - shift + sizes[i] / 2) return i;
    }
    return starts.length;
  }

  function layout() {
    // The items as measured: a list that changed meanwhile must not shift `from` onto another one.
    const list = measured;
    const shift = scrollPos() - scroll0;
    const d = pos - (along({ clientX: x0, clientY: y0 })) + shift;
    const axis = o.axis === "x" ? "X" : "Y";
    list.forEach((el, i) => {
      if (i === from) {
        el.style.transform = `translate${axis}(${d}px) scale(1.06)`;
        return;
      }
      // Items between the old place and the new one slide over by one.
      const by = over > from && i > from && i < over ? -step : over <= from && i >= over && i < from ? step : 0;
      el.style.transform = by ? `translate${axis}(${by}px)` : "";
    });
  }

  /** Scroll the list while the pointer is near its edge. */
  function autoScroll() {
    frame = 0;
    if (!dragging || !o.scroller) return;
    const r = o.scroller.getBoundingClientRect();
    const lo = o.axis === "x" ? r.left : r.top;
    const hi = o.axis === "x" ? r.right : r.bottom;
    const speed = pos < lo + EDGE ? -(lo + EDGE - pos) / 4 : pos > hi - EDGE ? (pos - (hi - EDGE)) / 4 : 0;
    if (!speed) return;
    const before = scrollPos();
    if (o.axis === "x") o.scroller.scrollLeft += speed;
    else o.scroller.scrollTop += speed;
    if (scrollPos() !== before) {
      over = slotAt(pos);
      layout();
    }
    frame = requestAnimationFrame(autoScroll);
  }

  function beginDrag() {
    dragging = true;
    measure();
    over = slotAt(pos);
    o.el.classList.add("reordering");
    o.el.parentElement?.classList.add("reorder-active");
    o.onActive?.(true);
    layout();
  }

  function lift() {
    lifted = true;
    navigator.vibrate?.(12);
    o.el.classList.add("lifted");
  }

  /** Stops the page from scrolling under a lifted finger. */
  const noScroll = (ev: TouchEvent) => {
    if (lifted && ev.cancelable) ev.preventDefault();
  };
  /** The webview's own long-press menu: ours opens on release instead. */
  const noNativeMenu = (ev: Event) => {
    if (ev.isTrusted && lifted) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    pos = along(ev);
    if (!lifted) {
      // Moved before the hold: a scroll, not a drag.
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > HOLD_SLOP) finish(false);
      return;
    }
    if (!dragging) {
      if (Math.abs(pos - along({ clientX: x0, clientY: y0 })) <= DRAG_SLOP) return;
      beginDrag();
    }
    over = slotAt(pos);
    layout();
    if (!frame) frame = requestAnimationFrame(autoScroll);
  };

  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    pos = along(ev);
    if (dragging && ev.type === "pointerup") {
      // Where the finger let go, not where it last moved.
      over = slotAt(pos);
      return finish(true);
    }
    if (touch && lifted && !dragging && ev.type === "pointerup") {
      finish(false);
      return o.onHold?.(ev.clientX, ev.clientY);
    }
    finish(false);
  };

  function finish(drop: boolean) {
    clearTimeout(holdTimer);
    cancelAnimationFrame(frame);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    window.removeEventListener("touchmove", noScroll);
    // The native menu can come right after the finger lifts.
    setTimeout(() => window.removeEventListener("contextmenu", noNativeMenu, true), 50);
    o.el.classList.remove("lifted", "reordering");
    o.el.parentElement?.classList.remove("reorder-active");
    const wasDragging = dragging;
    dragging = false;
    if (wasDragging) {
      for (const el of new Set([...measured, ...o.items()])) el.style.transform = "";
      o.onActive?.(false);
      // The click that ends a drag must not open the item.
      justDropped = true;
      setTimeout(() => (justDropped = false), 0);
    }
    if (!drop || over < 0 || over === from || over === from + 1) return;
    // The list may have changed during the drag: drop before the same item.
    const live = o.items();
    const target = measured[over];
    const index = target ? live.indexOf(target) : live.length;
    // Next to where it already is in the live list: nothing to save.
    const at = live.indexOf(o.el);
    if (index >= 0 && index !== at && index !== at + 1) o.onDrop(index);
  }

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  if (touch) {
    window.addEventListener("touchmove", noScroll, { passive: false });
    window.addEventListener("contextmenu", noNativeMenu, true);
    holdTimer = setTimeout(lift, HOLD_MS);
  }
}

/** Move `id` to `index` (an index taken before removing it) in a copy of `ids`. */
export function moveTo(ids: string[], id: string, index: number): string[] {
  const list = [...ids];
  const from = list.indexOf(id);
  if (from < 0) return list;
  list.splice(from, 1);
  list.splice(index > from ? index - 1 : index, 0, id);
  return list;
}
