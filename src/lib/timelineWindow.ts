import type { ListDiff } from "./listDiff";

/**
 * The slice `[lo, hi)` of the loaded timeline that is rendered. Rows outside
 * it are not in the DOM at all, so the page's size stays bounded however far
 * back the history goes.
 */
export type Span = { lo: number; hi: number };

/**
 * Where the rendered span ends up after `diffs` are applied to a list of
 * `oldLength` items, so it keeps covering the same items.
 *
 * - Items inserted before the span shift it; inside it, they widen it.
 * - A span that reached the end of the list (the newest message) keeps
 *   following it as messages arrive.
 * - A full reset starts over at the end.
 */
export function shiftSpan<T>(span: Span, oldLength: number, diffs: ListDiff<T>[], maxRows: number): Span {
  const following = span.hi >= oldLength;
  let { lo, hi } = span;
  let len = oldLength;
  let reset = false;
  /** Items were added at the top edge of the span (older history arriving). */
  let grewAtTop = false;
  for (const d of diffs) {
    switch (d.op) {
      case "append":
        len += d.values.length;
        break;
      case "pushBack":
        len++;
        break;
      case "clear":
        len = 0;
        reset = true;
        break;
      case "reset":
        len = d.values.length;
        reset = true;
        break;
      case "pushFront":
      case "insert": {
        const i = d.op === "pushFront" ? 0 : d.index;
        if (i < lo) {
          lo++;
          hi++;
        } else if (i < hi) {
          if (i === lo) grewAtTop = true;
          hi++;
        }
        len++;
        break;
      }
      case "popFront":
      case "remove": {
        const i = d.op === "popFront" ? 0 : d.index;
        if (i < lo) {
          lo--;
          hi--;
        } else if (i < hi) {
          hi--;
        }
        len--;
        break;
      }
      case "popBack":
        len--;
        hi = Math.min(hi, len);
        break;
      case "truncate":
        len = d.length;
        hi = Math.min(hi, len);
        break;
      case "set":
        break;
    }
  }
  if (reset || following) {
    hi = len;
    // Following the newest messages: older rows drop off the top, which
    // lies above the view, so the view does not move.
    lo = reset ? Math.max(0, len - maxRows) : Math.max(lo, hi - maxRows);
  } else if (hi - lo > maxRows) {
    // Reading history: drop rows from the side the new ones did not come in.
    if (grewAtTop) hi = lo + maxRows;
    else lo = hi - maxRows;
  }
  lo = Math.max(0, Math.min(lo, hi));
  return { lo, hi };
}
