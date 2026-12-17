import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, message, roomView } from "./fixtures";

const dialog = (page: Page) => page.getByRole("dialog", { name: "Join or explore rooms" });
const searchBox = (page: Page) => dialog(page).getByPlaceholder("Search");
const entry = (over: Record<string, unknown> = {}) => ({
  room_id: "!pub:hs.org", alias: "#pub:hs.org", name: "Public room", topic: null, members: 5,
  joined: false, requested: false, join_rule: "public", ...over,
});

/** Open the window; `directory` is what the search answers from the start. */
async function openExplore(page: Page, directory?: unknown) {
  await openApp(page);
  if (directory) await fake.answer(page, "search_public_rooms", directory);
  await page.getByRole("button", { name: "Explore public rooms" }).click();
  await expect(dialog(page)).toBeVisible();
}

/** The directory answers each search with one room named after the text searched; "" has a next page. */
const echoDirectory = (page: Page, paged: boolean) =>
  page.evaluate((withPages) => {
    (window as any).__fake.answer("search_public_rooms", ({ query }: { query: string }) => ({
      rooms: [{ room_id: "!r:hs.org", alias: null, name: `Found for "${query}"`, topic: null, members: 1, joined: false, requested: false, join_rule: "public" }],
      next_batch: withPages && query === "" ? "t1" : null,
    }));
  }, paged);

test.describe("exploring and joining rooms", () => {
  test("joining by address asks for exactly that address and opens the room", async ({ app }) => {
    await openExplore(app);
    await dialog(app).getByPlaceholder("#room:server.org or matrix.to link").fill("#photos:hs.org");
    await dialog(app).getByRole("button", { name: "Join", exact: true }).click();
    await expect.poll(() => fake.calls(app, "join_room")).toEqual([{ target: "#photos:hs.org" }]);
    await expect(dialog(app)).toHaveCount(0);
  });

  test("a refused join says why and keeps the window", async ({ app }) => {
    await openExplore(app);
    await fake.fail(app, "join_room", "You are not allowed in");
    await dialog(app).getByPlaceholder("#room:server.org or matrix.to link").fill("#photos:hs.org");
    await dialog(app).getByRole("button", { name: "Join", exact: true }).click();
    await expect(dialog(app).getByText("You are not allowed in")).toBeVisible();
  });

  test("a room that needs approval is asked to join with the reason, never joined", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "search_public_rooms", { rooms: [entry({ join_rule: "knock" })], next_batch: null });
    await app.getByRole("button", { name: "Explore public rooms" }).click();
    await dialog(app).getByRole("button", { name: "Ask to join" }).click();
    await dialog(app).getByPlaceholder("Say why you'd like to join (optional)").fill("  I love gardens ");
    await dialog(app).getByRole("button", { name: "Send request" }).click();
    await expect.poll(() => fake.calls(app, "knock_room")).toEqual([{ target: "#pub:hs.org", reason: "I love gardens" }]);
    expect(await fake.calls(app, "join_room")).toEqual([]);
  });

  test("a request that is already waiting cannot be sent again", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "search_public_rooms", { rooms: [entry({ join_rule: "knock", requested: true })], next_batch: null });
    await app.getByRole("button", { name: "Explore public rooms" }).click();
    await expect(dialog(app).getByRole("button", { name: "Requested" })).toBeDisabled();
    await expect(dialog(app).getByRole("button", { name: "Ask to join" })).toHaveCount(0);
  });

  test("Load more asks for the next page of the same search on the same server", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "search_public_rooms", { rooms: [entry()], next_batch: "t1" });
    await app.getByRole("button", { name: "Explore public rooms" }).click();
    await dialog(app).getByPlaceholder("Your server").fill("other.org");
    await expect.poll(async () => (await fake.calls(app, "search_public_rooms")).length).toBe(2);
    await expect(dialog(app).getByRole("button", { name: "Load more" })).toBeVisible();
    await fake.answer(app, "search_public_rooms", { rooms: [entry({ room_id: "!two:hs.org", alias: null, name: "Second page" })], next_batch: null });
    await dialog(app).getByRole("button", { name: "Load more" }).click();
    await expect(dialog(app).getByText("Second page")).toBeVisible();
    const calls = await fake.calls(app, "search_public_rooms");
    expect(calls[calls.length - 1]).toEqual({ query: "", server: "other.org", since: "t1" });
    await expect(dialog(app).getByText("Public room", { exact: true })).toBeVisible();
  });

  test("a refused search says why", async ({ app }) => {
    await openExplore(app);
    await fake.fail(app, "search_public_rooms", "That server has no directory");
    await searchBox(app).fill("x");
    await expect(dialog(app).getByText("That server has no directory")).toBeVisible();
  });

  // Bug 7: the answers of searches that were replaced came in and were taken for the current one.
  test("a slow old search does not replace the answer to a newer one", async ({ app }) => {
    await openApp(app);
    await echoDirectory(app, false);
    await fake.hold(app, "search_public_rooms");
    await app.getByRole("button", { name: "Explore public rooms" }).click();
    await fake.waiting(app, "search_public_rooms", 1);
    await searchBox(app).fill("tomato");
    await fake.waiting(app, "search_public_rooms", 2);
    await fake.release(app, "search_public_rooms", 1);
    await expect(dialog(app).getByText('Found for "tomato"')).toBeVisible();
    await fake.release(app, "search_public_rooms", 0);
    await app.waitForTimeout(100);
    await expect(dialog(app).getByText('Found for "tomato"')).toBeVisible();
    await expect(dialog(app).getByText('Found for ""')).toHaveCount(0);
  });

  test("Load more right after typing does not ask the new text with the old page token", async ({ app }) => {
    await openApp(app);
    await echoDirectory(app, true);
    await app.getByRole("button", { name: "Explore public rooms" }).click();
    await expect(dialog(app).getByRole("button", { name: "Load more" })).toBeVisible();
    await searchBox(app).fill("tomato");
    // Before the new search starts, as fast as a click can follow typing.
    await app.evaluate(() => {
      [...document.querySelectorAll<HTMLButtonElement>("button.link")].find((b) => b.textContent === "Load more")?.click();
    });
    await expect(dialog(app).getByText('Found for "tomato"')).toBeVisible();
    await app.waitForTimeout(100);
    for (const call of await fake.calls(app, "search_public_rooms")) if (call.since === "t1") expect(call.query).toBe("");
    await expect(dialog(app).getByText('Found for ""')).toHaveCount(0);
  });
});

