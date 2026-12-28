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

/** Every dialog window: how it opens, and the button that closes it. */
const DIALOGS: { name: string; close: string; open: (page: Page) => Promise<void> }[] = [
  { name: "Invite to general", close: "Done", open: (p) => headerButton(p, "Invite people") },
  {
    name: "Leave general?",
    close: "Cancel",
    open: async (p) => {
      await p.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
      await p.getByRole("menuitem", { name: "Leave room" }).click();
    },
  },
  { name: "New room", close: "Cancel", open: (p) => p.locator(".sidebar").getByTitle("Create a room").click() },
  { name: "Join or explore rooms", close: "Close", open: (p) => p.getByRole("button", { name: "Explore public rooms" }).click() },
  { name: "Sticker packs", close: "Close", open: (p) => p.getByRole("button", { name: "Sticker & emoji packs" }).click() },
  { name: "Create a poll", close: "Cancel", open: (p) => p.getByTitle("Create a poll").click() },
  { name: "Share a location", close: "Cancel", open: (p) => p.getByTitle("Share a location").click() },
  { name: "Delete message?", close: "Cancel", open: (p) => fromMenu(p, "Delete") },
  { name: "Forward message", close: "Done", open: (p) => fromMenu(p, "Forward") },
  { name: "Event source", close: "Close", open: (p) => fromMenu(p, "View source") },
  { name: "Report message", close: "Cancel", open: (p) => fromMenu(p, "Report") },
];

