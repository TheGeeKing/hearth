import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake } from "./fixtures";

const dialog = (page: Page) => page.getByRole("dialog", { name: "Room settings" });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==", "base64");

async function openSettings(page: Page, tab?: string) {
  await openRoom(page, "Garden Club", "general");
  await page.getByTitle("Room settings").click();
  const dlg = dialog(page);
  if (tab) await dlg.getByRole("button", { name: tab }).click();
  return dlg;
}

const REQUIREMENTS = { send_messages: 0, invite: 0, kick: 50, ban: 50, delete_messages: 50, room_name: 50, room_avatar: 50, room_topic: 50, other_settings: 100, space_rooms: 50 };

test.describe("what each rank may do", () => {
  test("a change is sent as that one level of that one action", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Roles & permissions");
    await dlg.getByLabel("Invite people").selectOption("50");
    await expect.poll(() => fake.calls(app, "update_room_permissions")).toEqual([{ roomId: "!general:x", change: { invite: 50 } }]);
  });

  test("a refused change puts back the old level and says why", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Roles & permissions");
    await fake.fail(app, "update_room_permissions", "Not allowed to change this");
    await dlg.getByLabel("Invite people").selectOption("50");
    await expect(dlg.getByText("Not allowed to change this")).toBeVisible();
    await expect(dlg.getByLabel("Invite people")).toHaveValue("0");
  });

  test("ranks above our own are not offered, but one the room already uses stays", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_requirements", { ...REQUIREMENTS, can_edit: true, my_level: 50 });
    const dlg = await openSettings(app, "Roles & permissions");
    await expect(dlg.getByLabel("Invite people").locator("option")).toHaveText(["Everyone", "Moderators"]);
    await expect(dlg.getByLabel("Change other settings").locator("option")).toHaveText(["Everyone", "Moderators", "Admins"]);
    await expect(dlg.getByLabel("Change other settings")).toHaveValue("100");
  });

  test("without the right to change them, every level is shown and disabled", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_requirements", { ...REQUIREMENTS, can_edit: false, my_level: 0 });
    const dlg = await openSettings(app, "Roles & permissions");
    const levels = dlg.locator(".room-permissions select");
    await expect(levels).toHaveCount(9);
    for (const level of await levels.all()) await expect(level).toBeDisabled();
    await expect(dlg.getByText("Only people who may change permissions can edit this.")).toBeVisible();
    expect(await fake.calls(app, "update_room_permissions")).toEqual([]);
  });
});

test.describe("people with a rank", () => {
  test("a refused change leaves the old rank and says why", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Roles & permissions");
    await fake.fail(app, "set_member_rank", "You cannot change this rank");
    const maya = dlg.getByRole("combobox", { name: "Rank of Maya" });
    await maya.selectOption("Member");
    await expect(dlg.getByText("You cannot change this rank")).toBeVisible();
    await expect(maya).toHaveValue("50");
    expect(await fake.calls(app, "set_member_rank")).toEqual([{ roomId: "!general:x", userId: "@maya:matrix.org", rank: 0 }]);
  });

  test("the creator's rank is fixed", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "ranked_members", [
      { user_id: "@alex:matrix.org", display_name: "Alex", avatar: null, rank: null, assignable_ranks: [], is_gone: false },
    ]);
    const dlg = await openSettings(app, "Roles & permissions");
    await expect(dlg.locator(".ranked")).toContainText("Creator");
    await expect(dlg.getByRole("combobox", { name: /Rank of/ })).toHaveCount(0);
  });
});

test.describe("banned people in the settings", () => {
  const troll = { user_id: "@troll:bad.org", display_name: "Troll", avatar: null, reason: "spam", banned_by: "@maya:matrix.org", banned_by_name: "Maya" };

  test("can be unbanned by someone who may", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "list_banned", [troll]);
    const dlg = await openSettings(app, "Banned");
    await expect(dlg.getByText("Reason: spam")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Unban Troll" })).toBeVisible();
  });

  test("without that right there is no Unban", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "list_banned", [troll]);
    await fake.answer(app, "user_permissions", { rank: 0, can_kick: false, can_ban: false, can_unban: false, can_remove_messages: false, assignable_ranks: [], ignored: false, membership: "banned" });
    const dlg = await openSettings(app, "Banned");
    await expect(dlg.getByText("Reason: spam")).toBeVisible();
    await expect(dlg.getByRole("button", { name: /Unban/ })).toHaveCount(0);
  });
});

test.describe("the room picture", () => {
  const picker = (page: Page) => dialog(page).locator("input[type=file]");
  const shown = (page: Page) => dialog(page).locator(".room-settings-picture img");

  test("a file that is not an image is refused and sent nowhere", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await picker(app).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await expect(dialog(app).getByText("Pick an image file.")).toBeVisible();
    expect(await fake.calls(app, "set_room_avatar")).toEqual([]);
  });

  test("a picked image is sent for this room and shown", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await picker(app).setInputFiles({ name: "room.png", mimeType: "image/png", buffer: PNG });
    await expect(shown(app)).toHaveCount(1);
    expect(await fake.callHeaders(app, "set_room_avatar")).toEqual([{ "x-room-id": "!general:x", "x-mime": "image/png" }]);
    // Raw on desktop: base64 is for Android only.
    expect(await fake.calls(app, "set_room_avatar")).toEqual([{ bytes: PNG.length }]);
  });

  test("a refused picture leaves the old one and says why", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await picker(app).setInputFiles({ name: "room.png", mimeType: "image/png", buffer: PNG });
    await expect(shown(app)).toHaveCount(1);
    await fake.fail(app, "set_room_avatar", "The picture is too big");
    await picker(app).setInputFiles({ name: "other.png", mimeType: "image/png", buffer: PNG });
    await expect(dialog(app).getByText("The picture is too big")).toBeVisible();
    await expect(shown(app)).toHaveCount(1);
    await expect(dialog(app).locator(".room-settings-picture").getByRole("button", { name: "Remove" })).toBeVisible();
  });
});