test.describe("the preview of a room behind a link", () => {
  const preview = (page: Page) => page.getByRole("dialog", { name: "Open house" });
  async function previewWith(page: Page, info: Record<string, unknown>) {
    await openApp(page);
    await fake.answer(page, "room_preview", {
      room_id: "!far:x", name: "Open house", topic: null, avatar: null, members: 12, is_space: false, join_rule: "public", membership: null, ...info,
    });
    await fake.setTimeline(page, "!general:x", [
      message("$link", "@maya:matrix.org", "Maya", "look here", {
        content: { kind: "text", body: "look here", media: null, html: 'look <a href="https://matrix.to/#/%23far%3Ahs.org">here</a>' },
      }),
    ]);
    await openRoom(page, "Garden Club", "general");
    await roomView(page).locator("a.mention-pill").click();
    await expect(preview(page)).toBeVisible();
  }

  test("a room we may join offers Join", async ({ app }) => {
    await previewWith(app, {});
    await preview(app).getByRole("button", { name: "Join room" }).click();
    await expect.poll(() => fake.calls(app, "join_room")).toEqual([{ target: "#far:hs.org" }]);
  });

  test("a room we are banned from offers nothing", async ({ app }) => {
    await previewWith(app, { membership: "banned" });
    await expect(preview(app).getByText("You are banned from this room.")).toBeVisible();
    await expect(preview(app).getByRole("button", { name: /Join|Ask to join/ })).toHaveCount(0);
  });

  test("a room we already asked to join offers nothing", async ({ app }) => {
    await previewWith(app, { membership: "knocked", join_rule: "knock" });
    await expect(preview(app).getByText(/You already asked to join/)).toBeVisible();
    await expect(preview(app).getByRole("button", { name: /Join|Ask to join/ })).toHaveCount(0);
  });

  test("a room that needs approval asks, and does not join", async ({ app }) => {
    await previewWith(app, { join_rule: "knock" });
    await preview(app).getByRole("button", { name: "Ask to join" }).click();
    await expect.poll(() => fake.calls(app, "knock_room")).toEqual([{ target: "#far:hs.org", reason: null }]);
    expect(await fake.calls(app, "join_room")).toEqual([]);
  });

  test("an invitation to a room that needs approval is joined, not asked", async ({ app }) => {
    await previewWith(app, { join_rule: "knock", membership: "invited" });
    await preview(app).getByRole("button", { name: "Join room" }).click();
    await expect.poll(() => fake.calls(app, "join_room")).toEqual([{ target: "#far:hs.org" }]);
    expect(await fake.calls(app, "knock_room")).toEqual([]);
  });
});
