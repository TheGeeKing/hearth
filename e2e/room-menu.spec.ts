import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, pickRoom } from "./fixtures";

const root = (page: Page) => page.locator("body > .context-menu");
const entry = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const tick = (page: Page, name: string | RegExp) => page.getByRole("menuitemcheckbox", { name });
const row = (page: Page, name: string) => page.locator(".room-item", { hasText: name });
const space = (page: Page) => page.getByRole("button", { name: "Garden Club", exact: true });
const dms = (page: Page) => page.getByRole("button", { name: "Direct messages", exact: true }).click();
const dialog = (page: Page) => page.getByRole("dialog");
const labels = (page: Page) => root(page).locator(":scope > .context-menu-item .context-menu-label").allInnerTexts();

/** Change the room list, as the backend would. `null` takes the room away. */
const updateRoom = (page: Page, roomId: string, change: Record<string, unknown> | null) =>
  page.evaluate(([id, c]) => {
    const f = (window as any).__fake;
    const at = f.rooms.findIndex((r: any) => r.room_id === id);
    if (c) f.rooms[at] = { ...f.rooms[at], ...(c as object) };
    else f.rooms.splice(at, 1);
    f.emit("room-list", [{ op: "reset", values: f.rooms }]);
  }, [roomId, change] as const);

const INFO = { can_invite: true, can_edit_space: false, can_be_dm: false, verified: false, ignored: false, spaces: [{ room_id: "!garden:x", contains: true }] };

test.beforeEach(async ({ app }) => {
  await openApp(app);
  await openRoom(app, "Garden Club", "general");
});

test("right-clicking a room never changes which one is open, whatever is chosen", async ({ app }) => {
  for (const name of ["Mark as read", "Copy room link"]) {
    await row(app, "photos").click({ button: "right" });
    await entry(app, name).click();
  }
  await row(app, "photos").click({ button: "right" });
  await entry(app, "Add to space").click();
  await tick(app, "Garden Club").click();
  await expect(app.getByText("Removed from Garden Club")).toBeVisible();
  await row(app, "photos").click({ button: "right" });
  await entry(app, "Leave room").click();
  await dialog(app).getByRole("button", { name: "Leave" }).click();
  await expect(dialog(app)).toHaveCount(0);
  await updateRoom(app, "!photos:x", null);
  await expect(row(app, "photos")).toHaveCount(0);
  await expect(row(app, "general")).toHaveClass(/selected/);
  expect((await fake.calls(app, "open_room")).map((c) => c.roomId)).toEqual(["!general:x"]);
});

test.describe("a slow answer about what is allowed", () => {
  test("opens the menu anyway, and changes nothing in it when it comes", async ({ app }) => {
    await fake.hold(app, "room_menu_info");
    await row(app, "general").click({ button: "right" });
    await expect(root(app)).toBeVisible();
    const before = [await labels(app), await root(app).boundingBox()];
    expect(before[0]).toContain("Invite people");
    await entry(app, "Add to space").click();
    await expect(root(app).getByText("Loading…")).toBeVisible();
    await fake.answer(app, "room_menu_info", { ...INFO, can_invite: false });
    await fake.unhold(app, "room_menu_info");
    await expect(tick(app, "Garden Club")).toBeChecked();
    expect([await labels(app), await root(app).boundingBox()]).toEqual(before);
  });

  test("a click elsewhere meanwhile means no menu", async ({ app }) => {
    await fake.hold(app, "room_menu_info");
    await row(app, "general").evaluate((el) => {
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 100 }));
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await app.waitForTimeout(250);
    await expect(root(app)).toHaveCount(0);
  });
});

test("what isn't allowed isn't offered", async ({ app }) => {
  await fake.answer(app, "room_menu_info", { ...INFO, can_invite: false, spaces: [] });
  await row(app, "general").click({ button: "right" });
  await expect(entry(app, "Copy room link")).toBeVisible();
  await expect(entry(app, "Invite people")).toHaveCount(0);
  await expect(entry(app, "Add to space")).toHaveCount(0);
});

