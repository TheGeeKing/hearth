import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseCommands, toTable } from "../src/test/contract";

const FAKE = fileURLToPath(new URL("./fake-tauri.js", import.meta.url));
const RUST = fileURLToPath(new URL("../src-tauri/src/", import.meta.url));

/**
 * The commands of the Rust side and their arguments, read from its source once,
 * for the fake to hold every call to. The module only the e2e build has is left out.
 */
const CONTRACT = `window.__CONTRACT = ${JSON.stringify(
  toTable(
    readdirSync(RUST, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".rs") && f !== "e2e.rs")
      .flatMap((f) => parseCommands(readFileSync(RUST + f, "utf8"))),
  ),
)};`;

/** What the page logged that means something is wrong: Solid's diagnostics, errors, crashes. */
export const BAD = /^\s*\[[A-Z][A-Z_]{5,}\]|Uncaught|TypeError|ReferenceError|backend contract broken|unanswered backend command/;

export type Fake = {
  answer(cmd: string, value: unknown): void;
  fail(cmd: string, reason: string): void;
  emit(event: string, payload: unknown): void;
};

export const test = base.extend<{ app: Page; problems: string[] }>({
  problems: async ({}, use) => {
    await use([]);
  },
  app: async ({ page, problems }, use) => {
    await page.addInitScript({ content: CONTRACT });
    await page.addInitScript({ path: FAKE });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      const text = m.text();
      if (BAD.test(text)) {
        // Solid's second line names the owner chain, the third the source position.
        const where = text.match(/at \S+\/(src\/\S+)/)?.[1] ?? "";
        problems.push(`${m.type()}: ${text.split("\n")[0].slice(0, 200)} ${where}`);
      }
    });
    await use(page);
    // Every test also asserts that the page stayed quiet.
    expect(problems, "console problems").toEqual([]);
  },
});

export { expect };

/** The command behind every `listen()`, for `fake.hold`: the view is up, but not subscribed yet. */
export const LISTEN = "plugin:event|listen";

/** Open the app and wait until the room list is in. */
export async function openApp(page: Page, before?: (fake: Fake) => Promise<void> | void) {
  if (before) {
    await page.addInitScript(`window.addEventListener("DOMContentLoaded", () => {});`);
  }
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Garden Club" })).toBeVisible();
}

