import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, pickRoom } from "./fixtures";

const box = (page: Page, room = "general") => page.getByPlaceholder(`Message #${room}`);
const switcher = (page: Page) => page.getByRole("dialog", { name: "Go to" });
const options = (page: Page) => switcher(page).getByRole("option");
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true }).first();

test.describe("the quick switcher", () => {
  test("Ctrl+K opens it, a few letters find a room, Enter opens it, Ctrl+K closes it", async ({ app }) => {
    await openApp(app);
    await app.keyboard.press("Control+k");
    await expect(switcher(app)).toBeVisible();
    await app.keyboard.type("gen");
    await expect(options(app).first()).toContainText("general");
    await app.keyboard.press("Enter");
    await expect(switcher(app)).toHaveCount(0);
    await expect(heading(app, "general")).toBeVisible();
    await app.keyboard.press("Control+k");
    await expect(switcher(app)).toBeVisible();
    await app.keyboard.press("Control+k");
    await expect(switcher(app)).toHaveCount(0);
  });

  test("forgives accents, case and one typo", async ({ app }) => {
    await openApp(app);
    await app.keyboard.press("Control+k");
    await app.keyboard.type("GENREAL");
    await expect(options(app).first()).toContainText("general");
    await app.keyboard.press("Control+a");
    await app.keyboard.type("mâya");
    await expect(options(app).first()).toContainText("Maya");
  });

  test("lists the room opened before this one first", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await pickRoom(app, "photos");
    await expect(heading(app, "photos")).toBeVisible();
    await app.keyboard.press("Control+k");
    await expect(options(app).first()).toContainText("general");
    await expect(options(app).first()).not.toContainText("photos");
  });

  test("has the semantics of a combobox, and the arrows move through the options", async ({ app }) => {
    await openApp(app);
    await app.keyboard.press("Control+k");
    const input = switcher(app).getByRole("combobox");
    await expect(input).toBeFocused();
    const first = options(app).nth(0);
    await expect(first).toHaveAttribute("aria-selected", "true");
    await expect(input).toHaveAttribute("aria-activedescendant", (await first.getAttribute("id")) ?? "");
    await app.keyboard.press("ArrowDown");
    await expect(options(app).nth(1)).toHaveAttribute("aria-selected", "true");
    await app.keyboard.press("ArrowUp");
    await expect(first).toHaveAttribute("aria-selected", "true");
  });

  test("Escape closes it and gives the keyboard back", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).click();
    await app.keyboard.press("Control+k");
    await app.keyboard.press("Escape");
    await expect(switcher(app)).toHaveCount(0);
    await expect(box(app)).toBeFocused();
  });

  test("a space opens its home view", async ({ app }) => {
    await openApp(app);
    await app.keyboard.press("Control+k");
    await app.keyboard.type("garden");
    await app.keyboard.press("Enter");
    await expect(app.getByRole("button", { name: "Garden Club", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test("an invitation opens its invitation", async ({ app }) => {
    await openApp(app);
    await app.keyboard.press("Control+k");
    await app.keyboard.type("book");
    await expect(options(app).first()).toContainText("Invitation");
    await app.keyboard.press("Enter");
    await expect(app.getByRole("button", { name: "Accept" })).toBeVisible();
  });

  test("offers to search messages, find people and explore rooms with what was typed", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "search_public_rooms", { rooms: [], next_batch: null });
    await openRoom(app, "Garden Club", "general");
    await app.keyboard.press("Control+k");
    await app.keyboard.type("tomato");
    await expect(options(app).filter({ hasText: "Search messages for “tomato”" })).toHaveCount(1);
    await options(app).filter({ hasText: "Search messages for “tomato”" }).click();
    await expect(app.getByRole("complementary", { name: "Search messages" }).locator("input[type=search]")).toHaveValue("tomato");
    await expect.poll(async () => (await fake.calls(app, "search_messages")).at(-1)).toMatchObject({ query: "tomato" });

    await app.keyboard.press("Control+k");
    await app.keyboard.type("amy");
    await options(app).filter({ hasText: "Find people named “amy”" }).click();
    await expect(app.getByRole("combobox", { name: "Search people" })).toHaveValue("amy");
    await app.keyboard.press("Escape");

    await app.keyboard.press("Control+k");
    await app.keyboard.type("compost");
    await options(app).filter({ hasText: "Explore public rooms for “compost”" }).click();
    await expect(app.getByRole("dialog", { name: "Join or explore rooms" }).locator("input").nth(1)).toHaveValue("compost");
  });
});

test.describe("keyboard shortcuts", () => {
  test("Ctrl+, opens the settings, Ctrl+/ lists the shortcuts and closes them again", async ({ app }) => {
    await openApp(app);
    await app.keyboard.press("Control+,");
    await expect(app.getByRole("dialog", { name: "Settings" })).toBeVisible();
    // A window is open: Ctrl+/ is not for it.
    await app.keyboard.press("Control+/");
    await expect(app.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
    await app.keyboard.press("Escape");
    await app.keyboard.press("Control+/");
    const help = app.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(help).toBeVisible();
    for (const keys of ["Ctrl+K", "Ctrl+,", "Ctrl+/", "Alt+↑", "Alt+↓", "Alt+Shift+↑", "Alt+Shift+↓", "Ctrl+Shift+N", "Ctrl+F", "Esc"]) {
      await expect(help.locator("kbd", { hasText: new RegExp(`^${keys.replace(/[+/,]/g, "\\$&")}$`) })).toHaveCount(1);
    }
    // Ctrl+K is not for the help window.
    await app.keyboard.press("Control+k");
    await expect(switcher(app)).toHaveCount(0);
    await app.keyboard.press("Control+/");
    await expect(help).toHaveCount(0);
  });

  test("Alt+arrows go to the previous and next room, Alt+Shift+arrows to the next unread one, round the list", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.keyboard.press("Alt+ArrowDown");
    await expect(heading(app, "photos")).toBeVisible();
    await app.keyboard.press("Alt+ArrowUp");
    await expect(heading(app, "general")).toBeVisible();
    await app.keyboard.press("Alt+Shift+ArrowDown");
    await expect(heading(app, "photos")).toBeVisible();
    // The only unread room is the open one: nothing else to go to.
    await app.keyboard.press("Alt+Shift+ArrowDown");
    await expect(heading(app, "photos")).toBeVisible();
  });

  test("Ctrl+Shift+N starts a chat", async ({ app }) => {
    await openApp(app);
    await app.keyboard.press("Control+Shift+N");
    await expect(app.getByRole("dialog", { name: "Start a chat" })).toBeVisible();
  });

  test("every shortcut leaves the text of the message box as it was", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).click();
    await app.keyboard.type("abc");
    await app.keyboard.press("Home");
    // Windows: the text is still there, and so is the cursor.
    for (const [keys, close] of [
      ["Control+k", "Escape"],
      ["Control+,", "Escape"],
      ["Control+/", "Escape"],
      ["Control+Shift+N", "Escape"],
      ["Control+f", null],
      ["Alt+ArrowUp", null],
      ["Escape", null],
    ] as const) {
      await app.keyboard.press(keys);
      if (close) await app.keyboard.press(close);
      await expect(box(app)).toHaveValue("abc");
    }
    await box(app).focus();
    await app.keyboard.press("Home");
    await app.keyboard.type("X");
    await expect(box(app)).toHaveValue("Xabc");
    // Alt+Down changes room: the text waits in its room.
    await app.keyboard.press("Alt+ArrowDown");
    await expect(heading(app, "photos")).toBeVisible();
    await app.keyboard.press("Alt+Shift+ArrowUp");
    await app.keyboard.press("Alt+ArrowUp");
    await expect(heading(app, "general")).toBeVisible();
    await expect(box(app)).toHaveValue("Xabc");
    expect(await fake.calls(app, "send_message")).toEqual([]);
  });

  test("Alt+Up in an empty message box does not start editing the last message", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).click();
    await app.keyboard.press("Alt+ArrowUp");
    await expect(app.getByText("Editing your message")).toHaveCount(0);
    await app.keyboard.press("ArrowUp");
    await expect(app.getByText("Editing your message")).toBeVisible();
  });

  test("AltGr+K types a character and is not a shortcut", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).click();
    const prevented = await box(app).evaluate((el) => {
      const e = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      const same = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, modifierAltGraph: true, bubbles: true, cancelable: true });
      el.dispatchEvent(same);
      return [e.defaultPrevented, same.defaultPrevented];
    });
    expect(prevented).toEqual([false, false]);
    await expect(switcher(app)).toHaveCount(0);
  });

  test("Escape marks the open room as read, but not while writing or over old messages", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "photos");
    await box(app, "photos").click();
    await app.keyboard.press("Escape");
    expect(await fake.calls(app, "set_room_unread")).toEqual([]);
    await app.locator("section.timeline").getByRole("heading", { name: "photos" }).click();
    await app.keyboard.press("Escape");
    await expect.poll(() => fake.calls(app, "set_room_unread")).toEqual([{ roomId: "!photos:x", unread: false }]);
  });

  test("Escape does not mark the room as read when a menu takes it", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "photos");
    await app.locator(".room-item", { hasText: "photos" }).first().click({ button: "right" });
    await expect(app.getByRole("menu")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("menu")).toHaveCount(0);
    expect(await fake.calls(app, "set_room_unread")).toEqual([]);
  });
});

