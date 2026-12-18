import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, message, roomView, threadPanel } from "./fixtures";

const JULES = ["@jules:matrix.org", "Jules"] as const;
const SAM = ["@sam:matrix.org", "Sam"] as const;
const MAYA = ["@maya:matrix.org", "Maya"] as const;

// Jules writes three in a row: the last two have no name or picture to focus.
const seeds = [
  message("$j1", ...JULES, "First of a group", { timestamp: Date.now() - 600_000 }),
  message("$j2", ...JULES, "Second of a group", { timestamp: Date.now() - 590_000 }),
  message("$j3", ...JULES, "Third of a group", { timestamp: Date.now() - 580_000 }),
  message("$s1", ...SAM, "Sam answers", { reactions: [{ key: "🍵", count: 1, mine: false, senders: [] }] }),
];

const box = (page: Page) => roomView(page).locator("textarea");
const messages = (page: Page) => roomView(page).locator("article.message");
const message_ = (page: Page, text: string) => roomView(page).locator("article.message", { hasText: text });
const focusedText = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest("article.message")?.querySelector(".message-body")?.textContent?.trim() ?? null);
const onMessage = (page: Page) => page.evaluate(() => document.activeElement?.matches("article.message") ?? false);

async function garden(page: Page, items: unknown[] = seeds) {
  await openApp(page);
  await fake.setTimeline(page, "!general:x", items);
  await openRoom(page, "Garden Club", "general");
  await expect(messages(page)).toHaveCount(items.length);
}

