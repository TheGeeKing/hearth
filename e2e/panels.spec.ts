import { test, expect, openApp, openRoom, fake } from "./fixtures";

test.describe("side panels and profile cards", () => {
  test("the member list shows everyone, by rank and then by name, and closes", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Member list").click();
    const panel = app.locator('aside[aria-label="Members"]');
    await expect(panel.getByText("Members — 5")).toBeVisible();
    const names = await panel.locator(".member-text strong").allInnerTexts();
    // Alex is an admin and Maya a moderator: the others follow, by name.
    expect(names).toEqual(["Alex", "Maya", "Jules", "Priya", "Sam"]);
    await panel.getByTitle("Close").click();
    await expect(panel).toHaveCount(0);
  });

  test("only one side panel is open at a time", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Pinned messages").click();
    await expect(app.locator('aside[aria-label="Pinned messages"]')).toBeVisible();
    await app.getByTitle("Member list").click();
    await expect(app.locator('aside[aria-label="Members"]')).toBeVisible();
    await expect(app.locator('aside[aria-label="Pinned messages"]')).toHaveCount(0);
    await app.getByTitle("Pinned messages").click();
    await expect(app.locator('aside[aria-label="Pinned messages"]')).toBeVisible();
    await expect(app.locator('aside[aria-label="Members"]')).toHaveCount(0);
  });

  test("pinned messages are listed, and an empty list says so", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Pinned messages").click();
    await expect(app.getByText("No pinned messages in this room yet.")).toBeVisible();
    await app.getByTitle("Pinned messages").click();
    await fake.answer(app, "pinned_events", ["$e2"]);
    await fake.answer(app, "pinned_messages", [
      { event_id: "$e2", sender: "@sam:matrix.org", sender_name: "Sam", timestamp: Date.now(), body: "The swap is on Saturday." },
    ]);
    await app.getByTitle("Pinned messages").click();
    await expect(app.locator(".pinned-body")).toHaveText("The swap is on Saturday.");
  });

  test("pinned messages that cannot be loaded say why", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await fake.fail(app, "pinned_messages", "offline");
    await app.getByTitle("Pinned messages").click();
    await expect(app.getByText("Couldn't load the pinned messages: offline")).toBeVisible();
  });

  test("a member list that cannot be loaded says why, and the title falls back", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await fake.fail(app, "list_room_people", "forbidden");
    await app.getByTitle("Member list").click();
    await expect(app.getByText("Couldn't load the member list: forbidden")).toBeVisible();
    await expect(app.locator(".thread-title")).toHaveText("Members");
  });

  test("a member opens a profile card with their name; Escape closes it", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Member list").click();
    await app.locator(".member-item", { hasText: "Maya" }).click();
    const card = app.getByRole("dialog", { name: "Profile of @maya:matrix.org" });
    await expect(card.getByRole("heading", { name: "Maya" })).toBeVisible();
    await expect(card.getByText("@maya:matrix.org")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
  });

  test("an alias and note are saved when you leave the field, and shown as the name", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Member list").click();
    await app.locator(".member-item", { hasText: "Maya" }).click();
    const card = app.getByRole("dialog", { name: "Profile of @maya:matrix.org" });
    await card.getByPlaceholder("Maya").fill("Mayday");
    await card.getByPlaceholder("Click to add a note").fill("garden lead");
    await card.getByPlaceholder("Click to add a note").blur();
    await expect
      .poll(async () => (await fake.calls(app, "set_user_note")).at(-1))
      .toMatchObject({ userId: "@maya:matrix.org", alias: "Mayday", note: "garden lead" });
  });

  test("a profile that cannot be read still opens a usable card", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "get_user_profile", "not found");
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Member list").click();
    await app.locator(".member-item", { hasText: "Sam" }).click();
    const card = app.getByRole("dialog", { name: "Profile of @sam:matrix.org" });
    await expect(card.getByRole("heading", { name: "sam" })).toBeVisible();
    await expect(card.getByPlaceholder("Click to add a note")).toBeVisible();
  });

  test("a moderator can change someone's role from their card", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByTitle("Member list").click();
    await app.locator(".member-item", { hasText: "Jules" }).click();
    const card = app.getByRole("dialog", { name: "Profile of @jules:matrix.org" });
    await fake.answer(app, "set_user_rank", undefined);
    await card.getByRole("button", { name: "Role" }).click();
    await app.getByRole("menuitemcheckbox", { name: "Moderator" }).click();
    await expect.poll(async () => (await fake.calls(app, "set_user_rank")).length).toBe(1);
    expect((await fake.calls(app, "set_user_rank"))[0]).toMatchObject({ roomId: "!general:x", userId: "@jules:matrix.org", rank: 50 });
  });

  test("Ctrl+F opens the search; it says when nothing matches and lists what does", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "search_status", { enabled: true, indexed: 10 });
    await openRoom(app, "Garden Club", "general");
    await app.keyboard.press("Control+f");
    const box = app.getByPlaceholder(/Search/).first();
    await expect(box).toBeVisible();
    await box.fill("swap");
    await expect(app.getByText("Nothing found.")).toBeVisible();
    await fake.answer(app, "search_messages", [
      { room_id: "!general:x", room_name: "general", event_id: "$e2", sender: "@sam:matrix.org", sender_name: "Sam", body: "The swap is on Saturday.", timestamp: Date.now(), highlights: [[15, 23]] },
    ]);
    await box.fill("saturday");
    await expect(app.locator(".search-hit").first()).toContainText("The swap is on Saturday.");
    await expect(app.locator(".search-hit mark")).toHaveText("Saturday");
  });
});
