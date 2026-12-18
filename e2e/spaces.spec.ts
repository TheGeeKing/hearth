import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, pickRoom } from "./fixtures";

const rowOf = (page: Page, name: string) => page.locator(".space-room", { hasText: name });
const home = (page: Page) => page.locator(".space-home");
const sidebarRooms = (page: Page) => page.locator(".sidebar .room-item .room-name");

const child = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  room_id: id, name, topic: null, avatar: null, members: 3, is_space: false, children_count: 0,
  suggested: false, state: null, access: "open", ...extra,
});

/** Make the list have a sub-space inside the Garden Club, and the rooms it lists. */
const withSub = (page: Page) =>
  page.evaluate(() => {
    const f = (window as any).__fake;
    const base = f.rooms[0];
    f.rooms.push(
      { ...base, room_id: "!beds:x", name: "Beds", children: ["!roses:x"], last_activity: Date.now() },
      { ...base, room_id: "!roses:x", name: "roses", is_space: false, children: [], last_activity: Date.now() },
    );
    f.rooms[0] = { ...base, children: [...base.children, "!beds:x"] };
    f.emit("room-list", [{ op: "reset", values: f.rooms }]);
  });

test.describe("the home of a space", () => {
  test("opens from the name at the top of the sidebar and lists what is not joined yet", async ({ app }) => {
    await openApp(app);
    await fake.setSpaceHome(app, "!garden:x", [[child("!general:x", "general", { state: "joined" }), child("!bees:x", "Bees")]]);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    await expect(app.getByText("Pick a conversation on the left.")).toHaveCount(0);
    await expect(home(app).getByRole("heading", { name: "Garden Club" })).toBeVisible();
    await expect(rowOf(app, "Bees").getByRole("button", { name: "Join" })).toBeVisible();
    await expect(rowOf(app, "general").getByRole("button", { name: "Open" })).toBeVisible();
  });

  test("joins from the row, and the list keeps its scroll", async ({ app }) => {
    await openApp(app);
    const many = Array.from({ length: 40 }, (_, i) => child(`!r${i}:x`, `Room ${String(i).padStart(2, "0")}`));
    await fake.setSpaceHome(app, "!garden:x", [many]);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    const last = rowOf(app, "Room 39");
    await last.scrollIntoViewIfNeeded();
    const scroll = () => app.locator(".space-home-list").evaluate((el) => el.scrollTop);
    const before = await scroll();
    expect(before).toBeGreaterThan(0);
    await last.getByRole("button", { name: "Join" }).click();
    await expect(last.getByRole("button", { name: "Open" })).toBeVisible();
    expect(await scroll()).toBe(before);
    expect(await fake.calls(app, "join_space_child")).toEqual([{ spaceId: "!garden:x", roomId: "!r39:x" }]);
  });

  test("stays as it is when the space gets an update", async ({ app }) => {
    await openApp(app);
    await fake.setSpaceHome(app, "!garden:x", [[child("!a:x", "Alpha")]]);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    await expect(rowOf(app, "Alpha")).toBeVisible();
    await app.getByLabel("Search the rooms of this space").fill("alp");
    const loads = (await fake.calls(app, "space_home")).length;
    await app.evaluate(() => {
      const f = (window as any).__fake;
      f.emit("room-list", [{ op: "set", index: 0, value: { ...f.rooms[0], topic: "Fresh topic" } }]);
    });
    await expect(home(app).getByText("Fresh topic")).toBeVisible();
    await expect(app.getByLabel("Search the rooms of this space")).toHaveValue("alp");
    expect(await fake.calls(app, "space_home")).toHaveLength(loads);
  });

  test("loads more pages on request", async ({ app }) => {
    await openApp(app);
    await fake.setSpaceHome(app, "!garden:x", [[child("!a:x", "Alpha")], [child("!b:x", "Beta")]]);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    await expect(rowOf(app, "Alpha")).toBeVisible();
    await expect(rowOf(app, "Beta")).toHaveCount(0);
    await app.getByRole("button", { name: "Load more" }).click();
    await expect(rowOf(app, "Beta")).toBeVisible();
    await expect(app.getByRole("button", { name: "Load more" })).toHaveCount(0);
  });

  test("a space accepted from its invitation lands on its home", async ({ app }) => {
    await openApp(app);
    await app.evaluate(() => {
      const f = (window as any).__fake;
      f.rooms.push({ ...f.rooms[0], room_id: "!inv-space:x", name: "Allotments", is_space: true, is_invite: true, children: [] });
      f.emit("room-list", [{ op: "reset", values: f.rooms }]);
    });
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await pickRoom(app, "Allotments");
    await fake.setSpaceHome(app, "!inv-space:x", [[child("!x:x", "Compost")]]);
    await app.getByRole("button", { name: "Accept" }).click();
    await app.evaluate(() => {
      const f = (window as any).__fake;
      const at = f.rooms.findIndex((r: any) => r.room_id === "!inv-space:x");
      f.rooms[at] = { ...f.rooms[at], is_invite: false };
      f.emit("room-list", [{ op: "reset", values: f.rooms }]);
    });
    await expect(home(app).getByRole("heading", { name: "Allotments" })).toBeVisible();
    await expect(rowOf(app, "Compost")).toBeVisible();
  });
});