test.describe("messages for the keyboard", () => {
  test("the list is one tab stop, on the newest message at first", async ({ app }) => {
    await garden(app);
    const stops = await messages(app).evaluateAll((all) => all.map((m) => (m as HTMLElement).tabIndex));
    expect(stops).toEqual([-1, -1, -1, 0]);
    // The buttons inside the other messages are left out of the Tab order.
    await expect(message_(app, "First of a group").getByRole("button", { name: "Jules" })).toHaveAttribute("tabindex", "-1");
    // From the message box, Shift+Tab goes back into the list, not to the first message.
    await box(app).focus();
    for (let i = 0; i < 8 && (await focusedText(app)) === null; i++) await app.keyboard.press("Shift+Tab");
    expect(await focusedText(app)).toBe("Sam answers");
  });

  test("the stop follows new messages until one has been focused", async ({ app }) => {
    await garden(app);
    const stop = roomView(app).locator('article.message[tabindex="0"]');
    await fake.arrive(app, "!general:x", message("$m1", ...MAYA, "Maya joins in"));
    await expect(stop).toContainText("Maya joins in");
    await message_(app, "Second of a group").focus();
    await fake.arrive(app, "!general:x", message("$m2", ...MAYA, "And again"));
    await expect(messages(app)).toHaveCount(6);
    await expect(stop).toContainText("Second of a group");
  });

  test("up and down move between messages, follow-ups included", async ({ app }) => {
    await garden(app);
    await message_(app, "Sam answers").focus();
    await app.keyboard.press("ArrowUp");
    expect(await focusedText(app)).toBe("Third of a group");
    await app.keyboard.press("ArrowUp");
    expect(await focusedText(app)).toBe("Second of a group");
    expect(await onMessage(app)).toBe(true);
    // The stop follows the focus.
    await expect(message_(app, "Second of a group")).toHaveAttribute("tabindex", "0");
    await expect(message_(app, "Sam answers")).toHaveAttribute("tabindex", "-1");
    await app.keyboard.press("ArrowUp");
    await app.keyboard.press("ArrowUp");
    expect(await focusedText(app)).toBe("First of a group");
    await app.keyboard.press("ArrowDown");
    expect(await focusedText(app)).toBe("Second of a group");
  });

  test("the bar of a follow-up message shows and can be reached with Tab", async ({ app }) => {
    await garden(app);
    await message_(app, "Second of a group").focus();
    await app.keyboard.press("ArrowDown");
    await app.keyboard.press("ArrowUp");
    const bar = message_(app, "Second of a group").locator(".message-actions");
    await expect(bar).toBeVisible();
    await app.keyboard.press("Tab");
    await expect(bar.getByRole("button").first()).toBeFocused();
    await bar.getByRole("button", { name: "More" }).focus();
    await app.keyboard.press("Enter");
    await expect(app.getByRole("menuitem", { name: "Copy text" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(bar.getByRole("button", { name: "More" })).toBeFocused();
  });

  test("the menu key opens the menu of the message, and Escape gives the focus back to it", async ({ app }) => {
    await garden(app);
    await message_(app, "Third of a group").focus();
    await app.keyboard.press("ContextMenu");
    await expect(app.getByRole("menuitem", { name: "Copy text" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("menuitem", { name: "Copy text" })).toHaveCount(0);
    expect(await focusedText(app)).toBe("Third of a group");
    expect(await onMessage(app)).toBe(true);
  });

  test("selected text keeps its selection when an arrow key is pressed", async ({ app }) => {
    await garden(app);
    await message_(app, "Second of a group").locator(".message-body").dblclick();
    const selected = () => app.evaluate(() => window.getSelection()?.toString() ?? "");
    const word = await selected();
    expect(word).not.toBe("");
    await app.keyboard.press("ArrowDown");
    expect(await selected()).toBe(word);
    expect(await focusedText(app)).toBe("Second of a group");
  });

  test("clicking a message does not scroll, and a new message does not take the focus", async ({ app }) => {
    const many = Array.from({ length: 60 }, (_, i) => message(`$m${i}`, ...MAYA, `Line ${i} of the talk about compost`));
    await garden(app, many);
    const scroller = roomView(app).locator(".timeline-scroll");
    await message_(app, "Line 59 ").scrollIntoViewIfNeeded();
    await app.mouse.move(700, 300);
    await app.mouse.wheel(0, -500);
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).not.toBe(0);
    const before = await scroller.evaluate((el) => el.scrollTop);
    await message_(app, "Line 30 ").locator(".message-body").click({ position: { x: 5, y: 5 } });
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(before);
    expect(await focusedText(app)).toContain("Line 30 ");
    const place = () => message_(app, "Line 30 ").evaluate((el) => el.getBoundingClientRect().top);
    const where = await place();
    // A message arrives while one has the focus: nothing moves by itself.
    await fake.arrive(app, "!general:x", message("$new", ...SAM, "Something new"));
    await expect(message_(app, "Something new")).toHaveCount(1);
    expect(await focusedText(app)).toContain("Line 30 ");
    expect(await place()).toBeCloseTo(where, 0);
  });

  test("Up in the message box still edits the last own message", async ({ app }) => {
    await garden(app, [...seeds, message("$own", "@alex:matrix.org", "Alex", "My own words", { can_edit: true })]);
    await box(app).focus();
    await box(app).press("ArrowUp");
    await expect(box(app)).toHaveValue("My own words");
    // The arrow key in the box did not move the focus to a message.
    await expect(box(app)).toBeFocused();
  });

  test("a thread has the same keys", async ({ app }) => {
    const root = message("$root", ...MAYA, "Which seeds?", { thread: { reply_count: 2, latest_sender: MAYA[0], latest_sender_name: "Maya", latest_body: "Chives" } });
    await openApp(app);
    await fake.setTimeline(app, "!general:x", [root]);
    await fake.setThread(app, "$root", [root, message("$r1", ...JULES, "Basil"), message("$r2", ...JULES, "Chives")]);
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator(".thread-chip").click();
    const inThread = threadPanel(app).locator("article.message");
    await expect(inThread).toHaveCount(3);
    await inThread.last().focus();
    await app.keyboard.press("ArrowUp");
    await expect(inThread.nth(1)).toBeFocused();
    await expect(inThread.nth(1).locator(".message-actions")).toBeVisible();
  });

  test("older messages have the same keys", async ({ app }) => {
    const link = message("$link", ...MAYA, "look there", {
      content: { kind: "text", body: "look there", media: null, html: 'look <a href="https://matrix.to/#/!general:x/$o2">there</a>' },
    });
    await openApp(app);
    await fake.setTimeline(app, "!general:x", [...Array.from({ length: 60 }, (_, i) => message(`$n${i}`, ...MAYA, `new ${i}.`)), link]);
    const around = [message("$o1", ...MAYA, "Old one"), message("$o2", ...MAYA, "Old two"), message("$o3", ...SAM, "Old three")];
    await fake.setHistory(app, "!general:x", Array.from({ length: 30 }, (_, i) => [message(`$h${i}`, ...MAYA, `history ${i}`)]));
    await fake.setContext(app, "$o2", { around });
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator("a.mention-pill").click();
    const old = roomView(app).locator(".focused-timeline article.message");
    await expect(old).toHaveCount(3);
    await old.last().focus();
    await app.keyboard.press("ArrowUp");
    await expect(old.nth(1)).toBeFocused();
    await expect(old.nth(1).locator(".message-actions")).toBeVisible();
  });
});
