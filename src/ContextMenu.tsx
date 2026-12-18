// The one menu of the app: what a right-click opens, and what buttons drop
// down. A menu is a list of `MenuItem`, opened with `openContextMenu`.
import { createMemo, createSignal, flush, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Portal } from "@solidjs/web";
import { CheckIcon, ChevronRightIcon } from "./icons";
import { showError } from "./lib/toast";
import { isNarrow } from "./lib/platform";
import { Async, BackCloses } from "./ui";
import "./styles/menu.css";

type Look = {
  label: string;
  icon?: () => JSX.Element;
  /** A count shown at the end of the row (hidden when 0). */
  badge?: number;
  /** The badge is red: something mentions you. */
  badgeAlert?: boolean;
  /** Red: an action that removes or restricts something. */
  danger?: boolean;
  /** An option that is on or off, ticked when on. Leave out for a plain action. */
  checked?: boolean;
  disabled?: boolean;
  /** Small text at the end of the row: a shortcut, or why the entry is disabled. */
  hint?: string;
};

/** An entry that does something. */
export type MenuAction = Look & {
  /** The menu closes first. A returned promise that fails shows a message. */
  onClick: () => unknown;
  /** What to say when it fails, before the reason: "Could not change the tag". */
  failed?: string;
  items?: undefined;
  load?: undefined;
};

/** An entry that opens another list: known now, or asked for when it opens. */
export type Submenu = Look & { onClick?: undefined } & (
    | { items: MenuItem[]; load?: undefined }
    | { load: () => Promise<MenuItem[]>; items?: undefined }
  );

export type MenuEntry = MenuAction | Submenu;
/** Small buttons side by side, each showing its `icon`: the quick reactions. `row` names them. */
export type MenuRow = { row: string; entries: MenuAction[] };
export type MenuItem = "separator" | { heading: string } | MenuRow | MenuEntry;

const isEntry = (item: MenuItem): item is MenuEntry => item !== "separator" && "label" in item;

/** Do what an entry says, and report a failure. */
function run(item: MenuAction) {
  const failed = (e: unknown) => showError(item.failed ?? `“${item.label}” did not work`, e);
  try {
    const result = item.onClick();
    if (result instanceof Promise) result.catch(failed);
  } catch (e) {
    failed(e);
  }
}

// --- Opening and closing ------------------------------------------------------

type Open = {
  items: MenuItem[];
  x: number;
  y: number;
  /** `y` is the bottom edge of the menu, not its top. */
  above: boolean;
  /** Opened without the mouse: the first entry takes the focus. */
  keyboard: boolean;
  /** Where the keyboard was, to give it back. */
  before: Element | null;
  onClose?: () => void;
};

const [open, setOpen] = createSignal<Open | null>(null);
/** The root menu's element, while one is open. */
let root: HTMLDivElement | undefined;

/**
 * Where a menu asked for by this event goes: at the pointer, or under the
 * focused element for the Menu key and Shift+F10 (the same event, with no button).
 */
export function menuPoint(e: MouseEvent): { x: number; y: number; keyboard: boolean } {
  if (e.button === 2) return { x: e.clientX, y: e.clientY, keyboard: false };
  const rect = (e.target as Element | null)?.getBoundingClientRect();
  return { x: (rect?.left ?? e.clientX) + 8, y: rect?.bottom ?? e.clientY, keyboard: true };
}

/** Show `items` for a `contextmenu` event. Does nothing when the list has no entry. */
export function openContextMenu(e: MouseEvent, items: MenuItem[]) {
  if (!items.some(isEntry)) return;
  e.preventDefault();
  const { x, y, keyboard } = menuPoint(e);
  openContextMenuAt(x, y, items, { keyboard });
}

/**
 * Same, at a position: for a button that drops a menu down, or for a menu whose
 * items were not known at the click. `keyboard` puts the focus on the first entry.
 * `onClose` is called when the menu goes away, whatever closed it. With `above`,
 * `y` is the bottom edge of the menu (for a button at the bottom of the window):
 * it stays there when the menu changes size, as when loaded items arrive.
 */
export function openContextMenuAt(
  x: number,
  y: number,
  items: MenuItem[],
  opts: { keyboard?: boolean; above?: boolean; onClose?: () => void } = {},
) {
  if (!items.some(isEntry)) return opts.onClose?.();
  const previous = untrack(open);
  const inMenu = root?.contains(document.activeElement);
  const before = inMenu ? (previous?.before ?? null) : document.activeElement;
  setOpen({ items, x, y, above: !!opts.above, keyboard: !!opts.keyboard, before, onClose: opts.onClose });
  previous?.onClose?.();
}

