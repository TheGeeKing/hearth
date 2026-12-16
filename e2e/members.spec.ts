import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake } from "./fixtures";

const panel = (page: Page) => page.locator('aside[aria-label="Members"]');
const rows = (page: Page) => panel(page).locator(".member-item");
const names = (page: Page) => panel(page).locator(".member-text strong").allInnerTexts();
const menuEntries = (page: Page) =>
  page.locator("body > .context-menu > .context-menu-item .context-menu-label").allInnerTexts();

const person = (id: string, name: string, level = 0, membership: "joined" | "invited" = "joined") => ({
  user_id: `@${id}:matrix.org`,
  display_name: name,
  avatar: null,
  power_level: level,
  membership,
});

/** Open the panel; `answers` are given to the fake backend once the app is up, before the panel asks. */
async function openMembers(page: Page, answers: Record<string, unknown> = {}) {
  await openApp(page);
  await openRoom(page, "Garden Club", "general");
  for (const [cmd, value] of Object.entries(answers)) await fake.answer(page, cmd, value);
  await page.getByTitle("Member list").click();
  await expect(panel(page)).toBeVisible();
}

const rowOf = (page: Page, name: string) => panel(page).locator(".member-item", { hasText: name });

test.describe("the member list", () => {
  test("groups people by rank, with the invited last, and filters by name or alias", async ({ app }) => {
    await openMembers(app, {
      list_room_people: [
        person("alex", "Alex", 100),
        person("maya", "Maya", 50),
        person("sam", "Sam"),
        person("jules", "Jules"),
        person("robin", "Robin", 0, "invited"),
      ],
    });
    await expect(panel(app).locator(".member-heading")).toHaveText(["Admins · 1", "Moderators · 1", "Members · 2", "Invited · 1"]);
    expect(await names(app)).toEqual(["Alex", "Maya", "Jules", "Sam", "Robin"]);
    await expect(panel(app).getByText("Members — 5")).toBeVisible();

    await panel(app).getByLabel("Search members").fill("MAY");
    expect(await names(app)).toEqual(["Maya"]);
    await panel(app).getByLabel("Search members").fill("@robin");
    expect(await names(app)).toEqual(["Robin"]);
    await panel(app).getByLabel("Search members").fill("nobody");
    await expect(panel(app).getByText("Nobody matches.")).toBeVisible();
  });

  test("finds someone by the alias only we know", async ({ app }) => {
    await openMembers(app);
    await rowOf(app, "Sam").click({ button: "right" });
    await app.getByRole("menuitem", { name: "Edit alias" }).click();
    await app.getByRole("dialog", { name: "Edit alias" }).getByLabel("Alias").fill("Big Sister");
    await app.getByRole("button", { name: "Save" }).click();
    await panel(app).getByLabel("Search members").fill("sister");
    expect(await names(app)).toEqual(["Big Sister"]);
  });

  test("5,000 people keep fewer than 80 rows in the page, also at the end", async ({ app }) => {
    const crowd = Array.from({ length: 5000 }, (_, i) => person(`p${String(i).padStart(4, "0")}`, `P${String(i).padStart(4, "0")}`));
    await openMembers(app, { list_room_people: crowd });
    await expect(panel(app).getByText("Members — 5000")).toBeVisible();
    expect(await rows(app).count()).toBeLessThan(80);
    await rows(app).first().focus();
    await app.keyboard.press("End");
    await expect(panel(app).locator(".member-item", { hasText: "P4999" })).toBeFocused();
    expect(await rows(app).count()).toBeLessThan(80);
    await app.keyboard.press("Home");
    await expect(panel(app).locator(".member-item", { hasText: "P0000" })).toBeFocused();
    expect(await rows(app).count()).toBeLessThan(80);
  });

  test("reading the list again neither jumps nor loses the focus", async ({ app }) => {
    const crowd = Array.from({ length: 300 }, (_, i) => person(`p${String(i).padStart(3, "0")}`, `P${String(i).padStart(3, "0")}`));
    await openMembers(app, { list_room_people: crowd });
    const scroller = panel(app).locator(".member-scroll");
    await scroller.evaluate((el) => (el.scrollTop = 4000));
    // The rows of the top are gone: those now drawn are the ones to look at.
    await expect(panel(app).locator(".member-item", { hasText: "P000" })).toHaveCount(0);
    const target = panel(app).locator(".member-item").nth(5);
    const targetName = await target.locator("strong").innerText();
    await target.focus();
    const before = await scroller.evaluate((el) => el.scrollTop);
    // Count the times the list is empty, or the rows are replaced, while it is read again.
    await app.evaluate(() => {
      const list = document.querySelector(".member-rows")!;
      const log = ((window as unknown as { rowLog: { empty: number; kept: Element | null } }).rowLog = { empty: 0, kept: null });
      log.kept = document.activeElement;
      new MutationObserver(() => {
        if (list.querySelectorAll(".member-item").length === 0) log.empty++;
      }).observe(list, { childList: true, subtree: true });
    });
    const next = [person("zzz", "Zzz"), ...crowd];
    await fake.answer(app, "list_room_people", next);
    await app.evaluate(() => {
      const f = (window as any).__fake;
      const room = f.rooms.find((r: any) => r.room_id === "!general:x");
      f.emit("room-list", [{ op: "set", index: 1, value: { ...room, member_count: 7 } }]);
      f.emit("room-list", [{ op: "set", index: 1, value: { ...room, member_count: 8 } }]);
    });
    await expect(panel(app).getByText("Members — 301")).toBeVisible();
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(before);
    await expect(panel(app).locator(".member-item", { hasText: targetName })).toBeFocused();
    const log = await app.evaluate(() => {
      const l = (window as unknown as { rowLog: { empty: number; kept: Element | null } }).rowLog;
      return { empty: l.empty, same: l.kept === document.activeElement };
    });
    expect(log).toEqual({ empty: 0, same: true });
  });

  test("shows an invite button only to those who may invite", async ({ app }) => {
    await openMembers(app, {
      room_permissions: { can_redact_others: true, can_pin: true, can_send: true, can_react: true, can_invite: false },
    });
    await expect(panel(app).getByRole("button", { name: "Close" })).toBeVisible();
    await expect(panel(app).getByRole("button", { name: "Invite people" })).toHaveCount(0);
    await fake.restore(app, "room_permissions");
    await app.getByTitle("Member list").click();
    await app.getByTitle("Member list").click();
    await panel(app).getByRole("button", { name: "Invite people" }).click();
    await expect(app.getByRole("dialog")).toBeVisible();
  });
});