test.describe("sub-spaces in the sidebar", () => {
  test("fold, and stay folded after a reload", async ({ app }) => {
    await openApp(app);
    await withSub(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    await expect(sidebarRooms(app).filter({ hasText: "roses" })).toHaveCount(1);
    await app.getByRole("button", { name: "Fold Beds" }).click();
    await expect(sidebarRooms(app).filter({ hasText: "roses" })).toHaveCount(0);
    await expect(app.getByRole("button", { name: "Unfold Beds" })).toHaveAttribute("aria-expanded", "false");
    await app.reload();
    await expect(app.getByRole("button", { name: "Garden Club" }).first()).toBeVisible();
    await withSub(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    await expect(app.getByRole("button", { name: "Unfold Beds" })).toBeVisible();
    await expect(sidebarRooms(app).filter({ hasText: "roses" })).toHaveCount(0);
  });

  test("fold and unfold with the keyboard, which stays on the same button", async ({ app }) => {
    await openApp(app);
    await withSub(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    const chevron = (name: string) => app.getByRole("button", { name });
    await chevron("Fold Beds").focus();
    await app.keyboard.press("Space");
    await expect(sidebarRooms(app).filter({ hasText: "roses" })).toHaveCount(0);
    await expect(chevron("Unfold Beds")).toBeFocused();
    await app.keyboard.press("Enter");
    await expect(sidebarRooms(app).filter({ hasText: "roses" })).toHaveCount(1);
    await expect(chevron("Fold Beds")).toBeFocused();
    // The name next to it opens the space home, also from the keyboard.
    await app.keyboard.press("Tab");
    await app.keyboard.press("Enter");
    await expect(home(app).getByRole("heading", { name: "Beds" })).toBeVisible();
  });

  test("the rooms are drawn in the order the list gives them", async ({ app }) => {
    await openApp(app);
    await withSub(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    const drawn = await sidebarRooms(app).allTextContents();
    expect(drawn.map((s) => s.trim())).toEqual(["general", "photos", "roses"]);
  });
});

test.describe("the menu of a space", () => {
  const menu = (page: Page) => page.getByRole("menu").first();
  const labels = (page: Page) => menu(page).getByRole("menuitem").allTextContents();

  test("has Space home first, and Add only for who may change the space", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click({ button: "right" });
    expect((await labels(app)).map((l) => l.trim())).toEqual(
      expect.arrayContaining(["Space home", "Add", "Space settings", "Leave space"]),
    );
    expect((await labels(app))[0].trim()).toBe("Space home");
    await app.keyboard.press("Escape");
    await fake.answer(app, "room_menu_info", {
      can_invite: true, can_edit_space: false, can_be_dm: false, verified: false, ignored: false, spaces: [],
    });
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click({ button: "right" });
    await expect(menu(app).getByRole("menuitem", { name: "Add" })).toHaveCount(0);
    await expect(menu(app).getByRole("menuitem", { name: "Space home" })).toBeVisible();
  });
});

test.describe("creating", () => {
  test("a room in a space sends the space and the access", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).first().click();
    await app.locator(".sidebar").getByTitle("Create a room").click();
    const dialog = app.getByRole("dialog");
    await dialog.getByLabel("Room name").fill("Seeds");
    await expect(dialog.getByRole("radio", { name: /Members of Garden Club/ })).toBeChecked();
    await dialog.getByRole("button", { name: "Create room" }).click();
    expect(await fake.calls(app, "create_room")).toEqual([
      expect.objectContaining({
        name: "Seeds",
        placement: { space_id: "!garden:x", access: "space", address: null, ask_to_join: false },
      }),
    ]);
  });

  test("a video room is asked for as one", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Create a room or a space" }).click();
    await app.getByRole("menuitem", { name: "New video room" }).click();
    const dialog = app.getByRole("dialog");
    await dialog.getByLabel("Room name").fill("Hangout");
    await dialog.getByRole("button", { name: "Create video room" }).click();
    expect(await fake.calls(app, "create_room")).toEqual([expect.objectContaining({ name: "Hangout", video: true })]);
  });

  test("a space asks for rooms, then opens its home", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Create a room or a space" }).click();
    await app.getByRole("menuitem", { name: "New space" }).click();
    const dialog = app.getByRole("dialog");
    await dialog.getByLabel("Space name").fill("Allotments");
    await dialog.getByRole("button", { name: "Create space" }).click();
    await dialog.getByLabel(/lonely/).check();
    await dialog.getByRole("button", { name: "Add 1 room" }).click();
    expect(await fake.calls(app, "create_space")).toEqual([
      { name: "Allotments", topic: null, public: false, parentId: null },
    ]);
    expect(await fake.calls(app, "set_space_child")).toEqual([{ spaceId: "!newspace:x", roomId: "!lonely:x", inside: true }]);
  });
});

