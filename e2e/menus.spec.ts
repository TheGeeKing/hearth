import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake } from "./fixtures";

const root = (page: Page) => page.locator("body > .context-menu");
const entry = (page: Page, name: string | RegExp) => page.getByRole("menuitem", { name });
const tick = (page: Page, name: string | RegExp) => page.getByRole("menuitemcheckbox", { name });
const general = (page: Page) => page.locator(".room-item", { hasText: "general" });

test.beforeEach(async ({ app }) => {
  await openApp(app);
  await openRoom(app, "Garden Club", "general");
});

test.describe("menus by keyboard", () => {
  for (const key of ["Shift+F10", "ContextMenu"]) {
    test(`${key} opens the menu under the room, on its first entry, and Escape goes back to it`, async ({ app }) => {
      await general(app).focus();
      await app.keyboard.press(key);
      await expect(entry(app, "Mark as unread")).toBeFocused();
      const [menu, room] = [(await root(app).boundingBox())!, (await general(app).boundingBox())!];
      expect(menu.y).toBeGreaterThanOrEqual(room.y + room.height - 1);
      await app.keyboard.press("Escape");
      await expect(root(app)).toHaveCount(0);
      await expect(general(app)).toBeFocused();
    });
  }

  test("arrows, Home, End and typed letters move, and wrap around", async ({ app }) => {
    await general(app).focus();
    await app.keyboard.press("Shift+F10");
    await expect(entry(app, "Mark as unread")).toBeFocused();
    await app.keyboard.press("ArrowDown");
    await expect(tick(app, "Favourite")).toBeFocused();
    await app.keyboard.press("End");
    await expect(entry(app, "Leave room")).toBeFocused();
    await app.keyboard.press("ArrowDown");
    await expect(entry(app, "Mark as unread")).toBeFocused();
    await app.keyboard.press("ArrowUp");
    await expect(entry(app, "Leave room")).toBeFocused();
    await app.keyboard.press("Home");
    await app.keyboard.type("not");
    await expect(entry(app, "Notifications")).toBeFocused();
  });

  test("right opens a submenu, left closes it, Enter chooses", async ({ app }) => {
    await fake.answer(app, "set_room_push_mode", { custom: "mentions", effective: "mentions" });
    await general(app).focus();
    await app.keyboard.press("Shift+F10");
    await app.keyboard.type("not");
    await app.keyboard.press("ArrowRight");
    await expect(tick(app, /Account default/)).toBeFocused();
    await expect(tick(app, /Account default/)).toBeChecked();
    await app.keyboard.press("ArrowLeft");
    await expect(root(app).locator(".context-menu-submenu")).toHaveCount(0);
    await expect(entry(app, "Notifications")).toBeFocused();
    await app.keyboard.press("Enter");
    await expect(tick(app, /Account default/)).toBeFocused();
    await app.keyboard.type("men");
    await app.keyboard.press("Enter");
    await expect(root(app)).toHaveCount(0);
    await expect(general(app)).toBeFocused();
    expect(await fake.calls(app, "set_room_push_mode")).toEqual([{ roomId: "!general:x", mode: "mentions" }]);
  });

  test("the keyboard waits with a submenu that is still loading", async ({ app }) => {
    await fake.hold(app, "room_push_mode");
    await general(app).focus();
    await app.keyboard.press("Shift+F10");
    await app.keyboard.type("not");
    await app.keyboard.press("ArrowRight");
    await expect(root(app).getByText("Loading…")).toBeVisible();
    await fake.unhold(app, "room_push_mode");
    await expect(tick(app, /Account default/)).toBeFocused();
  });

  test("Tab leaves the menu for what follows the room", async ({ app }) => {
    await general(app).focus();
    await app.keyboard.press("Shift+F10");
    await expect(entry(app, "Mark as unread")).toBeFocused();
    await app.keyboard.press("Tab");
    await expect(root(app)).toHaveCount(0);
    await expect(app.locator(".room-item", { hasText: "photos" })).toBeFocused();
  });

  test("a button that drops a menu down puts the keyboard in it", async ({ app }) => {
    await app.getByTitle("Sort rooms").focus();
    await app.keyboard.press("Enter");
    await expect(tick(app, "Latest activity")).toBeFocused();
    await expect(tick(app, "Latest activity")).toBeChecked();
    await app.keyboard.press("Escape");
    await expect(app.getByTitle("Sort rooms")).toBeFocused();
  });
});