test.describe("the list filter", () => {
  const chip = (page: Page, name: string) => page.getByRole("group", { name: "Filter the list" }).getByRole("button", { name, exact: true });
  const listed = (page: Page) => page.locator(".room-list .room-item .room-name");

  test("offers All, Unread, Favourites and People, and no People in the Rooms view", async ({ app }) => {
    await openApp(app);
    for (const name of ["All", "Unread", "Favourites", "People"]) await expect(chip(app, name)).toBeVisible();
    await expect(chip(app, "All")).toHaveAttribute("aria-pressed", "true");
    await app.getByRole("button", { name: "Rooms", exact: true }).click();
    await expect(chip(app, "People")).toHaveCount(0);
  });

  test("Unread keeps what is unread and the invitations, and the choice is remembered", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await expect(listed(app)).toHaveText(["general", "photos"]);
    await chip(app, "Unread").click();
    await expect(listed(app)).toHaveText(["photos"]);
    await app.reload();
    await expect(chip(app, "Unread")).toHaveAttribute("aria-pressed", "true");
    await app.getByRole("button", { name: "Direct messages" }).click();
    await expect(listed(app)).toHaveText(["Book club"]);
    await chip(app, "Favourites").click();
    await expect(listed(app)).toHaveCount(0);
    await expect(app.getByText("No favourite conversations")).toBeVisible();
    await app.getByRole("button", { name: "Show all" }).click();
    await expect(chip(app, "All")).toHaveAttribute("aria-pressed", "true");
    await expect(listed(app)).toHaveText(["Book club", "Maya"]);
  });

  test("keeps the open room listed, until another one is opened", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await chip(app, "Unread").click();
    await expect(listed(app)).toHaveText(["general", "photos"]);
    await pickRoom(app, "photos");
    await expect(listed(app)).toHaveText(["photos"]);
  });

  test("the text is the AND of the chip, Escape clears it, and it is not remembered", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.getByRole("button", { name: "Filter by name" }).click();
    const box = app.getByRole("searchbox", { name: "Filter the list by name" });
    await expect(box).toBeFocused();
    await box.fill("GEN");
    await expect(listed(app)).toHaveText(["general"]);
    await chip(app, "Unread").click();
    await expect(listed(app)).toHaveCount(0);
    await expect(app.getByText("Nothing matches")).toBeVisible();
    await box.focus();
    await app.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    await expect(listed(app)).toHaveText(["photos"]);
    await app.getByRole("button", { name: "Filter by name" }).click();
    await app.getByRole("searchbox", { name: "Filter the list by name" }).fill("gen");
    await app.reload();
    await expect(app.getByRole("searchbox", { name: "Filter the list by name" })).toHaveCount(0);
  });
});
