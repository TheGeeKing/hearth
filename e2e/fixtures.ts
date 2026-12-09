import { test as base, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const FAKE = fileURLToPath(new URL("./fake-tauri.js", import.meta.url));

/** What the page logged that means something is wrong: Solid's diagnostics, errors, crashes. */
const BAD = /^\s*\[[A-Z][A-Z_]{5,}\]|Uncaught|TypeError|ReferenceError|unanswered backend command/;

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
  listeners: (page: Page, event: string): Promise<number> =>
    page.evaluate((e) => (window as any).__fake.listenerCount(e), event),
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
