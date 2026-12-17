// The system back button on a phone closes what is open on top (a dialog, a
// sheet, a section of the settings) before it leaves the room or the app.
//
// Each open layer adds a history step. Back pops the top layer's step and
// closes it; a layer closed another way takes its own step back out.

import { isNarrow } from "./platform";

/** Returned by `close` for a layer that must stay: Back then does nothing. */
export const STAY = Symbol("stay");

type Layer = { close: () => unknown; popped: boolean };

const layers: Layer[] = [];
/** Steps we are taking back ourselves: their popstate is not a back press. */
let ownPops = 0;
/** Steps to take back at the end of this task (several layers can close at once). */
let pending = 0;
/** The step we rewind from held an open room: the one we land on has to say so too. */
let keepRoom = false;

function onPop(e: PopStateEvent) {
  if (ownPops > 0) {
    ownPops--;
    e.stopImmediatePropagation();
    if (keepRoom) history.replaceState({ ...history.state, room: true }, "");
    keepRoom = false;
    return;
  }
  const top = layers.pop();
  if (!top) return;
  // Only the layer closes: the room under it stays open.
  e.stopImmediatePropagation();
  if (top.close() === STAY) {
    // Take the step again, so the next press does not reach what is under it.
    history.pushState({ ...history.state, layer: layers.length + 1 }, "");
    layers.push(top);
    return;
  }
  top.popped = true;
}

let listening = false;

/**
 * Let the back button close a layer that just opened. Returns the function to
 * call when the layer closes (by any means). Does nothing on a wide screen.
 */
export function closeOnBack(close: () => unknown): () => void {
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
        // A room may have been opened as the layer closed.
        keepRoom = !!history.state?.room;
        history.go(-steps);
      });
    }
  };
}

/** Layers open now (for tests). */
export const openLayers = () => layers.length;
