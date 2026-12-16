import { test, expect, openApp, fake, message, bodies, roomView } from "./fixtures";

const two = [
  { account_id: "a1", user_id: "@alex:matrix.org", active: true },
  { account_id: "a2", user_id: "@alex:example.org", active: false },
];
const second = { account_id: "a2", user_id: "@alex:example.org", device_id: "D2", homeserver: "https://example.org" };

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