test.describe("dialogs", () => {
  for (const { name, close, open } of DIALOGS) {
    test(`${name}: closes with Escape, its button and a click outside, and reopens`, async ({ app }) => {
      const dialog = app.getByRole("dialog", { name, exact: true });
      const ways: ((d: Locator) => Promise<void>)[] = [
        () => app.keyboard.press("Escape"),
        (d) => d.getByRole("button", { name: close, exact: true }).click(),
        () => clickOutside(app),
      ];
      for (const leave of ways) {
        await open(app);
        await expect(dialog).toBeVisible();
        // The keyboard is in the dialog, not in the page behind it.
        await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement)), "focus in the dialog").toBe(true);
        await leave(dialog);
        await expect(dialog).toHaveCount(0);
        await expect(app.locator(".modal-backdrop")).toHaveCount(0);
      }
      // Nothing is left in the way of the room.
      await app.getByPlaceholder("Message #general").click();
      await app.keyboard.type("still works");
      await expect(app.getByPlaceholder("Message #general")).toHaveValue("still works");
    });
  }

  test("Start a chat: closes with Escape, its button and a click outside, and reopens", async ({ app }) => {
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    const dialog = app.getByRole("dialog", { name: "Start a chat" });
    for (const leave of [
      () => app.keyboard.press("Escape"),
      () => dialog.getByRole("button", { name: "Cancel" }).click(),
      () => clickOutside(app),
    ]) {
      await app.getByTitle("Start a chat").click();
      await expect(app.getByRole("combobox", { name: "Search people" })).toBeFocused();
      await leave();
      await expect(dialog).toHaveCount(0);
    }
  });

  test("a reopened dialog starts fresh: no old text, no old error", async ({ app }) => {
    const dialog = app.getByRole("dialog", { name: "Invite to general" });
    const box = dialog.getByRole("combobox", { name: "Search people" });
    await fake.fail(app, "invite_users", "user not found");
    await headerButton(app, "Invite people");
    await box.fill("@nobody:x");
    await dialog.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(dialog.getByText("user not found")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await headerButton(app, "Invite people");
    await expect(box).toHaveValue("");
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

  test("selecting text in a field and letting go outside does not close the dialog", async ({ app }) => {
    await app.getByTitle("Create a poll").click();
    const dialog = app.getByRole("dialog", { name: "Create a poll" });
    const question = dialog.getByPlaceholder("What do you want to ask?");
    await question.fill("Which day suits everyone?");
    const at = (await question.boundingBox())!;
    await app.mouse.move(at.x + 60, at.y + at.height / 2);
    await app.mouse.down();
    await app.mouse.move(3, at.y, { steps: 5 });
    await app.mouse.up();
    // The next answer lands in the dialog that is still there.
    await dialog.getByPlaceholder("Answer 1").fill("Saturday");
    await expect(question).toHaveValue("Which day suits everyone?");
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
    await app.getByRole("menuitem", { name: "Notifications" }).click();
    await app.getByRole("menuitem", { name: "Mute for…" }).click();
    await expect(menu.locator(".context-menu-submenu")).toHaveCount(2);
    await app.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await general.click({ button: "right" });
    await expect(app.getByRole("menuitem", { name: "Notifications" })).toBeVisible();
    await expect(menu.locator(".context-menu-submenu")).toHaveCount(0);
    await app.locator(".timeline-header h2").click();
    await expect(menu).toHaveCount(0);
    await app.locator(".room-item", { hasText: "photos" }).click({ button: "right" });
    await expect(menu.getByText("photos")).toBeVisible();
    await expect(menu).toHaveCount(1);
  });

  test("the sort menu keeps the choice and closes", async ({ app }) => {
    const az = app.getByRole("menuitemcheckbox", { name: "A–Z" });
    await app.getByTitle("Sort rooms").click();
    await az.click();
    await expect(app.getByRole("menu")).toHaveCount(0);
    await app.getByTitle("Sort rooms").click();
    await expect(az).toBeChecked();
    await expect(app.getByRole("menuitemcheckbox", { checked: true })).toHaveCount(1);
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

test.describe("opening an image outside", () => {
  const image = message("$img", ...MAYA, "", {
    content: { kind: "image", body: "", media: { src: "mxc://x/1", filename: "bed.png", mime: "image/png", size: 10, width: 200, height: 200, thumb: null } },
  });
  const choose = (page: Page) => page.getByRole("button", { name: "Choose where to open images" });

  test("the arrow switches between the photo app and the browser, and the choice is kept", async ({ app }) => {
    await fake.arrive(app, "!general:x", image);
    await roomView(app).getByTitle("bed.png").click();
    await app.getByRole("button", { name: "Open in photo app" }).click();
    await expect.poll(() => fake.calls(app, "open_media")).toEqual([{ src: "mxc://x/1", filename: "bed.png" }]);
    await choose(app).click();
    await expect(app.getByRole("menuitemcheckbox", { name: "Open in photo app" })).toBeChecked();
    await app.getByRole("menuitemcheckbox", { name: "Open in browser" }).click();
    await expect(app.getByRole("menu")).toHaveCount(0);
    await app.getByRole("button", { name: "Open in browser" }).click();
    await expect.poll(() => fake.calls(app, "open_media")).toHaveLength(2);
    expect((await fake.calls(app, "open_media"))[1]).toEqual({ src: "mxc://x/1", filename: "bed.png", browser: true });

    await app.reload();
    await openRoom(app, "Garden Club", "general");
    await fake.arrive(app, "!general:x", image);
    await roomView(app).getByTitle("bed.png").click();
    await expect(app.getByRole("button", { name: "Open in browser" })).toBeVisible();
  });

  test("Escape closes the choice first, then the viewer", async ({ app }) => {
    await fake.arrive(app, "!general:x", image);
    await roomView(app).getByTitle("bed.png").click();
    await choose(app).click();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("menu")).toHaveCount(0);
    await expect(app.locator(".lightbox")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.locator(".lightbox")).toHaveCount(0);
  });
});

test.describe("image viewer arrows", () => {
  const picture = (n: number) =>
    message(`$pic${n}`, ...MAYA, "", {
      content: { kind: "image", body: "", media: { src: `mxc://x/pic${n}`, filename: `pic${n}.png`, mime: "image/png", size: 10, width: 200, height: 200, thumb: null } },
    });
  const viewer = (page: Page) => page.locator(".lightbox");
  const shown = (page: Page) => viewer(page).locator("img");
  const previous = (page: Page) => viewer(page).getByRole("button", { name: "Previous image" });
  const next = (page: Page) => viewer(page).getByRole("button", { name: "Next image" });

  test("the buttons and the arrow keys go through the room's pictures, past other messages", async ({ app }) => {
    for (const item of [picture(1), message("$words", ...MAYA, "in between"), picture(2), picture(3)])
      await fake.arrive(app, "!general:x", item);
    await roomView(app).getByTitle("pic2.png").click();
    await shown(app).click();
    await expect(shown(app)).toHaveClass(/zoomed/);
    await next(app).click();
    await expect(shown(app)).toHaveAttribute("alt", "pic3.png");
    await expect(shown(app)).not.toHaveClass(/zoomed/);
    await expect(next(app)).toBeDisabled();
    // The arrow just used is disabled now: the keys must still work.
    await app.keyboard.press("ArrowRight");
    await expect(shown(app)).toHaveAttribute("alt", "pic3.png");
    await app.keyboard.press("ArrowLeft");
    await app.keyboard.press("ArrowLeft");
    await expect(shown(app)).toHaveAttribute("alt", "pic1.png");
    await app.keyboard.press("Escape");
    await expect(viewer(app)).toHaveCount(0);
  });

  test("the previous arrow loads history until there is an older picture", async ({ app }) => {
    await openRoom(app, "Garden Club", "photos");
    await fake.setTimeline(app, "!general:x", [picture(3)]);
    await fake.setHistory(app, "!general:x", [[message("$old", ...MAYA, "no picture here")], [picture(1)]]);
    // Hold the history back, so that opening the room does not load it already.
    await fake.hold(app, "paginate_back");
    await openRoom(app, "Garden Club", "general");
    await roomView(app).getByTitle("pic3.png").click();
    await expect(next(app)).toBeDisabled();
    await previous(app).click();
    await expect(viewer(app).getByText("Loading older images…")).toBeVisible();
    await fake.unhold(app, "paginate_back");
    await expect(shown(app)).toHaveAttribute("alt", "pic1.png");
    await expect(previous(app)).toBeDisabled();
    await expect(next(app)).toBeEnabled();
  });

  test("a picture deleted while it is open still has its neighbours", async ({ app }) => {
    await fake.arrive(app, "!general:x", { ...picture(1), timestamp: 1000 });
    await fake.arrive(app, "!general:x", { ...picture(2), timestamp: 2000 });
    await fake.arrive(app, "!general:x", { ...picture(3), timestamp: 3000 });
    await roomView(app).getByTitle("pic2.png").click();
    const items = await app.locator(".timeline-row").count();
    await fake.emit(app, "timeline", {
      room_id: "!general:x",
      diffs: [{ op: "reset", values: [{ ...picture(1), timestamp: 1000 }, { ...picture(2), timestamp: 2000, content: { kind: "redacted", body: "", media: null } }, { ...picture(3), timestamp: 3000 }] }],
    });
    await expect(app.locator(".timeline-row")).not.toHaveCount(items);
    await expect(shown(app)).toHaveAttribute("alt", "pic2.png");
    await app.keyboard.press("ArrowRight");
    await expect(shown(app)).toHaveAttribute("alt", "pic3.png");
    await app.keyboard.press("ArrowLeft");
    await expect(shown(app)).toHaveAttribute("alt", "pic1.png");
  });

  test("in a thread they stay in the thread, and a lone picture has none", async ({ app }) => {
    await fake.arrive(app, "!general:x", picture(1));
    await openedThread(app, message("$root", ...MAYA, "Root", { thread }), picture(2), picture(3));
    await threadPanel(app).getByTitle("pic2.png").click();
    await expect(previous(app)).toBeDisabled();
    await next(app).click();
    await expect(shown(app)).toHaveAttribute("alt", "pic3.png");
    await expect(next(app)).toBeDisabled();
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

  test("a window too short for the profile card scrolls it to the last action", async ({ app }) => {
    await app.setViewportSize({ width: 1280, height: 420 });
    await row(app, SWAP).locator(".sender").click();
    const last = card(app).getByRole("button", { name: "Remove from room" });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    const box = (await card(app).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(420);
  });

  test("a removal confirmation over a profile card", async ({ app }) => {
    await row(app, SWAP).locator(".sender").click();
    await card(app).getByRole("button", { name: "Remove from room" }).click();
    const confirm = app.getByRole("dialog", { name: "Remove from room" });
    await confirm.getByRole("textbox").fill("being rude");
    await app.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(card(app)).toBeVisible();
    await expect(card(app).getByRole("button", { name: "Remove from room" })).toBeFocused();
    await app.keyboard.press("Escape");
    await expect(card(app)).toHaveCount(0);
    expect(await fake.calls(app, "kick_user")).toHaveLength(0);
  });

  test("the removal confirmation over a profile card takes clicks, and both close when it is done", async ({ app }) => {
    await fake.answer(app, "kick_user", undefined);
    await row(app, SWAP).locator(".sender").click();
    await card(app).getByRole("button", { name: "Remove from room" }).click();
    const confirm = app.getByRole("dialog", { name: "Remove from room" });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await card(app).getByRole("button", { name: "Remove from room" }).click();
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(app.getByRole("dialog")).toHaveCount(0);
    expect(await fake.calls(app, "kick_user")).toHaveLength(1);
  });

  test("a verification request over the settings can be answered there", async ({ app }) => {
    await fake.answer(app, "accept_verification", undefined);
    await app.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = app.getByRole("dialog", { name: "Settings" });
    await fake.emit(app, "verification", {
      stage: "requested", we_started: false, is_self: true, other_user: "@alex:matrix.org", other_device: "PHONE", emojis: [], decimals: null, reason: null,
    });
    const verify = app.getByRole("dialog", { name: "Verify device" });
    await verify.getByRole("button", { name: "Accept" }).click();
    await expect.poll(() => fake.calls(app, "accept_verification")).toHaveLength(1);
    // It asks for an answer: Escape neither dismisses it nor closes what is behind it.
    await app.keyboard.press("Escape");
    await expect(verify).toBeVisible();
    await expect(settings).toBeVisible();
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

  test("a delete confirmation over a thread with an unsent reply", async ({ app }) => {
    await openedThread(app, message("$root", "@alex:matrix.org", "Alex", "Root", { thread }));
    await app.getByPlaceholder("Reply in thread").fill("unsent");
    await threadPanel(app).locator(".message").hover();
    await threadPanel(app).getByTitle("Delete").click();
    await expect(app.getByRole("dialog", { name: "Delete message?" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("dialog")).toHaveCount(0);
    await expect(app.getByPlaceholder("Reply in thread")).toHaveValue("unsent");
  });

  test("the reaction picker over a thread, which a click outside closes too", async ({ app }) => {
    await openedThread(app, message("$root", ...MAYA, "Root", { thread }));
    const picker = app.locator(".floating-picker");
    for (const leave of [() => app.keyboard.press("Escape"), () => app.locator(".timeline-header h2").click()]) {
      await threadPanel(app).locator(".message").hover();
      await threadPanel(app).getByTitle("Add reaction").click();
      await expect(picker.getByPlaceholder("Search emoji")).toBeFocused();
      await leave();
      await expect(picker).toHaveCount(0);
      await expect(threadPanel(app)).toBeVisible();
    }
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
