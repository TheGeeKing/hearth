import { test, expect, openApp, openRoom, fake } from "./fixtures";

const box = (page: import("@playwright/test").Page) => page.getByRole("combobox", { name: "Search people" });

test.describe("finding and inviting people", () => {
  test("invite from the keyboard: recent people, search, chips, Ctrl+Enter", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Invite people").click();
    const dialog = app.getByRole("dialog", { name: "Invite to general" });
    await expect(box(app)).toBeFocused();
    await expect(dialog.getByRole("group", { name: "Recent" }).getByRole("option")).toContainText(["Maya"]);

    await app.keyboard.press("ArrowDown");
    await app.keyboard.press("Enter");
    await app.keyboard.type("robin");
    const robin = dialog.getByRole("option", { name: "Robin" });
    await expect(robin).toBeVisible();
    await expect(robin).toHaveClass(/active/);
    await app.keyboard.press("Enter");
    await expect(dialog.locator(".person-chip-name")).toHaveText(["Maya", "Robin"]);
    await app.keyboard.type("sam");
    await expect(dialog.getByRole("option", { name: "Sam" })).toContainText("Already in this room");
    await app.keyboard.press("Control+a");
    await app.keyboard.press("Backspace");

    await app.keyboard.press("Control+Enter");
    await expect(dialog).toHaveCount(0);
    expect(await fake.calls(app, "invite_users")).toEqual([
      { roomId: "!general:x", userIds: ["@maya:matrix.org", "@robin:example.org"] },
    ]);
    await expect(app.getByText("Invited Maya and Robin")).toBeVisible();
  });

  test("after a failure the keyboard is back in the box, and clicks keep it there", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await fake.answer(app, "invite_users", [{ user_id: "@maya:matrix.org", error: "Too many invitations" }]);
    await app.getByTitle("Invite people").click();
    const dialog = app.getByRole("dialog", { name: "Invite to general" });
    await dialog.getByRole("option", { name: "Maya" }).click();
    await expect(box(app)).toBeFocused();
    await dialog.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(dialog.getByText("Too many invitations")).toBeVisible();
    await expect(box(app)).toBeFocused();
    // The same when the answer takes its time.
    await fake.hold(app, "invite_users");
    await dialog.getByRole("button", { name: "Try again" }).click();
    await fake.waiting(app, "invite_users");
    await expect(dialog.getByRole("button", { name: "Inviting…" })).toBeDisabled();
    await expect(box(app)).toBeFocused();
    await fake.unhold(app, "invite_users");
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeEnabled();
    await expect(box(app)).toBeFocused();
  });

  test("a group from Start a chat opens once everybody is invited", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await app.getByTitle("Start a chat").click();
    const dialog = app.getByRole("dialog", { name: "Start a chat" });
    await dialog.getByRole("option", { name: "Maya" }).click();
    await dialog.getByRole("option", { name: "Jules" }).click();
    await dialog.getByPlaceholder("Group name (optional)").fill("Trip");
    await dialog.getByRole("button", { name: "Create group" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(app.getByRole("heading", { name: "lonely", exact: true }).first()).toBeVisible();
    expect(await fake.calls(app, "invite_users")).toEqual([
      { roomId: "!lonely:x", userIds: ["@maya:matrix.org", "@jules:matrix.org"] },
    ]);
  });
});
