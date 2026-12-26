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
 * - Items inserted before the span or at its top edge (older history) shift
 *   it: they are rendered later, a few at a time. Inside it, they widen it.
 * - With `follow` (the newest message is on screen), it keeps following the
 *   end of the list as messages arrive.
 * - A full reset starts over at the end.
 *
 * It may end up wider than `maxRows` unless it follows the end: only the view
 * knows which rows are far enough away to be dropped.
 */
export function shiftSpan<T>(
  span: Span,
  oldLength: number,
  diffs: ListDiff<T>[],
  maxRows: number,
  follow: boolean,
): Span {
  // Nothing rendered yet: there is no place to keep.
  const following = follow || span.lo === span.hi;
  let { lo, hi } = span;
  let len = oldLength;
  let reset = false;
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
        if (i < lo || (i === lo && lo < hi)) {
          lo++;
          hi++;
        } else if (i < hi) {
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
  }
  lo = Math.max(0, Math.min(lo, hi));
  return { lo, hi };
}
