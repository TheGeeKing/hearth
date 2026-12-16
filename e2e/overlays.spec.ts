import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, message, bodies, roomView, threadPanel } from "./fixtures";

const MAYA = ["@maya:matrix.org", "Maya"] as const;
const SWAP = "The swap is on Saturday.";
const row = (page: Page, text: string) => roomView(page).locator(".message", { hasText: text });
/** Right-click a message near the start of its text, clear of its hover buttons. */
const menuOn = (page: Page, text: string) =>
  row(page, text).locator(".message-body").click({ button: "right", position: { x: 5, y: 5 } });
const fromMenu = async (page: Page, entry: string) => {
  await menuOn(page, SWAP);
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
};
const headerButton = (page: Page, title: string) => page.locator(".timeline-header").getByTitle(title).click();
const clickOutside = (page: Page) => page.mouse.click(3, 400);

/** A thread in the room, opened. */
async function openedThread(page: Page, root: { event_id: string }, ...replies: unknown[]) {
  await fake.setThread(page, root.event_id, [root, ...replies]);
  await fake.arrive(page, "!general:x", root);
  await page.locator(".thread-chip").click();
  await expect(bodies(threadPanel(page))).toHaveCount(1 + replies.length);
}
const thread = { reply_count: 1, latest_sender: null, latest_body: null };

test.beforeEach(async ({ app }) => {
  await openApp(app);
  await openRoom(app, "Garden Club", "general");
  await expect(row(app, SWAP)).toBeVisible();
});

test.describe("dialogs", () => {
  test("a reopened dialog starts fresh: no old text, no old error", async ({ app }) => {
    const dialog = app.getByRole("dialog", { name: "Invite to general" });
    await fake.fail(app, "invite_user", "user not found");
    await headerButton(app, "Invite people");
    await dialog.getByPlaceholder("@name:server.org").fill("@nobody:x");
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect(dialog.getByText("user not found")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await headerButton(app, "Invite people");
    await expect(dialog.getByPlaceholder("@name:server.org")).toHaveValue("");
    await expect(dialog.getByText("user not found")).toHaveCount(0);
  });

  test("a delete that fails keeps the dialog open with the reason, and can be tried again", async ({ app }) => {
    const dialog = app.getByRole("dialog", { name: "Delete message?" });
    await fake.fail(app, "delete_message", "not allowed");
    await fromMenu(app, "Delete");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(dialog.getByText("not allowed")).toBeVisible();
    await fake.restore(app, "delete_message");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await fake.calls(app, "delete_message")).toHaveLength(2);
  });
});