test.describe("the menu of a person", () => {
  const standing = (over: Record<string, unknown> = {}) => ({
    rank: 0, can_kick: true, can_ban: true, can_unban: true, can_remove_messages: true,
    assignable_ranks: [-1, 0, 50, 100], ignored: false, membership: "joined", ...over,
  });
  test("has the same entries, in the same order, for a member, a moderator and an admin we can't act on", async ({ app }) => {
    await openMembers(app, {
      list_room_people: [person("alex", "Alex", 100), person("maya", "Maya", 50), person("sam", "Sam"), person("jules", "Jules", 100)],
    });
    await app.evaluate(() => {
      const base = { rank: 0, can_kick: true, can_ban: true, can_unban: true, can_remove_messages: true, assignable_ranks: [-1, 0, 50, 100], ignored: false, membership: "joined" };
      (window as any).__fake.answer("user_permissions", ({ userId }: { userId: string }) =>
        userId === "@sam:matrix.org"
          ? base
          : userId === "@maya:matrix.org"
            ? { ...base, rank: 50, assignable_ranks: [-1, 0, 50] }
            : userId === "@jules:matrix.org"
              ? { ...base, rank: 100, assignable_ranks: [], can_kick: false, can_ban: false, can_unban: false, can_remove_messages: false }
              : { ...base, rank: 100, assignable_ranks: [], can_kick: false, can_ban: false, can_unban: false, can_remove_messages: false },
      );
    });
    const head = ["View profile", "Send message", "Mention", "Edit alias", "Copy user ID", "Share profile", "Verify"];
    await rowOf(app, "Sam").click({ button: "right" });
    expect(await menuEntries(app)).toEqual([
      ...head, "Role", "Stop them writing here", "Silence their notifications",
      "Remove recent messages", "Remove from room", "Ban", "Ignore",
    ]);
    await app.keyboard.press("Escape");
    await rowOf(app, "Maya").click({ button: "right" });
    expect(await menuEntries(app)).toEqual([
      ...head, "Role", "Stop them writing here", "Silence their notifications",
      "Remove recent messages", "Remove from room", "Ban", "Ignore",
    ]);
    await app.getByRole("menuitem", { name: "Role", exact: true }).click();
    await expect(app.getByRole("menuitemcheckbox", { name: "Moderator" })).toBeVisible();
    await expect(app.getByRole("menuitemcheckbox", { name: "Admin" })).toHaveCount(0);
    await app.keyboard.press("Escape");
    await app.keyboard.press("Escape");
    await app.keyboard.press("Escape");
    await rowOf(app, "Jules").click({ button: "right" });
    expect(await menuEntries(app)).toEqual([...head, "Silence their notifications", "Ignore"]);
    await app.keyboard.press("Escape");
    // Ourselves: nothing to message, verify, or remove.
    await rowOf(app, "Alex").click({ button: "right" });
    expect(await menuEntries(app)).toEqual(["View profile", "Copy user ID", "Share profile"]);
  });

  test("the menu key opens it from the keyboard", async ({ app }) => {
    await openMembers(app);
    await rowOf(app, "Sam").focus();
    await app.keyboard.press("ContextMenu");
    await expect(app.getByRole("menuitem", { name: "Send message" })).toBeVisible();
  });

  test("from the keyboard alone: open the list, move through it, open a menu and come back to the row", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    const button = app.getByTitle("Member list");
    await button.focus();
    await app.keyboard.press("Enter");
    await expect(panel(app)).toBeVisible();
    // One tab stop for the rows: Tab lands on one, the arrows move to the next.
    await rowOf(app, "Alex").focus();
    await app.keyboard.press("ArrowDown");
    await expect(rows(app).nth(1)).toBeFocused();
    await app.keyboard.press("ContextMenu");
    await expect(app.getByRole("menuitem", { name: "Send message" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("menuitem", { name: "Send message" })).toHaveCount(0);
    await expect(rows(app).nth(1)).toBeFocused();
    await expect(panel(app)).toBeVisible();
  });

  test("asks before giving admin, and says what it can't take back", async ({ app }) => {
    await openMembers(app);
    await rowOf(app, "Sam").click({ button: "right" });
    await app.getByRole("menuitem", { name: "Role", exact: true }).click();
    await app.getByRole("menuitemcheckbox", { name: "Moderator" }).click();
    await expect.poll(() => fake.calls(app, "set_user_rank")).toEqual([{ roomId: "!general:x", userId: "@sam:matrix.org", rank: 50 }]);
    await expect(panel(app).locator(".member-heading")).toContainText(["Moderators · 2"]);

    await rowOf(app, "Jules").click({ button: "right" });
    await app.getByRole("menuitem", { name: "Role", exact: true }).click();
    await app.getByRole("menuitemcheckbox", { name: "Admin" }).click();
    const confirm = app.getByRole("dialog", { name: "Make admin" });
    await expect(confirm).toContainText("You won't be able to take this back");
    await expect(confirm).toContainText("Jules");
    await expect(confirm).toContainText("general");
    expect(await fake.calls(app, "set_user_rank")).toHaveLength(1);
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(await fake.calls(app, "set_user_rank")).toHaveLength(1);

    await rowOf(app, "Jules").click({ button: "right" });
    await app.getByRole("menuitem", { name: "Role", exact: true }).click();
    await app.getByRole("menuitemcheckbox", { name: "Admin" }).click();
    await app.getByRole("dialog", { name: "Make admin" }).getByRole("button", { name: "Make admin" }).click();
    await expect.poll(() => fake.calls(app, "set_user_rank")).toHaveLength(2);
    await expect(panel(app).locator(".member-heading")).toContainText(["Admins · 2"]);
  });

  test("removing someone asks first, names them and the room, then takes them out of the list", async ({ app }) => {
    await openMembers(app);
    await rowOf(app, "Priya").click({ button: "right" });
    await app.getByRole("menuitem", { name: "Remove from room" }).click();
    const confirm = app.getByRole("dialog", { name: "Remove from room" });
    await expect(confirm).toContainText("Priya");
    await expect(confirm).toContainText("general");
    expect(await fake.calls(app, "kick_user")).toHaveLength(0);
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(rowOf(app, "Priya")).toHaveCount(0);
    expect(await fake.calls(app, "kick_user")).toHaveLength(1);
  });

  test("cancels an invitation, not a membership", async ({ app }) => {
    await openMembers(app, {
      list_room_people: [person("alex", "Alex", 100), person("robin", "Robin", 0, "invited")],
      user_permissions: standing({ membership: "invited" }),
    });
    await rowOf(app, "Robin").click({ button: "right" });
    expect(await menuEntries(app)).toContain("Cancel invitation");
    expect(await menuEntries(app)).not.toContain("Remove from room");
    await app.getByRole("menuitem", { name: "Cancel invitation" }).click();
    const confirm = app.getByRole("dialog", { name: "Cancel invitation" });
    await expect(confirm).toContainText("Robin");
    await confirm.getByRole("button", { name: "Cancel invitation" }).click();
    await expect.poll(() => fake.calls(app, "cancel_invitation")).toEqual([{ roomId: "!general:x", userId: "@robin:matrix.org" }]);
    expect(await fake.calls(app, "kick_user")).toHaveLength(0);
  });

  test("removes recent messages after asking, and says what could be loaded", async ({ app }) => {
    await openMembers(app);
    await rowOf(app, "Sam").click({ button: "right" });
    await app.getByRole("menuitem", { name: "Remove recent messages" }).click();
    const confirm = app.getByRole("dialog", { name: "Remove recent messages" });
    await expect(confirm).toContainText("among the messages loaded here");
    expect(await fake.calls(app, "remove_recent_messages")).toHaveLength(0);
    await confirm.getByLabel(/How many/).fill("30");
    await confirm.getByRole("button", { name: "Remove messages" }).click();
    await expect(confirm).toContainText("2 messages removed.");
    expect(await fake.calls(app, "remove_recent_messages")).toEqual([{ roomId: "!general:x", userId: "@sam:matrix.org", limit: 30 }]);
  });
});

test.describe("banned people", () => {
  const troll = { user_id: "@troll:bad.org", display_name: "Troll", avatar: null, reason: "spam", banned_by: "@maya:matrix.org", banned_by_name: "Maya" };

  test("are listed in the panel with why and by whom, and can be unbanned after asking", async ({ app }) => {
    await openMembers(app, { list_banned: [troll] });
    await panel(app).getByRole("button", { name: "Banned (1)" }).click();
    await expect(panel(app)).toContainText("Troll");
    await expect(panel(app)).toContainText("@troll:bad.org");
    await expect(panel(app)).toContainText("Reason: spam");
    await expect(panel(app)).toContainText("Banned by Maya");
    await panel(app).getByRole("button", { name: "Unban Troll" }).click();
    const confirm = app.getByRole("dialog", { name: "Unban" });
    await expect(confirm).toContainText("Troll");
    await expect(confirm).toContainText("general");
    expect(await fake.calls(app, "unban_user")).toHaveLength(0);
    await fake.answer(app, "list_banned", []);
    await confirm.getByRole("button", { name: "Unban" }).click();
    await expect.poll(() => fake.calls(app, "unban_user")).toEqual([{ roomId: "!general:x", userId: "@troll:bad.org" }]);
    await expect(panel(app).getByText("Nobody is banned here.")).toBeVisible();
  });

  test("have a tab in the room settings", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await fake.answer(app, "list_banned", [troll]);
    await app.getByTitle("Room settings").click();
    const settings = app.getByRole("dialog", { name: "Room settings" });
    await settings.getByRole("button", { name: "Banned" }).click();
    await expect(settings.getByRole("heading", { name: "Banned", exact: true })).toBeVisible();
    await expect(app.getByText("Reason: spam")).toBeVisible();
    await expect(app.getByRole("button", { name: "Unban Troll" })).toBeVisible();
  });
});
