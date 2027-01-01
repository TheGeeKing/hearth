// Keeps late content from pushing around the messages being scrolled through.
// A link preview that arrives, or a picture whose size is only known once it
// has loaded, waits here while its message is on screen in a moving list.

/** Scrolling has stopped, for content that waits, when nothing has moved for this long. */
const PAUSE_MS = 500;

type View = {
  scroller: HTMLElement;
  /** The view stays on the newest message: what grows there pushes nothing that is being read. */
  following: () => boolean;
  scrolling: boolean;
};

/** The message a change belongs to: an element in it, or the `data-key` of its row. */
type Target = Element | string;
type Waiting = { target: Target; evenAtRest: boolean; go: () => void };

const views = new Set<View>();
const waiting = new Set<Waiting>();

function onScreen({ scroller }: View, target: Target): boolean {
  const el = typeof target === "string" ? scroller.querySelector(`[data-key="${CSS.escape(target)}"]`) : target;
  if (!el || !scroller.contains(el)) return false;
  const view = scroller.getBoundingClientRect();
  const { top, bottom } = el.getBoundingClientRect();
  return bottom > view.top && top < view.bottom;
}

const mustWait = ({ target, evenAtRest }: Omit<Waiting, "go">) =>
  [...views].some((v) => (evenAtRest || v.scrolling) && !v.following() && onScreen(v, target));

function letGo() {
  for (const w of [...waiting]) {
    if (mustWait(w)) continue;
    waiting.delete(w);
    w.go();
  }
}

/** Watch a list of messages. Call `scrolled` on each of its scroll events, and `stop` when it goes. */
export function watchView(scroller: HTMLElement, following: () => boolean = () => false) {
  const view: View = { scroller, following, scrolling: false };
  let timer: number | undefined;
  views.add(view);
  return {
    scrolled() {
      view.scrolling = true;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        view.scrolling = false;
        letGo();
      }, PAUSE_MS);
      if (waiting.size > 0) letGo();
    },
    stop() {
      clearTimeout(timer);
      views.delete(view);
      letGo();
    },
  };
}

/**
 * Call `go` once `target` may change size: at once, unless it is on screen in a
 * list that is being scrolled, or with `evenAtRest` in any list not following
 * its newest message. Returns what gives up waiting.
 */
export function whenSteady(target: Target, go: () => void, evenAtRest = false): () => void {
  const entry: Waiting = { target, evenAtRest, go };
  if (mustWait(entry)) waiting.add(entry);
  else go();
  return () => void waiting.delete(entry);
}
