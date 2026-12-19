// Horizontal swipes on touch screens, following the finger.
//
// The element should have `touch-action: pan-y` so the browser keeps vertical
// scrolling and hands us the sideways moves.

export type SwipeOptions = {
  /** Which way counts: the distances below are positive in this direction. */
  direction: "left" | "right";
  /** Return false to ignore a touch that starts here. */
  canStart?: (e: PointerEvent) => boolean;
  /** The finger moved this far (px) in the swipe direction. */
  onMove: (distance: number) => void;
  /** The finger lifted (or the swipe was cancelled). `velocity` is px per ms. */
  onEnd: (distance: number, velocity: number, cancelled: boolean) => void;
};

/** Things that scroll or edit sideways themselves: a swipe starting on them is theirs. */
const OWN_GESTURES = "input, textarea, select, [contenteditable='true'], pre, .katex-display, table, [data-no-swipe]";

/** Start listening on `el`. Returns the function that stops. */
export function swipe(el: HTMLElement, o: SwipeOptions): () => void {
  const sign = o.direction === "right" ? 1 : -1;
  let id = -1;
  let x0 = 0;
  let y0 = 0;
  let t0 = 0;
  let locked = false;
  let last = 0;

  const reset = () => {
    id = -1;
    locked = false;
  };

  const down = (e: PointerEvent) => {
    if (e.pointerType !== "touch" || id !== -1) return;
    if ((e.target as Element | null)?.closest(OWN_GESTURES)) return;
    if (o.canStart && !o.canStart(e)) return;
    id = e.pointerId;
    x0 = e.clientX;
    y0 = e.clientY;
    t0 = e.timeStamp;
    last = 0;
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const dx = (e.clientX - x0) * sign;
    const dy = e.clientY - y0;
    if (!locked) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // Mostly sideways, and the right way: otherwise it is a scroll or another swipe.
      if (dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.5) locked = true;
      else return reset();
    }
    last = Math.max(0, dx);
    o.onMove(last);
  };

  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const wasLocked = locked;
    const velocity = last / Math.max(1, e.timeStamp - t0);
    reset();
    if (wasLocked) o.onEnd(last, velocity, e.type === "pointercancel");
  };

  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  return () => {
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
  };
}
