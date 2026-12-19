// The system back button on a phone closes what is open on top (a dialog, a
// sheet, a section of the settings) before it leaves the room or the app.
//
// Each open layer adds a history step. Back pops the top layer's step and
// closes it; a layer closed another way takes its own step back out.

import { isNarrow, NARROW_QUERY } from "./platform";

/** Returned by `close` for a layer that must stay: Back then does nothing. */
export const STAY = Symbol("stay");

type Layer = { close: () => unknown; popped: boolean };

const layers: Layer[] = [];
/** Waiting for the last layer to close (see [`whenNoLayers`]). */
const idle: (() => void)[] = [];

function layersChanged() {
  if (layers.length > 0 || idle.length === 0) return;
  setTimeout(flushIdle);
}

function flushIdle() {
  // A layer opened meanwhile (a menu's action opens a dialog): its close flushes instead.
  if (layers.length > 0) return;
  // A step we are taking back ourselves has not landed yet: wait for it.
  if (ownPops > 0 || pending > 0) {
    setTimeout(flushIdle, 20);
    return;
  }
  idle.splice(0).forEach((f) => f());
}

/** Run `f` once no layer is open: now (next task), or when the last one closes. */
export function whenNoLayers(f: () => void) {
  idle.push(f);
  layersChanged();
}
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
  layersChanged();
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
    layersChanged();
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

/**
 * Like [`closeOnBack`], for a layer that may already be open when the window
 * narrows: it registers then too. Returns the function to call when it closes.
 */
export function closeOnBackWhenNarrow(close: () => unknown): () => void {
  if (typeof window === "undefined") return () => {};
  let release: (() => void) | undefined;
  // Registered again on each change, not kept: a layer opened since (a window over this
  // one) must end up above it, as it would have if both had opened narrow.
  const sync = () => {
    release?.();
    release = undefined;
    if (isNarrow()) release = closeOnBack(close);
  };
  sync();
  const narrow = typeof window.matchMedia === "function" ? window.matchMedia(NARROW_QUERY) : null;
  narrow?.addEventListener("change", sync);
  return () => {
    narrow?.removeEventListener("change", sync);
    release?.();
  };
}

/** Layers open now (for tests). */
export const openLayers = () => layers.length;
