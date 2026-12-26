import { test, expect, openApp, fake, message, bodies, roomView } from "./fixtures";

const two = [
  { account_id: "a1", user_id: "@alex:matrix.org", active: true },
  { account_id: "a2", user_id: "@alex:example.org", active: false },
];
const second = { account_id: "a2", user_id: "@alex:example.org", device_id: "D2", homeserver: "https://example.org", session_ended: false };

/** The backend keeps a click on a pop-up until the page takes it. */
const click = async (page: import("@playwright/test").Page, request: Record<string, unknown> | null) => {
  await fake.answer(page, "take_open_request", request);
  await fake.emit(page, "open-request", null);
};
const heading = (page: import("@playwright/test").Page, name: string) =>
  page.getByRole("heading", { name, exact: true }).first();

test.describe("a click on a notification", () => {
  test("opens the room, asking for its message", async ({ app }) => {
    await openApp(app);
    await fake.setTimeline(app, "!general:x", [message("$old", "@jules:matrix.org", "Jules", "From the notification")]);
    await click(app, { account_id: "a1", room_id: "!general:x", event_id: "$old" });
    await expect(heading(app, "general")).toBeVisible();
    await expect(bodies(roomView(app))).toHaveText(["From the notification"]);
  });

  test("an invitation opens the invitation", async ({ app }) => {
    await openApp(app);
    await click(app, { account_id: "a1", room_id: "!invited:x", event_id: null });
    await expect(app.getByRole("button", { name: "Accept" })).toBeVisible();
  });

  test("a room that is not there says so", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_reachable", false);
    await click(app, { account_id: "a1", room_id: "!left:x", event_id: null });
    await expect(app.getByText("Could not open the conversation")).toBeVisible({ timeout: 15_000 });
  });

  test("for another account: switches to it, then opens the room", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "list_accounts", two);
    await fake.answer(app, "switch_account", second);
    await click(app, { account_id: "a2", room_id: "!general:x", event_id: null });
    await expect(heading(app, "general")).toBeVisible();
    expect((await fake.calls(app, "switch_account"))[0]).toMatchObject({ accountId: "a2" });
  });

  test("for an account that is not signed in: nothing happens", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "list_accounts", two.slice(0, 1));
    await click(app, { account_id: "gone", room_id: "!general:x", event_id: null });
    await expect.poll(() => fake.calls(app, "take_open_request").then((c) => c.length)).toBeGreaterThan(1);
    expect(await fake.calls(app, "switch_account")).toEqual([]);
    await expect(app.getByText("Pick a conversation on the left.")).toBeVisible();
    await expect(app.getByText("Could not open the conversation")).toHaveCount(0);
  });
});

test.describe("showing the text of messages in pop-ups", () => {
  const open = async (page: import("@playwright/test").Page) => {
    await openApp(page);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Notifications & tray", exact: true }).click();
    return page.getByLabel("Show message text");
  };

  test("starts on Always, and a choice is saved and shown", async ({ app }) => {
    const choice = await open(app);
    await expect(choice).toHaveValue("always");
    await choice.selectOption("not_encrypted");
    await expect.poll(async () => (await fake.calls(app, "update_desktop_settings")).at(-1)).toMatchObject({
      notifications: true,
      closeToTray: false,
      notificationText: "not_encrypted",
    });
    await expect(choice).toHaveValue("not_encrypted");
    await choice.selectOption("never");
    await expect.poll(async () => (await fake.calls(app, "update_desktop_settings")).at(-1)).toMatchObject({ notificationText: "never" });
  });

  test("a refused choice shows why and keeps the old one", async ({ app }) => {
    const choice = await open(app);
    await fake.fail(app, "update_desktop_settings", "disk full");
    await choice.selectOption("never");
    await expect(app.getByText(/disk full/)).toBeVisible();
    await expect(choice).toHaveValue("always");
  });

  test("the settings search finds it", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Settings", exact: true }).click();
    await app.getByRole("dialog", { name: "Settings" }).getByRole("searchbox").fill("Show message text");
    await expect(app.getByRole("dialog", { name: "Settings" }).getByText("Show message text").first()).toBeVisible();
  });
});

test.describe("requests to join", () => {
  const asking = (...ids: string[]) => ({
    can_answer: true,
    requests: ids.map((user_id) => ({ user_id, display_name: user_id.slice(1, 5), reason: null })),
  });

  test("the banner follows the backend's word, not a timer", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "knock_requests", asking());
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click();
    await expect(heading(app, "general")).toBeVisible();
    await expect.poll(() => fake.listeners(app, "knocks-changed")).toBe(1);
    await expect(app.getByText(/ask(s)? to join this room/)).toHaveCount(0);
    const before = (await fake.calls(app, "knock_requests")).length;

    // Another room's request is not for this banner.
    await fake.answer(app, "knock_requests", asking("@sam:matrix.org"));
    await fake.emit(app, "knocks-changed", "!photos:x");
    await expect(app.getByText(/ask(s)? to join this room/)).toHaveCount(0);
    expect((await fake.calls(app, "knock_requests")).length).toBe(before);

    await fake.emit(app, "knocks-changed", "!general:x");
    await expect(app.getByText("1 person asks to join this room.")).toBeVisible();

    // The request goes away (answered elsewhere).
    await fake.answer(app, "knock_requests", asking());
    await fake.emit(app, "knocks-changed", "!general:x");
    await expect(app.getByText(/ask(s)? to join this room/)).toHaveCount(0);
  });

  test("looks once more when the window comes back", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "knock_requests", asking());
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click();
    await expect.poll(() => fake.listeners(app, "knocks-changed")).toBe(1);
    await fake.answer(app, "knock_requests", asking("@sam:matrix.org", "@jules:matrix.org"));
    await app.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(app.getByText("2 people ask to join this room.")).toBeVisible();
  });

  test("stops listening when the room closes", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "knock_requests", asking());
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click();
    await expect.poll(() => fake.listeners(app, "knocks-changed")).toBe(1);
    await app.locator(".room-item", { hasText: "photos" }).first().click();
    await expect.poll(() => fake.listeners(app, "knocks-changed")).toBe(1);
  });
});