test.describe("a conversation", () => {
  test.beforeEach(async ({ app }) => {
    await dms(app);
    await row(app, "Maya").click({ button: "right" });
  });

  test("shows the profile beside its row", async ({ app }) => {
    await entry(app, "View profile").click();
    const card = app.getByRole("dialog", { name: "Profile of @maya:matrix.org" });
    const [a, b] = [(await card.boundingBox())!, (await row(app, "Maya").boundingBox())!];
    expect(a.x).toBeGreaterThanOrEqual(b.x + b.width);
    expect(a.x).toBeLessThan(b.x + b.width + 30);
  });

  test("gets an alias, which shows at once and keeps the note", async ({ app }) => {
    await app.keyboard.press("Escape");
    await app.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke("set_user_note", { userId: "@maya:matrix.org", alias: "", note: "likes mint" }));
    await row(app, "Maya").click({ button: "right" });
    await entry(app, "Edit alias").click();
    await expect(dialog(app).getByLabel("Alias")).toBeFocused();
    await app.keyboard.type("Big Sister");
    await app.keyboard.press("Enter");
    await expect(dialog(app)).toHaveCount(0);
    await expect(row(app, "Big Sister")).toBeVisible();
    expect((await fake.calls(app, "set_user_note")).at(-1)).toMatchObject({ userId: "@maya:matrix.org", alias: "Big Sister" });
  });

  test("ignoring asks first", async ({ app }) => {
    await entry(app, "Ignore").click();
    expect(await fake.calls(app, "set_user_ignored")).toEqual([]);
    await dialog(app).getByRole("button", { name: "Ignore" }).click();
    expect(await fake.calls(app, "set_user_ignored")).toEqual([{ userId: "@maya:matrix.org", ignored: true }]);
  });

  test("turns into a room, and says where it went", async ({ app }) => {
    await entry(app, "Turn into a room").click();
    await expect(app.getByText("Moved to your rooms")).toBeVisible();
    expect(await fake.calls(app, "set_room_direct")).toEqual([{ roomId: "!dm-maya:x", direct: false }]);
  });
});

test.describe("an invitation", () => {
  test.beforeEach(async ({ app }) => {
    await dms(app);
    await row(app, "Book club").click({ button: "right" });
  });

  test("is accepted, and opens", async ({ app }) => {
    await entry(app, "Accept").click();
    await updateRoom(app, "!invited:x", { is_invite: false, is_dm: true });
    await expect(app.getByPlaceholder(/Message .*Book club/)).toBeVisible();
    expect(await fake.calls(app, "accept_invite")).toEqual([{ roomId: "!invited:x" }]);
  });

  test("a refusal shows why", async ({ app }) => {
    await fake.fail(app, "decline_invite", "server unreachable");
    await entry(app, "Decline").click();
    await expect(app.getByRole("alert")).toContainText("Could not decline the invitation: server unreachable");
  });

  test("declining and ignoring asks first, names who, and a retry does only what is left", async ({ app }) => {
    await fake.fail(app, "set_user_ignored", "try later");
    await entry(app, "Decline and ignore sender").click();
    await expect(dialog(app)).toContainText("Everything Maya (@maya:matrix.org) sends will be hidden");
    expect(await fake.calls(app, "decline_invite")).toEqual([]);
    const go = dialog(app).getByRole("button", { name: "Decline and ignore" });
    await go.click();
    await expect(dialog(app)).toContainText("try later");
    await updateRoom(app, "!invited:x", null);
    await fake.restore(app, "set_user_ignored");
    await go.click();
    await expect(dialog(app)).toHaveCount(0);
    expect(await fake.calls(app, "decline_invite")).toHaveLength(1);
    expect((await fake.calls(app, "set_user_ignored")).at(-1)).toEqual({ userId: "@maya:matrix.org", ignored: true });
  });
});

