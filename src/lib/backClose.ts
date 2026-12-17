// The system back button on a phone closes what is open on top (a dialog, a
// sheet, a section of the settings) before it leaves the room or the app.
//
// Each open layer adds a history step. Back pops the top layer's step and
// closes it; a layer closed another way takes its own step back out.

import { isNarrow } from "./platform";

type Layer = { close: () => void; popped: boolean };

const layers: Layer[] = [];
/** Steps we are taking back ourselves: their popstate is not a back press. */
let ownPops = 0;
/** Steps to take back at the end of this task (several layers can close at once). */
let pending = 0;

function onPop(e: PopStateEvent) {
  if (ownPops > 0) {
    ownPops--;
    e.stopImmediatePropagation();
    return;
  }
  const top = layers.pop();
  if (!top) return;
  top.popped = true;
  // Only the layer closes: the room under it stays open.
  e.stopImmediatePropagation();
  top.close();
}

let listening = false;

/**
 * Let the back button close a layer that just opened. Returns the function to
 * call when the layer closes (by any means). Does nothing on a wide screen.
 */
export function closeOnBack(close: () => void): () => void {
  if (typeof window === "undefined" || !isNarrow()) return () => {};
  if (!listening) {
    // Capture: before the room list's own popstate handler.
    window.addEventListener("popstate", onPop, true);
    listening = true;
  }
  // Keep what the step below says (an open room), so going back here does not leave it.
  history.pushState({ ...history.state, layer: layers.length + 1 }, "");
  const layer: Layer = { close, popped: false };
  layers.push(layer);
  return () => {
    const i = layers.indexOf(layer);
    if (i < 0) return;
    layers.splice(i, 1);
    if (layer.popped) return;
    if (pending++ === 0) {
      queueMicrotask(() => {
        const steps = pending;
        pending = 0;
        ownPops++;
        history.go(-steps);
      });
    }
  };
}

/** Layers open now (for tests). */
export const openLayers = () => layers.length;
