// Every test runs against a fake Tauri backend: the real `lib/api.ts` wrappers
// stay in play, only the `invoke` boundary is replaced (see `backend`).
import { afterEach, beforeEach, expect, vi } from "vitest";
import { contractProblems, resetBackend, resetListeners } from "./backend";
import { unmountAll } from "./mount";

vi.mock("@tauri-apps/api/core", async () => {
  const { invoke } = await import("./backend");
  return { invoke, convertFileSrc: (path: string) => `asset://${path}` };
});
vi.mock("@tauri-apps/api/event", async () => {
  const { listen } = await import("./backend");
  return { listen, emit: vi.fn(async () => {}) };
});
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

// jsdom has no layout engine: the few observers the app uses just never fire.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.scrollTo ??= () => {};

beforeEach(() => {
  resetBackend();
  resetListeners();
  localStorage.clear();
});

afterEach(() => {
  // A call the real backend would refuse fails the test, even if the component swallowed the error.
  expect(contractProblems(), "calls the Rust side would refuse").toEqual([]);
  unmountAll();
  document.body.innerHTML = "";
  vi.useRealTimers();
});