test.describe("menus by mouse", () => {
  test("a submenu opens on hover beside its entry, and closes on another one", async ({ app }) => {
    await general(app).click({ button: "right" });
    await entry(app, "Notifications").hover();
    const sub = root(app).locator(".context-menu-submenu").first();
    await expect(sub).toBeVisible();
    const [menu, beside] = [(await root(app).boundingBox())!, (await sub.boundingBox())!];
    expect(beside.x).toBeGreaterThanOrEqual(menu.x + menu.width - 10);
    // The way to a choice goes out of the first menu, and does not close it.
    await entry(app, "Mute for…").hover();
    await entry(app, "For 1 hour").hover();
    await app.waitForTimeout(300);
    await expect(entry(app, "For 1 hour")).toBeFocused();
    await tick(app, "Favourite").hover();
    await expect(sub).toHaveCount(0);
  });

  test("a submenu goes to the other side at the edge of the window, and stays inside", async ({ app }) => {
    await app.setViewportSize({ width: 900, height: 600 });
    // By its position only: the menu of a room opened near the right edge.
    await general(app).evaluate((el) =>
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 890, clientY: 590 })),
    );
    await entry(app, "Notifications").click();
    await expect(entry(app, "Mute for…")).toBeVisible();
    const [menu, sub] = [
      (await root(app).boundingBox())!,
      (await root(app).locator(".context-menu-submenu").boundingBox())!,
    ];
    expect(menu.x + menu.width).toBeLessThanOrEqual(900);
    expect(sub.x + sub.width).toBeLessThanOrEqual(menu.x + 10);
    expect(sub.x).toBeGreaterThanOrEqual(0);
    expect(sub.y + sub.height).toBeLessThanOrEqual(600);
  });

  test("a text field keeps the menu of the webview", async ({ app }) => {
    const prevented = await app.getByPlaceholder("Message #general").evaluate((el) =>
      !el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })),
    );
    expect(prevented).toBe(false);
    await expect(root(app)).toHaveCount(0);
  });
});

test.describe("what a menu action says", () => {
  test("a failure shows why, until it is dismissed", async ({ app }) => {
    await fake.fail(app, "set_room_tag", "server unreachable");
    await general(app).click({ button: "right" });
    await tick(app, "Favourite").click();
    const alert = app.getByRole("alert");
    await expect(alert).toContainText("Could not change the favourites: server unreachable");
    await alert.getByRole("button", { name: "Dismiss" }).click();
    await expect(alert).toHaveCount(0);
  });

  test("a mute the backend refuses is undone", async ({ app }) => {
    await fake.fail(app, "set_room_mute", "disk full");
    await general(app).click({ button: "right" });
    await entry(app, "Notifications").click();
    await entry(app, "Mute for…").click();
    await entry(app, "For 1 hour").click();
    await expect(app.getByRole("alert")).toContainText("Could not mute: disk full");
    await expect(general(app)).not.toHaveClass(/muted/);
  });

  test("choices that cannot load say so in the submenu", async ({ app }) => {
    await fake.fail(app, "room_push_mode", "no rules");
    await general(app).click({ button: "right" });
    await entry(app, "Notifications").click();
    await expect(root(app).getByText("Could not load: no rules")).toBeVisible();
  });
});

test.describe("windows opened from a menu", () => {
  test("the settings of a space leave the open room alone, and give the keyboard back", async ({ app }) => {
    const space = app.getByRole("button", { name: "Garden Club", exact: true });
    await space.click({ button: "right" });
    await entry(app, "Space settings").click();
    await expect(app.getByRole("dialog", { name: "Space settings" })).toBeVisible();
    expect((await fake.calls(app, "room_settings")).map((c) => c.roomId)).toEqual(["!garden:x"]);
    await app.keyboard.press("Escape");
    await expect(app.getByRole("dialog")).toHaveCount(0);
    await expect(space).toBeFocused();
    expect((await fake.open(app)).room).toBe("!general:x");
  });
});

test("an alias changes the letters in the list, the rail and the messages at once", async ({ app }) => {
  await app.evaluate(() => {
    const f = (window as any).__fake;
    f.emit("room-list", [{ op: "reset", values: f.rooms.map((r: any) => (r.is_dm ? { ...r, unread_notifications: 1 } : r)) }]);
  });
  await app.getByRole("button", { name: "Direct messages", exact: true }).click();
  await app.locator(".room-item", { hasText: "Maya" }).click();
  await app.locator(".message .sender", { hasText: "Maya" }).click();
  const card = app.getByRole("dialog", { name: "Profile of @maya:matrix.org" });
  await card.getByLabel(/Alias/).fill("Big Sister");
  await card.getByLabel(/Alias/).press("Enter");
  const seen = [
    card.locator(".avatar"),
    app.locator(".room-item", { hasText: "Big Sister" }).locator(".avatar"),
    app.locator(".rail-dm .avatar"),
    app.locator(".message .avatar").first(),
  ];
  const colours = new Set<string>();
  for (const avatar of seen) {
    await expect(avatar).toHaveText("BS");
    colours.add(await avatar.evaluate((el) => getComputedStyle(el).backgroundColor));
  }
  expect(colours.size).toBe(1);
});
