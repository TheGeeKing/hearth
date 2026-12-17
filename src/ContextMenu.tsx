// A right-click menu made of actions, opened with `openContextMenu`.
import { createSignal, For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Portal } from "@solidjs/web";
import { isNarrow } from "./lib/platform";
import { BackCloses } from "./ui";

export type MenuItem =
  | "separator"
  | { heading: string }
  | {
      label: string;
      icon?: () => JSX.Element;
      /** A count shown at the end of the row (hidden when 0). */
      badge?: number;
      /** The badge is red: something mentions you. */
      badgeAlert?: boolean;
      /** Red: an action that removes or restricts something. */
      danger?: boolean;
      onClick: () => void;
    }
  /** A row of big emoji to react with, and a button for the full picker. */
  | { reactions: string[]; onReact: (key: string) => void; onMore?: () => void };

/** On a phone a menu is a sheet along the bottom: the point it opened at does not matter. */
type Open = { items: MenuItem[]; x: number; y: number; sheet: boolean };

const [open, setOpen] = createSignal<Open | null>(null);

/** Show `items` at the pointer. Does nothing when the list has no action. */
export function openContextMenu(e: MouseEvent, items: MenuItem[]) {
  if (!items.some((i) => i !== "separator")) return;
  e.preventDefault();
  if (isNarrow()) navigator.vibrate?.(10);
  setOpen({ items, x: e.clientX, y: e.clientY, sheet: isNarrow() });
}

/** Same, at a position: for menus whose items were not known at the click. */
export function openContextMenuAt(x: number, y: number, items: MenuItem[]) {
  if (items.some((i) => i !== "separator")) setOpen({ items, x, y, sheet: isNarrow() });
}

/** Mount once: draws the menu opened by `openContextMenu`. */
export default function ContextMenu() {
  let menu: HTMLDivElement | undefined;
  const close = () => setOpen(null);

  onSettled(() => {
    const onDown = (e: Event) => {
      // The sheet's backdrop closes it on its own click, which then reaches nothing below.
      if (!menu?.contains(e.target as Node) && !(e.target as Element).closest?.(".sheet-backdrop")) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !open()) return;
      e.preventDefault(); // not for the window behind the menu
      close();
    };
    // Capture, so a right-click elsewhere closes this menu first.
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  });

  /** Keep the menu inside the window once it is measured. */
  const place = (el: HTMLDivElement) => {
    menu = el;
    const o = open();
    if (!o || o.sheet) return;
    // `ref` runs before the items are inserted: measure once they are in.
    const fit = () => {
      el.style.left = `${Math.max(4, Math.min(o.x, window.innerWidth - el.offsetWidth - 4))}px`;
      el.style.top = `${Math.max(4, Math.min(o.y, window.innerHeight - el.offsetHeight - 4))}px`;
    };
    fit();
    queueMicrotask(fit);
  };

  return (
    <Show when={open()}>
      {(o) => (
        <Portal>
          <Show when={o().sheet}>
            <div class="sheet-backdrop" onClick={close} />
            <BackCloses onClose={close} />
          </Show>
          <div class={["context-menu", { sheet: o().sheet }]} role="menu" ref={place}>
            <For each={o().items}>
              {(item) =>
                item === "separator" ? (
                  <div class="context-menu-separator" role="separator" />
                ) : "heading" in item ? (
                  <div class="context-menu-title">{item.heading}</div>
                ) : "reactions" in item ? (
                  <div class="context-menu-reactions">
                    <For each={item.reactions}>
                      {(key) => (
                        <button
                          title={`React with ${key}`}
                          aria-label={`React with ${key}`}
                          onClick={() => {
                            close();
                            item.onReact(key);
                          }}
                        >
                          {key}
                        </button>
                      )}
                    </For>
                    <Show when={item.onMore}>
                      {(more) => (
                        <button
                          class="more-reactions"
                          title="Add reaction"
                          aria-label="Add reaction"
                          onClick={() => {
                            close();
                            more()();
                          }}
                        >
                          +
                        </button>
                      )}
                    </Show>
                  </div>
                ) : (
                  <button
                    role="menuitem"
                    class={["context-menu-item", { danger: item.danger }]}
                    onClick={() => {
                      close();
                      item.onClick();
                    }}
                  >
                    <span class="context-menu-icon">{item.icon?.()}</span>
                    <span class="context-menu-label">{item.label}</span>
                    <Show when={item.badge}>
                      <span class={["count-badge", { alert: item.badgeAlert }]}>
                        {item.badge! > 99 ? "99+" : item.badge}
                      </span>
                    </Show>
                  </button>
                )
              }
            </For>
          </div>
        </Portal>
      )}
    </Show>
  );
}
