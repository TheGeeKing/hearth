// Messages for the keyboard: a list of them is one tab stop, and the arrow keys
// move between them. Without this, a message that continues a group has nothing
// to focus, and its bar of actions ("More", reactions) cannot be reached.
//
// The message last focused is the stop (the newest one before any is), and its
// own buttons and links are reached with Tab from it. Those of the other
// messages are left out of the Tab order. Focus never moves by itself: only a
// key press on a message does it.

const MESSAGE = "article.message";
const INNER = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable='true']";
/** Remembers what a control's `tabindex` was, while it is left out of the Tab order. */
const KEPT = "data-tab-kept";

function release(inner: HTMLElement) {
  const kept = inner.getAttribute(KEPT);
  if (kept === null) return;
  inner.removeAttribute(KEPT);
  if (kept === "") inner.removeAttribute("tabindex");
  else inner.setAttribute("tabindex", kept);
}

function hold(inner: HTMLElement) {
  if (inner.hasAttribute(KEPT)) return;
  const was = inner.getAttribute("tabindex");
  if (was === "-1") return;
  inner.setAttribute(KEPT, was ?? "");
  inner.setAttribute("tabindex", "-1");
}

/** Text of this message is selected: the arrow keys are left to it. */
function selectionIn(message: HTMLElement): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && !!selection.anchorNode && message.contains(selection.anchorNode);
}

/**
 * Make the messages inside `list` one tab stop, moved with ↑ and ↓. Returns what undoes it.
 * The list may gain and lose messages at any time.
 */
export function messageNav(list: HTMLElement): () => void {
  let current: HTMLElement | null = null;
  /** The keyboard or a click has been on a message: the stop stays there while it is listed. */
  let chosen = false;
  const messages = () => [...list.querySelectorAll<HTMLElement>(MESSAGE)];

  function sync() {
    const all = messages();
    if (!current || !list.contains(current)) chosen = false;
    if (!chosen) current = all[all.length - 1] ?? null;
    for (const message of all) {
      message.tabIndex = message === current ? 0 : -1;
      for (const inner of message.querySelectorAll<HTMLElement>(INNER)) {
        if (message === current) release(inner);
        else hold(inner);
      }
    }
  }

  const onFocusIn = (e: FocusEvent) => {
    const message = (e.target as Element | null)?.closest<HTMLElement>(MESSAGE);
    if (!message || !list.contains(message)) return;
    chosen = true;
    if (message === current) return;
    current = message;
    sync();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const message = e.target;
    if (!(message instanceof HTMLElement) || !message.matches(MESSAGE) || !list.contains(message)) return;
    if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    if (selectionIn(message)) return;
    const all = messages();
    const to = all[all.indexOf(message) + (e.key === "ArrowDown" ? 1 : -1)];
    // At the end of what is loaded the key scrolls, which loads more.
    if (!to) return;
    e.preventDefault();
    to.focus();
  };

  // Not once per change: a burst of messages is one pass.
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      sync();
    });
  });

  list.addEventListener("focusin", onFocusIn);
  list.addEventListener("keydown", onKeyDown);
  observer.observe(list, { childList: true, subtree: true });
  sync();
  return () => {
    observer.disconnect();
    list.removeEventListener("focusin", onFocusIn);
    list.removeEventListener("keydown", onKeyDown);
  };
}