/** Close the menu, and give the keyboard back if the menu had it. */
export function closeContextMenu() {
  const o = untrack(open);
  if (!o) return;
  setOpen(null);
  const had = root?.contains(document.activeElement);
  if (had && o.before instanceof HTMLElement && o.before.isConnected) o.before.focus({ preventScroll: true });
  o.onClose?.();
}

/** Mount once: draws the menu opened by `openContextMenu`. */
export default function ContextMenu() {
  onSettled(() => {
    const onDown = (e: Event) => {
      // The sheet's backdrop closes it on its own click, which then reaches nothing below.
      if (!root?.contains(e.target as Node) && !(e.target as Element).closest?.(".sheet-backdrop")) closeContextMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !untrack(open)) return;
      e.preventDefault(); // not for the window behind the menu
      closeContextMenu();
    };
    // Capture, so a right-click elsewhere closes this menu first.
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", closeContextMenu);
    window.addEventListener("resize", closeContextMenu);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", closeContextMenu);
      window.removeEventListener("resize", closeContextMenu);
    };
  });

  return (
    <Show when={open()} keyed>
      {(o) => (
        <Portal>
          {/* On a phone the menu is a sheet along the bottom: the point it opened at does not matter. */}
          <Show when={isNarrow()}>
            <div class="sheet-backdrop" onClick={closeContextMenu} />
            <BackCloses onClose={closeContextMenu} />
          </Show>
          <Panel
            class={isNarrow() ? "sheet" : undefined}
            items={o.items}
            place={(width, height) => ({
              left: Math.min(o.x, window.innerWidth - width - EDGE),
              top: Math.min(o.above ? o.y - height : o.y, window.innerHeight - height - EDGE),
            })}
            label={o.items.map((i) => (i !== "separator" && "heading" in i ? i.heading : "")).find(Boolean)}
            ref={(el) => (root = el)}
            takeFocus
            firstEntry={o.keyboard}
          />
        </Portal>
      )}
    </Show>
  );
}

// --- One list, and the one open beside it -------------------------------------

/** Space kept between a menu and the window's edge. */
const EDGE = 4;
/** Pause before a submenu opens or closes under the mouse, to cross other entries on the way to it. */
const HOVER_MS = 150;
/** Pause after which typed letters start a new search. */
const TYPING_MS = 600;

const entriesOf = (panel: Element) =>
  [...panel.querySelectorAll<HTMLButtonElement>(":scope > button, :scope > .context-menu-row > button")].filter(
    (el) => !el.disabled,
  );
const rowOf = (entry: Element | undefined) => entry?.closest(".context-menu-row") ?? null;