export const fake = {
  answer: (page: Page, cmd: string, value: unknown) =>
    page.evaluate(([c, v]) => (window as any).__fake.answer(c, v), [cmd, value] as const),
  fail: (page: Page, cmd: string, reason: string) =>
    page.evaluate(([c, r]) => (window as any).__fake.fail(c as string, r), [cmd, reason] as const),
  emit: (page: Page, event: string, payload: unknown) =>
    page.evaluate(([e, p]) => (window as any).__fake.emit(e as string, p), [event, payload] as const),
  calls: (page: Page, cmd: string): Promise<Record<string, unknown>[]> =>
    page.evaluate((c) => (window as any).__fake.callsTo(c), cmd),
  /** The headers of each call to `cmd` that sent a raw body (`send_file_bytes`, `set_room_avatar`), decoded, in order. */
  callHeaders: (page: Page, cmd: string): Promise<Record<string, string>[]> =>
    page.evaluate((c) => (window as any).__fake.callHeaders(c), cmd),
  /** What is around a message too old to be loaded: its page, and more pages either way. */
  setContext: (page: Page, eventId: string, context: { around: unknown[]; before?: unknown[][]; after?: unknown[][] }) =>
    page.evaluate(([e, c]) => (window as any).__fake.setContext(e, c), [eventId, context] as const),
  listeners: (page: Page, event: string): Promise<number> =>
    page.evaluate((e) => (window as any).__fake.listenerCount(e), event),
  /** The names of the commands called so far, in order: only those in `cmds`. */
  order: (page: Page, cmds: string[]): Promise<string[]> =>
    page.evaluate((c) => (window as any).__fake.calls.map((x: any) => x.cmd).filter((x: string) => c.includes(x)), cmds),
  // --- Spaces ---
  /** The rooms the home of a space lists, a page at a time. */
  setSpaceHome: (page: Page, spaceId: string, pages: unknown[][]) =>
    page.evaluate(([id, p]) => (window as any).__fake.setSpaceHome(id, p), [spaceId, pages] as const),
  /** Undo `answer` and `fail`. */
  restore: (page: Page, cmd: string) => page.evaluate((c) => (window as any).__fake.restore(c), cmd),
  /** Make every later call to `cmd` wait for `release` or `unhold`. */
  hold: (page: Page, cmd: string) => page.evaluate((c) => (window as any).__fake.hold(c), cmd),
  /** Wait until `n` calls to `cmd` are being held. */
  waiting: (page: Page, cmd: string, n = 1) =>
    expect.poll(() => page.evaluate((c) => (window as any).__fake.heldCount(c), cmd), `held calls to ${cmd}`).toBe(n),
  /** Let one held call go, the oldest by default. It answers as `cmd` does at that moment. */
  release: (page: Page, cmd: string, index = 0) =>
    page.evaluate(([c, i]) => (window as any).__fake.release(c, i), [cmd, index] as const),
  /** Let every held call go and stop holding. */
  unhold: (page: Page, cmd: string) => page.evaluate((c) => (window as any).__fake.unhold(c), cmd),
  /** The room and the thread the backend is sending updates for. */
  open: (page: Page): Promise<{ room: string | null; thread: { roomId: string; threadId: string } | null }> =>
    page.evaluate(() => (window as any).__fake.open),
  /** What a room shows the next time it opens. */
  setTimeline: (page: Page, roomId: string, items: unknown[]) =>
    page.evaluate(([r, i]) => (window as any).__fake.setTimeline(r, i), [roomId, items] as const),
  /** What a thread shows the next time it opens, its root first. */
  /** With `pageSize`, the thread opens with only its newest messages and loads older ones after. */
  setThread: (page: Page, threadId: string, items: unknown[], pageSize?: number) =>
    page.evaluate(([t, i, n]) => (window as any).__fake.setThread(t, i, n), [threadId, items, pageSize] as const),
  /** Older messages, page by page, the newest page first. */
  setHistory: (page: Page, roomId: string, pages: unknown[][]) =>
    page.evaluate(([r, p]) => (window as any).__fake.setHistory(r, p), [roomId, pages] as const),
  /** A message reaches a room, open or not. */
  arrive: (page: Page, roomId: string, item: unknown) =>
    page.evaluate(([r, i]) => (window as any).__fake.arrive(r, i), [roomId, item] as const),
  /** A reply reaches a thread, open or not. */
  arriveInThread: (page: Page, threadId: string, item: unknown) =>
    page.evaluate(([t, i]) => (window as any).__fake.arriveInThread(t, i), [threadId, item] as const),
};

/** Open a space in the rail and then one of its rooms. */
export async function openRoom(page: Page, space: string, room: string) {
  await page.getByRole("button", { name: space, exact: true }).click();
  await page.locator(".room-item", { hasText: room }).first().click();
  await expect(page.getByRole("heading", { name: room, exact: true }).first()).toBeVisible();
}

/** A text message as the backend would put it in the timeline. */
export const message = (id: string, who: string, name: string, body: string, extra: Record<string, unknown> = {}) => ({
  type: "event", id, item_ref: id, event_id: id, sender: who, sender_name: name, sender_avatar: null,
  is_own: who === "@alex:matrix.org", timestamp: Date.now(), content: { kind: "text", body, media: null },
  edited: false, send_state: "sent", reactions: [], in_reply_to: null, thread: null, can_edit: false, can_reply: true,
  mentions: [], mentions_me: false, read_by: [], ...extra,
});

/**
 * A timeline update for the room that is open. The room view subscribes a
 * moment after its heading shows, so wait for that before emitting.
 */
export const timeline = async (page: Page, roomId: string, diffs: unknown[]) => {
  await expect.poll(() => fake.listeners(page, "timeline")).toBeGreaterThan(0);
  return fake.emit(page, "timeline", { room_id: roomId, diffs });
};

/** The text of each message in the room, or in a side panel such as the thread. */
export const bodies = (where: Locator) => where.locator(".message-body");
export const roomView = (page: Page) => page.locator("section.timeline");
export const threadPanel = (page: Page) => page.getByRole("complementary", { name: "Thread", exact: true });

/** Click a room in the list that is already showing. */
export const pickRoom = (page: Page, room: string) => page.locator(".room-item", { hasText: room }).first().click();