test.describe("leaving a space", () => {
  const PREVIEW = {
    rooms: [
      { room_id: "!general:x", name: "general", avatar: null, is_space: false, is_dm: false, last_owner: false },
      { room_id: "!photos:x", name: "photos", avatar: null, is_space: false, is_dm: false, last_owner: true },
    ],
    space_last_owner: false,
  };
  const leave = async (page: Page) => {
    await fake.answer(page, "leave_space_preview", PREVIEW);
    await page.getByRole("button", { name: "Garden Club", exact: true }).first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Leave space" }).click();
  };

  test("keeps its rooms by default", async ({ app }) => {
    await openApp(app);
    await leave(app);
    await app.getByRole("dialog").getByRole("button", { name: "Leave space", exact: true }).click();
    expect(await fake.calls(app, "leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: [] }]);
  });

  test("leaves all its rooms except the one where we are the only admin", async ({ app }) => {
    await openApp(app);
    await leave(app);
    const dialog = app.getByRole("dialog");
    await dialog.getByRole("radio", { name: /Leave all its rooms/ }).click();
    await dialog.getByRole("button", { name: "Leave space and 1 room" }).click();
    expect(await fake.calls(app, "leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: ["!general:x"] }]);
  });

  test("leaves the rooms that were chosen", async ({ app }) => {
    await openApp(app);
    await leave(app);
    const dialog = app.getByRole("dialog");
    await dialog.getByRole("radio", { name: /Choose/ }).click();
    await dialog.getByLabel(/photos/).check();
    await dialog.getByRole("button", { name: "Leave space and 1 room" }).click();
    expect(await fake.calls(app, "leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: ["!photos:x"] }]);
  });
});

test("opening a room still works from the space", async ({ app }) => {
  await openApp(app);
  await openRoom(app, "Garden Club", "general");
});