function Panel(props: {
  items?: MenuItem[];
  load?: () => Promise<MenuItem[]>;
  place: (width: number, height: number) => { left: number; top: number };
  label?: string;
  class?: string;
  ref?: (el: HTMLDivElement) => void;
  /** Take the keyboard when it opens, and then put it on the first entry. */
  takeFocus?: boolean;
  firstEntry?: boolean;
  /** A submenu: go back to the entry that opened it. */
  onBack?: () => void;
  /** The mouse came in. */
  onEnter?: () => void;
}) {
  let panel!: HTMLDivElement;
  const items = createMemo(() => (props.load ? props.load() : props.items!));
  const hasIcons = () => items().some((i) => isEntry(i) && i.icon);

  /** The submenu that is open, by the position of its entry. */
  const [child, setChild] = createSignal<number | null>(null);
  let childTakesFocus = false;
  const childPanel = () => panel.querySelector<HTMLElement>(":scope > .context-menu");

  // --- Position: again whenever the size changes, as when loaded items arrive.
  const fit = () => {
    const { left, top } = props.place(panel.offsetWidth, panel.offsetHeight);
    panel.style.left = `${Math.max(EDGE, left)}px`;
    panel.style.top = `${Math.max(EDGE, top)}px`;
  };
  const resized = new ResizeObserver(fit);
  onCleanup(() => resized.disconnect());
  onSettled(() => {
    fit();
    if (props.takeFocus) panel.focus({ preventScroll: true });
  });

  /** The entries are in: the first one takes the focus if the list was waiting with it. */
  const filled = () => {
    if (props.firstEntry && document.activeElement === panel) entriesOf(panel)[0]?.focus({ preventScroll: true });
  };

  // --- Mouse ---
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hovered: EventTarget | null = null;
  onCleanup(() => clearTimeout(timer));

  function onHover(e: PointerEvent, index: number, entry: MenuEntry) {
    if (e.pointerType === "touch" || hovered === e.currentTarget) return;
    hovered = e.currentTarget;
    (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    clearTimeout(timer);
    timer = setTimeout(() => {
      childTakesFocus = false;
      setChild(entry.onClick ? null : index);
    }, HOVER_MS);
  }

  /** Open the submenu of an entry, with the keyboard in it when asked. */
  function enter(index: number, withFocus: boolean) {
    clearTimeout(timer);
    const shown = untrack(child) === index ? childPanel() : null;
    if (!shown) {
      childTakesFocus = withFocus;
      setChild(index);
    } else if (withFocus) {
      (entriesOf(shown)[0] ?? shown).focus({ preventScroll: true });
    }
  }

  function leaveChild(index: number) {
    (panel.querySelector(`:scope > [data-index="${index}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
    setChild(null);
  }

  // --- Keyboard ---
  let typed = "";
  let typedAt = 0;
  function onKeyDown(e: KeyboardEvent) {
    // A key pressed in a submenu is its business.
    if ((e.target as Element).closest(".context-menu") !== panel || e.ctrlKey || e.altKey || e.metaKey) return;
    const entries = entriesOf(panel);
    const at = entries.indexOf(document.activeElement as HTMLButtonElement);
    const go = (to: number) => {
      hovered = null;
      entries[(to + entries.length) % entries.length]?.focus();
      setChild(null);
    };
    /** Up and down treat a row as one entry. */
    const step = (by: number) => {
      const row = rowOf(entries[at]);
      let to = at + by;
      while (row && rowOf(entries[to]) === row) to += by;
      go(to);
    };
    /** Left and right stay in the row. */
    const along = (by: number) => {
      const row = entries.filter((el) => rowOf(el) === rowOf(entries[at]));
      go(entries.indexOf(row[(row.indexOf(entries[at]) + by + row.length) % row.length]));
    };
    const searching = typed !== "" && Date.now() - typedAt < TYPING_MS;
    if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") (at < 0 ? go(-1) : step(-1));
    else if (rowOf(entries[at]) && e.key === "ArrowRight") along(1);
    else if (rowOf(entries[at]) && e.key === "ArrowLeft") along(-1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(-1);
    else if (e.key === "ArrowRight" && entries[at]?.hasAttribute("aria-haspopup")) {
      enter(Number(entries[at].dataset.index), true);
    } else if (e.key === "ArrowLeft" && props.onBack) props.onBack();
    else if (e.key === "Tab") {
      closeContextMenu(); // and Tab moves on from where the keyboard was
      return;
    } else if (e.key.length === 1 && (e.key !== " " || searching)) {
      typed = (searching ? typed : "") + e.key.toLowerCase();
      typedAt = Date.now();
      // A single letter moves on from the current entry, more letters refine it.
      const from = typed.length === 1 ? at + 1 : Math.max(at, 0);
      const hit = entries
        .map((_, i) => (from + i) % entries.length)
        .find((i) => entries[i].dataset.label!.toLowerCase().startsWith(typed));
      if (hit !== undefined) go(hit);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div
      class={["context-menu", props.class]}
      role="menu"
      aria-label={props.label}
      tabindex={-1}
      ref={(el) => {
        panel = el;
        resized.observe(el);
        props.ref?.(el);
      }}
      onKeyDown={onKeyDown}
      onPointerEnter={() => props.onEnter?.()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <Async loading={<div class="context-menu-note">Loading…</div>} failed="Could not load">
        <For each={items()}>
          {(item, index) => (
            <Show when={isEntry(item) && item} fallback={<Other item={item} onHover={(e, entry) => onHover(e, index(), entry)} />}>
              {(entry) => (
                <>
                  <button
                    role={entry().checked === undefined ? "menuitem" : "menuitemcheckbox"}
                    class={["context-menu-item", { danger: entry().danger }]}
                    aria-checked={entry().checked === undefined ? undefined : entry().checked ? "true" : "false"}
                    aria-haspopup={entry().onClick ? undefined : "menu"}
                    aria-expanded={entry().onClick ? undefined : child() === index() ? "true" : "false"}
                    aria-description={entry().hint}
                    disabled={entry().disabled}
                    tabindex={-1}
                    data-index={index()}
                    data-label={entry().label}
                    onPointerMove={(e) => onHover(e, index(), entry())}
                    onClick={(e) => {
                      const chosen = entry();
                      // A click without a button is Enter or Space.
                      if (!chosen.onClick) return enter(index(), e.detail === 0);
                      closeContextMenu();
                      // What was behind is back in place before the action moves on from it.
                      flush();
                      run(chosen);
                    }}
                  >
                    <EntryLook entry={entry()} iconColumn={hasIcons()} />
                  </button>
                  <Show when={child() === index()}>
                    <Panel
                      class="context-menu-submenu"
                      items={entry().items}
                      load={entry().load}
                      label={entry().label}
                      place={(width, height) => {
                        const by = panel.querySelector(`:scope > [data-index="${index()}"]`)!.getBoundingClientRect();
                        const right = by.right + 6;
                        const fits = right + width + EDGE <= window.innerWidth;
                        return {
                          left: fits ? right : Math.min(by.left - width - 6, window.innerWidth - width - EDGE),
                          // Its first entry level with the one that opened it.
                          top: Math.min(by.top - 6, window.innerHeight - height - EDGE),
                        };
                      }}
                      takeFocus={childTakesFocus}
                      firstEntry
                      onBack={() => leaveChild(index())}
                      onEnter={() => {
                        clearTimeout(timer);
                        hovered = panel.querySelector(`:scope > [data-index="${index()}"]`);
                        props.onEnter?.();
                      }}
                    />
                  </Show>
                </>
              )}
            </Show>
          )}
        </For>
        <WhenIn run={filled} items={items()} />
      </Async>
    </div>
  );
}

/** Calls `run` once the items beside it are on screen. */
function WhenIn(props: { run: () => void; items: MenuItem[] }) {
  onSettled(() => props.run());
  return null;
}

/** What isn't an ordinary entry: a row of buttons, a title or a line. */
function Other(props: { item: MenuItem; onHover: (e: PointerEvent, entry: MenuAction) => void }) {
  return (
    <Show when={props.item !== "separator" && "row" in props.item && props.item} fallback={<Divider item={props.item} />}>
      {(row) => (
        <div class="context-menu-row" role="group" aria-label={row().row}>
          <For each={row().entries}>
            {(entry) => (
              <button
                role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={entry.checked === undefined ? undefined : entry.checked ? "true" : "false"}
                aria-label={entry.label}
                title={entry.label}
                tabindex={-1}
                data-label={entry.label}
                onPointerMove={(e) => props.onHover(e, entry)}
                onClick={() => {
                  closeContextMenu();
                  flush();
                  run(entry);
                }}
              >
                {entry.icon?.()}
              </button>
            )}
          </For>
        </div>
      )}
    </Show>
  );
}

function Divider(props: { item: MenuItem }) {
  return (
    <Show
      when={props.item !== "separator" && "heading" in props.item && props.item.heading}
      fallback={<div class="context-menu-separator" role="separator" />}
    >
      {(heading) => <div class="context-menu-title">{heading()}</div>}
    </Show>
  );
}

function EntryLook(props: { entry: MenuEntry; iconColumn: boolean }) {
  return (
    <>
      <Show when={props.iconColumn}>
        <span class="context-menu-icon">{props.entry.icon?.()}</span>
      </Show>
      <span class="context-menu-label">{props.entry.label}</span>
      <Show when={props.entry.badge}>
        <span class={["count-badge", { alert: props.entry.badgeAlert }]}>
          {props.entry.badge! > 99 ? "99+" : props.entry.badge}
        </span>
      </Show>
      <Show when={props.entry.hint}>
        <span class="context-menu-hint" aria-hidden="true">
          {props.entry.hint}
        </span>
      </Show>
      <Show when={props.entry.checked}>
        <CheckIcon size={16} />
      </Show>
      <Show when={!props.entry.onClick}>
        <ChevronRightIcon size={16} />
      </Show>
    </>
  );
}

/**
 * The same items as buttons inside a page, such as the profile card. Nothing
 * closes when one is chosen; a submenu opens beside its button.
 */
export function InlineMenu(props: { items: MenuItem[]; class?: string }) {
  async function openBeside(entry: Submenu, button: HTMLElement, keyboard: boolean) {
    const { right, top } = button.getBoundingClientRect();
    try {
      openContextMenuAt(right, top, entry.items ?? (await entry.load()), { keyboard });
    } catch (e) {
      showError("Could not load", e);
    }
  }
  return (
    <div class={["context-menu inline", props.class]}>
      <For each={props.items}>
        {(item) => (
          <Show when={isEntry(item) && item} fallback={<Divider item={item} />}>
            {(entry) => (
              <button
                class={["context-menu-item", { danger: entry().danger }]}
                aria-pressed={entry().checked === undefined ? undefined : entry().checked ? "true" : "false"}
                aria-haspopup={entry().onClick ? undefined : "menu"}
                aria-description={entry().hint}
                disabled={entry().disabled}
                onClick={(e) => {
                  const chosen = entry();
                  if (chosen.onClick) run(chosen);
                  else void openBeside(chosen, e.currentTarget, e.detail === 0);
                }}
              >
                <EntryLook entry={entry()} iconColumn={props.items.some((i) => isEntry(i) && i.icon)} />
              </button>
            )}
          </Show>
        )}
      </For>
    </div>
  );
}