test.describe("menus", () => {
  test("the message menu closes with Escape, a click outside and a choice, and moves to another message", async ({ app }) => {
    const menu = app.getByRole("menu");
    await menuOn(app, SWAP);
    await expect(menu).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await menuOn(app, SWAP);
    await app.locator(".timeline-header h2").click();
    await expect(menu).toHaveCount(0);
    await menuOn(app, SWAP);
    await expect(menu).toBeVisible();
    // Further right, where the menu that is open does not cover the other message.
    await row(app, "Send a photo of the bed!").click({ button: "right", position: { x: 450, y: 20 } });
    await menu.getByRole("menuitem", { name: "View source" }).click();
    await expect(menu).toHaveCount(0);
    expect((await fake.calls(app, "event_source")).map((c) => c.eventId)).toEqual(["$e1"]);
  });

  test("the room menu closes every way, and its mute choices are folded again when it reopens", async ({ app }) => {
    const general = app.locator(".room-item", { hasText: "general" });
    const menu = app.locator("body > .context-menu");
    await general.click({ button: "right" });
    await app.getByRole("menuitem", { name: /Mute general/ }).click();
    await expect(menu.locator(".context-menu-submenu")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await general.click({ button: "right" });
    await expect(app.getByRole("menuitem", { name: /Mute general/ })).toBeVisible();
    await expect(menu.locator(".context-menu-submenu")).toHaveCount(0);
    await app.locator(".timeline-header h2").click();
    await expect(menu).toHaveCount(0);
    await app.locator(".room-item", { hasText: "photos" }).click({ button: "right" });
    await expect(app.getByRole("menuitem", { name: /Mute photos/ })).toBeVisible();
    await expect(menu).toHaveCount(1);
  });

  test("the sort menu keeps the choice and closes", async ({ app }) => {
    const az = app.getByRole("menuitem", { name: "A–Z" });
    await app.getByTitle("Sort rooms").click();
    await az.click();
    await expect(app.getByRole("menu")).toHaveCount(0);
    await app.getByTitle("Sort rooms").click();
    await expect(az.locator(".radio")).toHaveClass(/checked/);
    await app.keyboard.press("Escape");
    await expect(app.getByRole("menu")).toHaveCount(0);
  });
});

test.describe("image viewer", () => {
  const image = message("$img", ...MAYA, "", {
    content: { kind: "image", body: "", media: { src: "mxc://x/1", filename: "bed.png", mime: "image/png", size: 10, width: 200, height: 200, thumb: null } },
  });

  test("closes with Escape, its button and a click beside the picture, not on it", async ({ app }) => {
    await fake.arrive(app, "!general:x", image);
    const viewer = app.locator(".lightbox");
    for (const leave of [
      () => app.keyboard.press("Escape"),
      () => viewer.getByRole("button", { name: "Close" }).click(),
      () => app.mouse.click(5, 5),
    ]) {
      await roomView(app).getByTitle("bed.png").click();
      await expect(viewer).toBeVisible();
      await viewer.locator("img").click();
      await expect(viewer.locator("img")).toHaveClass(/zoomed/);
      await leave();
      await expect(viewer).toHaveCount(0);
    }
  });

  test("opened from a thread, Escape goes back to that thread", async ({ app }) => {
    await openedThread(app, message("$root", ...MAYA, "Root", { thread }), image);
    await app.getByPlaceholder("Reply in thread").fill("nice");
    await threadPanel(app).getByTitle("bed.png").click();
    await expect(app.locator(".lightbox")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.locator(".lightbox")).toHaveCount(0);
    await expect(app.getByPlaceholder("Reply in thread")).toHaveValue("nice");
  });
});

test.describe("one thing on top of another: Escape closes only the top one", () => {
  const card = (page: Page) => page.getByRole("dialog", { name: "Profile of @sam:matrix.org" });

  test("a message menu over a reply", async ({ app }) => {
    await row(app, SWAP).hover();
    await row(app, SWAP).getByTitle("Reply").click();
    await expect(app.locator(".composer-context")).toBeVisible();
    await menuOn(app, SWAP);
    await expect(app.getByRole("menu")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("menu")).toHaveCount(0);
    await expect(app.locator(".composer-context")).toBeVisible();
  });

  test("a profile card over the member list", async ({ app }) => {
    await headerButton(app, "Member list");
    const members = app.getByRole("complementary", { name: "Members", exact: true });
    await members.locator(".member-item", { hasText: "Sam" }).click();
    await expect(card(app)).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(card(app)).toHaveCount(0);
    await expect(members).toBeVisible();
  });

  test("the pack store, which takes the place of the settings it was opened from", async ({ app }) => {
    await app.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = app.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Stickers & emoji" }).click();
    await settings.getByRole("button", { name: "Open the pack store" }).click();
    const store = app.getByRole("dialog", { name: "Sticker packs" });
    await expect(store).toBeVisible();
    await expect(settings).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(store).toHaveCount(0);
  });
});

test.describe("settings window", () => {
  const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });

  test("closes with its button and with Escape from any page, and reopens on the first one", async ({ app }) => {
    await app.getByPlaceholder("Message #general").fill("half a thought");
    for (const leave of [
      () => settings(app).getByRole("button", { name: "Close settings" }).click(),
      () => app.keyboard.press("Escape"),
    ]) {
      await app.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(settings(app).getByRole("heading", { name: "My account" })).toBeVisible();
      await settings(app).getByRole("button", { name: "Sessions" }).click();
      await expect(settings(app).getByText("Old phone")).toBeVisible();
      await leave();
      await expect(settings(app)).toHaveCount(0);
      await expect(app.getByPlaceholder("Message #general")).toHaveValue("half a thought");
    }
    // The room behind it was never left.
    expect(await fake.calls(app, "open_room")).toHaveLength(1);
  });

  test("an unfinished sign-out question is gone after leaving the page", async ({ app }) => {
    await app.getByRole("button", { name: "Settings", exact: true }).click();
    await settings(app).getByRole("button", { name: "Sessions" }).click();
    await settings(app).getByRole("button", { name: /Sign out all other/ }).click();
    await expect(settings(app).locator(".session-confirm")).toBeVisible();
    await settings(app).getByRole("button", { name: "Rooms & spaces" }).click();
    await settings(app).getByRole("button", { name: "Sessions" }).click();
    await expect(settings(app).getByText("Old phone")).toBeVisible();
    await expect(settings(app).locator(".session-confirm")).toHaveCount(0);
    expect(await fake.calls(app, "sign_out_devices")).toHaveLength(0);
  });
});