test.describe("a space", () => {
  test("marks its unread rooms as read", async ({ app }) => {
    await space(app).click({ button: "right" });
    await entry(app, "Mark all as read").click();
    expect(await fake.calls(app, "set_room_unread")).toEqual([{ roomId: "!photos:x", unread: false }]);
  });

  test("left while on screen, the open room stays, in the rooms", async ({ app }) => {
    await space(app).click({ button: "right" });
    await entry(app, "Leave space").click();
    await dialog(app).getByRole("button", { name: "Leave space", exact: true }).click();
    await updateRoom(app, "!garden:x", null);
    await expect(app.getByRole("heading", { name: "Rooms", exact: true })).toBeVisible();
    await expect(row(app, "general")).toHaveClass(/selected/);
    // A space is left with its own command, which can also leave its rooms: none here.
    expect(await fake.calls(app, "leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: [] }]);
  });
});

test.describe("leaving", () => {
  test("warns the last admin, and waits for that answer", async ({ app }) => {
    await fake.answer(app, "leave_info", { last_admin: true });
    await fake.hold(app, "leave_info");
    await row(app, "general").click({ button: "right" });
    await entry(app, "Leave room").click();
    await expect(dialog(app).getByRole("button", { name: "Leave" })).toBeDisabled();
    await fake.unhold(app, "leave_info");
    await expect(dialog(app).getByRole("alert")).toContainText("You are the only admin here");
    await dialog(app).getByRole("button", { name: "Leave anyway" }).click();
    expect(await fake.calls(app, "leave_room")).toEqual([{ roomId: "!general:x" }]);
  });

  test("the last of the list moves to the one above, even if the list changed first", async ({ app }) => {
    await pickRoom(app, "photos");
    await fake.hold(app, "leave_room");
    await row(app, "photos").click({ button: "right" });
    await entry(app, "Leave room").click();
    await dialog(app).getByRole("button", { name: "Leave" }).click();
    await updateRoom(app, "!photos:x", null);
    await fake.unhold(app, "leave_room");
    await expect(row(app, "general")).toHaveClass(/selected/);
  });

  test("with nothing left to show, the view is empty", async ({ app }) => {
    await dms(app);
    await row(app, "Maya").click({ button: "right" });
    await entry(app, "Leave conversation").click();
    await dialog(app).getByRole("button", { name: "Leave" }).click();
    await expect(app.getByText("Pick a conversation on the left.")).toBeVisible();
  });
});

test("the header has no leave button, and every kind can still be left from a menu", async ({ app }) => {
  const header = app.locator("section.timeline header.timeline-header");
  await expect(header.getByRole("heading", { name: "general" })).toBeVisible();
  await expect(header.getByTitle(/^Leave/)).toHaveCount(0);
  await header.locator(".header-title").click({ button: "right" });
  await expect(entry(app, "Leave room")).toBeVisible();
  await app.keyboard.press("Escape");
  await dms(app);
  await row(app, "Maya").focus();
  await app.keyboard.press("Shift+F10");
  await expect(entry(app, "Leave conversation")).toBeVisible();
  await app.keyboard.press("Escape");
  await space(app).focus();
  await app.keyboard.press("Shift+F10");
  await expect(entry(app, "Leave space")).toBeVisible();
});

test("the empty part of the list offers new conversations and the order", async ({ app }) => {
  await app.locator(".room-list").click({ button: "right", position: { x: 100, y: 500 } });
  expect(await labels(app)).toEqual(["New chat", "New room", "Explore public rooms", "Sort"]);
  await entry(app, "Sort").click();
  await expect(tick(app, "Latest activity")).toBeChecked();
  await tick(app, "A–Z").click();
  await app.locator(".room-list").click({ button: "right", position: { x: 100, y: 500 } });
  await entry(app, "New chat").click();
  await expect(app.getByRole("dialog", { name: "Start a chat" })).toBeVisible();
});
