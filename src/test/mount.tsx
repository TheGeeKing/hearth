// The one place tests touch Solid's DOM renderer, so a renderer move is a
// one-line change here instead of in every test.
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";

const disposers: (() => void)[] = [];

export function mount(ui: () => JSX.Element) {
  const host = document.createElement("div");
  document.body.append(host);
  disposers.push(render(ui, host));
  return host;
}

export function unmountAll() {
  while (disposers.length) disposers.pop()!();
}

/** Let promises and Solid's scheduled updates run. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

export const $ = <T extends Element = HTMLElement>(root: ParentNode, selector: string) =>
  root.querySelector<T>(selector);
export const $$ = <T extends Element = HTMLElement>(root: ParentNode, selector: string) =>
  [...root.querySelectorAll<T>(selector)];

/** The deepest element whose trimmed text is exactly `text`. */
export function byText(root: ParentNode, text: string, selector = "*") {
  const hits = $$(root, selector).filter((el) => el.textContent?.trim() === text);
  return hits[hits.length - 1];
}

export async function click(el: Element | null | undefined) {
  if (!el) throw new Error("click: element not found");
  (el as HTMLElement).click();
  await settle();
}

export async function type(input: Element | null | undefined, value: string) {
  if (!input) throw new Error("type: element not found");
  const el = input as HTMLInputElement;
  el.value = value;
  el.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
}
