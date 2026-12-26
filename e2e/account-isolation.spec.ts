import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, message, roomView, pickRoom } from "./fixtures";

const me = { account_id: "a1", user_id: "@alex:matrix.org", device_id: "HEARTH", homeserver: "https://matrix.org", session_ended: false };

/** Switch to a second account, as the account menu does, and wait until it is on screen. */
async function switchAccount(page: Page) {
  await fake.answer(page, "list_accounts", [
    { account_id: "a1", user_id: "@alex:matrix.org", active: true },
    { account_id: "a2", user_id: "@alex:example.org", active: false },
  ]);
  await fake.answer(page, "switch_account", { ...me, account_id: "a2", user_id: "@alex:example.org" });
  await page.getByTitle("Switch account").click();
  await page.getByRole("menuitem", { name: "@alex:example.org" }).click();
  await expect.poll(() => fake.calls(page, "switch_account")).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Garden Club" })).toBeVisible();
}

/**
 * Switch to the second account with a window open, as a click on one of its notifications does:
 * the account menu is out of reach behind a window.
 */
async function switchBehindWindow(page: Page) {
  await fake.answer(page, "list_accounts", [
    { account_id: "a1", user_id: "@alex:matrix.org", active: true },
    { account_id: "a2", user_id: "@alex:example.org", active: false },
  ]);
  await fake.answer(page, "switch_account", { ...me, account_id: "a2", user_id: "@alex:example.org" });
  await fake.answer(page, "take_open_request", { account_id: "a2", room_id: "!photos:x", event_id: null });
  await fake.emit(page, "open-request", null);
  await expect.poll(() => fake.calls(page, "switch_account")).toHaveLength(1);
  await expect(page.getByRole("heading", { name: "photos", exact: true }).first()).toBeVisible();
}

test.describe("what the next account does not inherit", () => {
  test.beforeEach(async ({ app }) => {
    await openApp(app);
  });

  test("a leave window left open is gone, and nothing is left", async ({ app }) => {
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    await app.getByRole("menuitem", { name: "Leave room" }).click();
    const leave = app.getByRole("dialog", { name: "Leave general?" });
    await expect(leave).toBeVisible();
    await switchBehindWindow(app);
    await expect(leave).toHaveCount(0);
    expect(await fake.calls(app, "leave_room")).toEqual([]);
  });

  test("a room preview left open is gone", async ({ app }) => {
    await fake.setTimeline(app, "!general:x", [
      message("$link", "@maya:matrix.org", "Maya", "look here", {
        content: { kind: "text", body: "look here", media: null, html: 'look <a href="https://matrix.to/#/%23far%3Ahs.org">here</a>' },
      }),
    ]);
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator("a.mention-pill").click();
    const preview = app.getByRole("dialog", { name: "Open house" });
    await expect(preview).toBeVisible();
    await switchBehindWindow(app);
    await expect(preview).toHaveCount(0);
    await expect(app.getByRole("dialog")).toHaveCount(0);
  });

  test("a message that was still on screen is gone", async ({ app }) => {
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await app.locator(".room-item", { hasText: "Maya" }).first().click({ button: "right" });
    await app.getByRole("menuitem", { name: "Turn into a room", exact: true }).click();
    await expect(app.getByText("Moved to your rooms")).toBeVisible();
    await switchAccount(app);
    await expect(app.getByText("Moved to your rooms")).toHaveCount(0);
  });

  test("the text typed above the room list is gone", async ({ app }) => {
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.getByRole("button", { name: "Filter by name" }).click();
    await app.getByPlaceholder("Filter by name").fill("pho");
    await expect(app.locator(".room-list .room-item")).toHaveCount(1);
    await switchAccount(app);
    await app.getByRole("button", { name: "Filter by name" }).click();
    await expect(app.getByPlaceholder("Filter by name")).toHaveValue("");
  });

  test("the rooms opened lately are forgotten by the quick switcher", async ({ app }) => {
    await openRoom(app, "Garden Club", "general");
    await pickRoom(app, "photos");
    await expect(app.getByRole("heading", { name: "photos", exact: true }).first()).toBeVisible();
    const options = app.getByRole("dialog", { name: "Go to" }).getByRole("option");
    await app.keyboard.press("Control+k");
    await expect(options.first()).toContainText("general");
    await app.keyboard.press("Escape");
    await switchAccount(app);
    await app.keyboard.press("Control+k");
    await expect(options.first()).toBeVisible();
    await expect(options.first()).not.toContainText(/general|photos/);
  });

  test("a private alias of the first account does not name the person in the next", async ({ app }) => {
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await app.locator(".room-item", { hasText: "Maya" }).first().click({ button: "right" });
    await app.getByRole("menuitem", { name: "Edit alias", exact: true }).click();
    await app.keyboard.type("Big Sister");
    await app.keyboard.press("Enter");
    await expect(app.locator(".room-item", { hasText: "Big Sister" })).toBeVisible();
    // The second account has no alias of its own.
    await fake.answer(app, "get_user_notes", {});
    await switchAccount(app);
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await expect(app.locator(".room-item", { hasText: "Maya" })).toBeVisible();
    await expect(app.getByText("Big Sister")).toHaveCount(0);
  });

  test("an unsent message of the first account is not in the next one's composer", async ({ app }) => {
    await openRoom(app, "Garden Club", "general");
    const box = app.getByRole("textbox", { name: "Message" });
    await box.fill("for the first account only");
    await switchAccount(app);
    await openRoom(app, "Garden Club", "general");
    await expect(app.getByRole("heading", { name: "general", exact: true }).first()).toBeVisible();
    await expect(box).toHaveValue("");
  });
});
