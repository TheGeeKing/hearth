// The size of a picture that came without one.
import { createSignal, onCleanup } from "solid-js";
import { whenSteady } from "./steadyView";

export type Size = { width: number; height: number };

/** Sizes learned from pictures that loaded: they have the right room when shown again. */
const learned = new Map<string, Size>();

/**
 * The size to give a picture: the one it came with, or `guess` until it has
 * loaded. Its real size is then taken once that does not move the messages on
 * screen; until then it is shown whole inside the guessed one.
 */
export function imageSize(src: () => string, known: () => Partial<Record<keyof Size, number | null>>, guess: Size) {
  const [loaded, setLoaded] = createSignal<{ src: string; size: Size } | null>(null);
  let giveUp = () => {};
  onCleanup(() => giveUp());
  const given = (): Size | null => {
    const { width, height } = known();
    return width && height ? { width, height } : null;
  };
  const size = (): Size => {
    const now = loaded();
    return given() ?? (now?.src === src() ? now.size : learned.get(src())) ?? guess;
  };
  function onLoad(e: { currentTarget: HTMLImageElement }) {
    const img = e.currentTarget;
    const of = src();
    if (given() || learned.has(of) || !img.naturalWidth || !img.naturalHeight) return;
    const size = { width: img.naturalWidth, height: img.naturalHeight };
    learned.set(of, size);
    giveUp();
    giveUp = whenSteady(img, () => setLoaded({ src: of, size }), true);
  }
  return { size, onLoad };
}
