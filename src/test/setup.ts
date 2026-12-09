// Every test runs against a fake Tauri backend: the real `lib/api.ts` wrappers
// stay in play, only the `invoke` boundary is replaced (see `backend`).
import { afterEach, beforeEach, vi } from "vitest";
import { resetBackend } from "./backend";
import { unmountAll } from "./mount";

vi.mock("@tauri-apps/api/core", async () => {
  const { invoke } = await import("./backend");
  return { invoke, convertFileSrc: (path: string) => `asset://${path}` };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

beforeEach(() => {
  resetBackend();
  localStorage.clear();
});

afterEach(() => {
  unmountAll();
  document.body.innerHTML = "";
  vi.useRealTimers();
});
