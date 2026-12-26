// Keeps what is being read in place while rows around it come, go or change
// size. The browser's own scroll anchoring is unreliable with the timeline's
// `column-reverse`, so rows on screen are remembered with their offset.

/** Rows remembered: the first may be gone after an update (the SDK makes a new date divider). */
const REMEMBERED = 8;

export type Anchors = {
  rows: { key: string; top: number }[];
  /** The scroll position the offsets were taken at. */
  scrollTop: number;
};

/** The rows on screen, best anchor first. Rows are the elements with a `data-key`. */
export function captureAnchors(scroller: HTMLElement): Anchors {
  const view = scroller.getBoundingClientRect();
  const all = scroller.querySelectorAll<HTMLElement>("[data-key]");
  // Rows go down the page in order: find the first that reaches into the view by halves.
  let from = 0;
  for (let end = all.length; from < end; ) {
    const middle = (from + end) >> 1;
    if (all[middle].getBoundingClientRect().bottom <= view.top) from = middle + 1;
    else end = middle;
  }
  const rows: Anchors["rows"] = [];
  for (const el of [...all].slice(from, from + REMEMBERED)) {
    const { top } = el.getBoundingClientRect();
    if (rows.length > 0 && top >= view.bottom) break;
    rows.push({ key: el.dataset.key!, top: top - view.top });
  }
  // A row cut by the top edge comes last: when it grows, it grows out of sight.
  if (rows.length > 1 && rows[0].top < 0) rows.push(rows.shift()!);
  return { rows, scrollTop: scroller.scrollTop };
}

/** How far (px) the remembered rows are from where they were on screen; null when none is left. */
function moved(scroller: HTMLElement, anchors: Anchors): number | null {
  for (const { key, top } of anchors.rows) {
    const el = scroller.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (el) return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - top;
  }
  return null;
}

/** What to scroll by to put the remembered rows back in place. */
export const drift = (scroller: HTMLElement, anchors: Anchors) => moved(scroller, anchors) ?? 0;

/** The part of the drift that scrolling does not explain: the content itself moved. */
export function contentShift(scroller: HTMLElement, anchors: Anchors): number {
  const by = moved(scroller, anchors);
  return by === null ? 0 : by + scroller.scrollTop - anchors.scrollTop;
}
