import { test, expect, openApp, fake, type Page } from "./fixtures";

// A phone: narrow screen, touch, and the Android user agent the app keys off.
test.use({
  viewport: { width: 390, height: 780 },
  hasTouch: true,
  userAgent:
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36",
});

/** Drag a finger across the page: [x, y] points, as pointer events (what the swipe code listens to). */
async function drag(page: Page, selector: string, points: [number, number][], stepMs = 16, text = "") {
  await page.evaluate(
    async ([sel, pts, step, txt]) => {
      const el = [...document.querySelectorAll(sel as string)].find((e) =>
        e.textContent?.includes(txt as string),
      ) as HTMLElement;
      const fire = (type: string, [x, y]: [number, number]) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            pointerType: "touch", pointerId: 7, clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true,
          }),
        );
      const path = pts as [number, number][];
      fire("pointerdown", path[0]);
      for (const p of path.slice(1)) {
        fire("pointermove", p);
        await new Promise((r) => setTimeout(r, step as number));
      }
      fire("pointerup", path[path.length - 1]);
    },
    [selector, points, stepMs, text] as const,
  );
}

/** Two more spaces next to Garden Club, so there is something to reorder. */
async function openWithSpaces(app: Page) {
  await openApp(app);
  await app.evaluate(() => {
    const f = (window as any).__fake;
    const garden = f.rooms.find((r: any) => r.room_id === "!garden:x");
    f.emit("room-list", [
      { op: "append", values: [
        { ...garden, room_id: "!tools:x", name: "Tool Shed", children: [] },
        { ...garden, room_id: "!seeds:x", name: "Seed Swap", children: [] },
      ] },
    ]);
  });
  await expect(app.locator("[data-space-id]")).toHaveCount(3);
}

const spaceOrder = (app: Page) =>
  app.locator("[data-space-id] .rail-button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));

const spaceCentres = (app: Page) =>
  app.locator("[data-space-id]").evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2] as [number, number];
    }),
  );

/** A finger on `selector`: down at the first point, held for `holdMs`, then moved through the rest and lifted. */
async function press(app: Page, selector: string, points: [number, number][], holdMs: number) {
  await app.evaluate(
    async ([sel, pts, hold]) => {
      const el = document.querySelector(sel as string) as HTMLElement;
      const fire = (target: EventTarget, type: string, [x, y]: [number, number]) =>
        target.dispatchEvent(
          new PointerEvent(type, {
            pointerType: "touch", pointerId: 9, clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true, button: 0,
          }),
        );
      const path = pts as [number, number][];
      fire(el, "pointerdown", path[0]);
      await new Promise((r) => setTimeout(r, hold as number));
      for (const p of path.slice(1)) {
        fire(el, "pointermove", p);
        await new Promise((r) => setTimeout(r, 30));
      }
      fire(el, "pointerup", path[path.length - 1]);
      // The click a lifted finger makes lands on what is under it.
      const [lx, ly] = path[path.length - 1];
      document.elementFromPoint(lx, ly)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    },
    [selector, points, holdMs] as const,
  );
}

async function openGeneral(app: Page) {
  await openApp(app);
  await app.getByRole("button", { name: "Garden Club", exact: true }).click();
  await app.locator(".room-item", { hasText: "general" }).first().click();
  await expect(app.getByText("I'll bring the mint.")).toBeVisible();
}

test.describe("phone layout", () => {
  test("a message that follows one from the same sender keeps a normal width", async ({ app }) => {
    await openGeneral(app);
    // Show a second message from the same person, which has no avatar or name of its own.
    await app.evaluate(() => {
      const f = (window as any).__fake;
      const base = { type: "event", item_ref: null, event_id: null, sender: "@sam:matrix.org", sender_name: "Sam", sender_avatar: null, is_own: false, edited: false, send_state: "sent", send_error: null, reactions: [], in_reply_to: null, thread: null, can_edit: false, can_reply: false, mentions: [], mentions_me: false, read_by: [], shield: null };
      const msg = (id: string, body: string) => ({ ...base, id, timestamp: Date.now(), content: { kind: "text", body, media: null, link: null, subject: null, html: null, poll: null, location: null, live: null } });
      f.emit("timeline", { room_id: "!general:x", diffs: [{ op: "reset", values: [msg("a", "First of two"), msg("b", "And a second message right after it")] }] });
    });
    const second = app.locator(".text-bubble", { hasText: "right after it" });
    await expect(second).toBeVisible();
    expect((await second.boundingBox())!.width).toBeGreaterThan(200);
  });

  test("shows the room list first, then one conversation, and goes back", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await expect(app.locator(".sidebar")).toBeVisible();
    await expect(app.locator(".tabbar")).toBeVisible();
    await expect(app.locator(".main")).toBeHidden();
    await app.screenshot({ path: "test-results/mobile-list.png" });

    await app.locator(".room-item", { hasText: "general" }).first().click();
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    await expect(app.locator(".sidebar")).toBeHidden();
    await app.screenshot({ path: "test-results/mobile-room.png" });

    const wide = await app.evaluate(() =>
      [...document.querySelectorAll(".main *")]
        .filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && e.getClientRects().length)
        .map((e) => e.className || e.tagName)
        .slice(0, 5),
    );
    expect(wide).toEqual([]);
    // Explore lives in the tab bar, the packs in Settings: not repeated in the top strip.
    await expect(app.locator(".rail").getByRole("button", { name: "Explore public rooms" })).toBeHidden();
    await expect(app.locator(".rail").getByRole("button", { name: "Sticker & emoji packs" })).toBeHidden();

    await app.getByRole("button", { name: "Back to rooms" }).click();
    await expect(app.locator(".sidebar")).toBeVisible();
    await expect(app.locator(".main")).toBeHidden();
  });

  test("the system back button leaves the room", async ({ app }) => {
    await openGeneral(app);
    await app.goBack();
    await expect(app.locator(".sidebar")).toBeVisible();
    await expect(app.locator(".main")).toBeHidden();
  });

  test("swiping right in a conversation goes back, a short swipe does not", async ({ app }) => {
    await openGeneral(app);
    await drag(app, ".main", [[20, 400], [60, 402], [90, 404]], 120);
    await app.waitForTimeout(400);
    await expect(app.locator(".main")).toBeVisible();

    await drag(app, ".main", [[20, 400], [90, 402], [160, 404], [240, 404]]);
    await expect(app.locator(".sidebar")).toBeVisible();
    await expect(app.locator(".main")).toBeHidden();
  });

  test("swiping a message left starts a reply", async ({ app }) => {
    await openGeneral(app);
    await drag(app, ".message", [[300, 600], [250, 601], [200, 602], [220, 602]], 16, "bring the mint");
    await expect(app.locator(".composer-context")).toBeVisible();
  });

  test("the extra header actions are in a sheet", async ({ app }) => {
    await openGeneral(app);
    await expect(app.getByRole("button", { name: "Pinned messages" })).toBeHidden();
    await app.getByRole("button", { name: "Room actions" }).click();
    await expect(app.getByRole("button", { name: "Pinned messages" })).toBeVisible();
    await app.screenshot({ path: "test-results/mobile-sheet.png" });
    await app.locator(".more-backdrop").click({ position: { x: 20, y: 20 } });
    await expect(app.getByRole("button", { name: "Pinned messages" })).toBeHidden();
  });

  test("the composer keeps extras behind + and shows a send button when typing", async ({ app }) => {
    await openGeneral(app);
    await expect(app.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
    await app.getByPlaceholder("Message #general").fill("hello");
    await expect(app.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await app.getByRole("button", { name: "Attach" }).click();
    await expect(app.getByRole("button", { name: "Create a poll" })).toBeVisible();
    await app.screenshot({ path: "test-results/mobile-composer.png" });
  });

  test("holding a space and dragging it along the rail reorders the spaces", async ({ app }) => {
    await openWithSpaces(app);
    expect(await spaceOrder(app)).toEqual(["Garden Club", "Tool Shed", "Seed Swap"]);
    const [from, , last] = await spaceCentres(app);
    // Hold still until it lifts, then slide past the last space.
    await press(app, '[data-space-id="!garden:x"]', [from, [from[0] + 30, from[1]], [last[0] + 10, last[1]], [last[0] + 30, last[1]]], 400);
    await expect.poll(() => spaceOrder(app)).toEqual(["Tool Shed", "Seed Swap", "Garden Club"]);
    // The drop did not open the space it ended on.
    await expect(app.locator(".sidebar-header h1")).toHaveText("Direct Messages");
  });

  test("a quick drag over the spaces without holding does not reorder them", async ({ app }) => {
    await openWithSpaces(app);
    const [from, , last] = await spaceCentres(app);
    await press(app, '[data-space-id="!garden:x"]', [from, [from[0] + 40, from[1]], [last[0] + 30, last[1]]], 0);
    await app.waitForTimeout(450);
    expect(await spaceOrder(app)).toEqual(["Garden Club", "Tool Shed", "Seed Swap"]);
  });

  test("holding a space without moving opens its menu", async ({ app }) => {
    await openWithSpaces(app);
    const [from] = await spaceCentres(app);
    await press(app, '[data-space-id="!garden:x"]', [from, [from[0] + 2, from[1]]], 400);
    await expect(app.getByRole("menuitem", { name: "Space settings" })).toBeVisible();
    expect(await spaceOrder(app)).toEqual(["Garden Club", "Tool Shed", "Seed Swap"]);
  });

  test("holding a room and dragging it reorders the list in custom sort", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.getByRole("button", { name: "Sort rooms" }).click();
    await app.getByRole("menuitemcheckbox", { name: /Custom/ }).click();
    const names = () => app.locator(".room-item .room-name").allTextContents();
    await expect.poll(names).toEqual(["general", "photos"]);
    const [a, b] = await app.locator(".room-item").evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return [r.left + 80, r.top + r.height / 2] as [number, number];
      }),
    );
    await press(app, '[data-room-id="!general:x"]', [a, [a[0], a[1] + 20], [b[0], b[1] + 20], [b[0], b[1] + 30]], 400);
    await expect.poll(names).toEqual(["photos", "general"]);
    // Dropping did not open a room.
    await expect(app.locator(".main")).toBeHidden();
  });

  test("a long press on a message opens a sheet with its actions", async ({ app }) => {
    await openGeneral(app);
    const longPress = () =>
      app.locator(".message", { hasText: "bring the mint" }).dispatchEvent("contextmenu", { clientX: 200, clientY: 630 });
    await longPress();
    const sheet = app.locator(".context-menu.sheet");
    await expect(sheet).toBeVisible();
    for (const name of ["Reply", "Edit", "Copy text", "Forward"]) {
      await expect(sheet.getByRole("menuitem", { name, exact: true })).toBeVisible();
    }
    await expect(sheet.getByRole("group", { name: "React" }).locator('[aria-label="More reactions"]')).toBeVisible();
    // A follow-up message shows no time in the list: the sheet says when it was sent.
    await expect(sheet).toContainText(/\d{1,2}:\d{2}/);
    await sheet.getByRole("menuitem", { name: "Reply", exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect(app.locator(".composer-context")).toBeVisible();

    // Reacting from the sheet.
    await longPress();
    const before = (await fake.calls(app, "toggle_reaction")).length;
    await sheet.getByRole("group", { name: "React" }).locator("button").first().click();
    await expect(sheet).toBeHidden();
    await expect.poll(async () => (await fake.calls(app, "toggle_reaction")).length).toBe(before + 1);
  });

  test("the reaction picker is a sheet along the bottom and leaves the keyboard closed", async ({ app }) => {
    await openGeneral(app);
    await app.locator(".message", { hasText: "bring the mint" }).dispatchEvent("contextmenu", { clientX: 200, clientY: 630 });
    await app.locator(".context-menu.sheet").getByRole("group", { name: "React" }).locator('[aria-label="More reactions"]').click();
    const picker = app.locator(".floating-picker");
    await expect(picker).toBeVisible();
    await app.waitForTimeout(300);
    const box = (await picker.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBe(390);
    expect(Math.round(box.y + box.height)).toBe(780);
    await expect(picker.getByPlaceholder("Search emoji")).not.toBeFocused();
  });

  test("tapping outside a sheet closes it without touching what is below", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "photos" }).dispatchEvent("contextmenu", { clientX: 100, clientY: 240 });
    await expect(app.locator(".context-menu.sheet")).toBeVisible();
    // Right over the "general" row.
    const general = (await app.locator(".room-item", { hasText: "general" }).boundingBox())!;
    await app.mouse.click(general.x + 60, general.y + general.height / 2);
    await expect(app.locator(".context-menu")).toBeHidden();
    await expect(app.locator(".main")).toBeHidden();
  });

  test("Enter starts a new line; the send button sends and keeps the keyboard up", async ({ app }) => {
    await openGeneral(app);
    const box = app.getByPlaceholder("Message #general");
    await box.click();
    await box.pressSequentially("first line");
    await box.press("Enter");
    await box.pressSequentially("second line");
    expect(await fake.calls(app, "send_message")).toHaveLength(0);
    await expect(box).toHaveValue("first line\nsecond line");
    await app.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => fake.calls(app, "send_message").then((c) => c.length)).toBe(1);
    await expect(box).toHaveValue("");
    await expect(box).toBeFocused();
  });

  test("settings are usable and show the phone wording", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".tabbar").getByRole("button", { name: "Settings" }).click();
    await app.getByRole("button", { name: /^Notifications/ }).click();
    await expect(app.getByText("Stay connected in the background")).toBeVisible();
    await expect(app.getByText("Get messages while Hearth is closed", { exact: true })).toBeVisible();
    await expect(app.getByText("system tray")).toHaveCount(0);
    await app.getByRole("button", { name: "Back to settings" }).click();
    await app.getByRole("button", { name: /About/ }).click();
    await expect(app.getByRole("button", { name: "Check for updates" })).toBeVisible();
  });
});

test.describe("phone settings", () => {
  test.use({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36",
  });

  test("open as a list of sections, one section at a time, and the back button walks out", async ({ app }) => {
    await openApp(app);
    await app.locator(".tabbar").getByRole("button", { name: "Settings" }).click();
    const screen = app.getByRole("dialog", { name: "Settings" });
    await expect(screen.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Sessions" })).toBeVisible();
    await screen.getByRole("button", { name: "Sessions" }).click();
    await expect(screen.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Key backup" })).toBeHidden();
    await app.screenshot({ path: "test-results/mobile-settings-page.png" });

    // The system back button: first the section, then the settings.
    await app.goBack();
    await expect(screen.getByRole("button", { name: "Key backup" })).toBeVisible();
    await app.goBack();
    await expect(screen).toBeHidden();
    await expect(app.locator(".sidebar")).toBeVisible();
  });

  test("closing with the button leaves no step behind for the back button", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click();
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    // Settings opened over the room.
    await app.evaluate(() => (document.querySelector('.tabbar button:nth-child(3)') as HTMLElement).click());
    const screen = app.getByRole("dialog", { name: "Settings" });
    await screen.getByRole("button", { name: "Sessions" }).click();
    await screen.getByRole("button", { name: "Back to settings" }).click();
    await screen.locator(".settings-phone-header").getByRole("button", { name: "Close settings" }).click();
    await expect(screen).toBeHidden();
    // Still in the room; one back leaves it.
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    await app.goBack();
    await expect(app.locator(".main")).toBeHidden();
  });
});

test.describe("the phone's back button", () => {
  test.use({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36",
  });

  test("back closes the More sheet and then the member list, not the room", async ({ app }) => {
    await openGeneral(app);
    await app.getByRole("button", { name: "Room actions" }).click();
    await expect(app.locator(".header-actions.more-open")).toBeVisible();
    await app.goBack();
    await expect(app.locator(".header-actions.more-open")).toHaveCount(0);
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();

    await app.getByRole("button", { name: /^Member list/ }).click();
    await expect(app.locator('.thread-panel[aria-label="Members"]')).toBeVisible();
    await app.goBack();
    await expect(app.locator('.thread-panel[aria-label="Members"]')).toHaveCount(0);
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    await app.goBack();
    await expect(app.locator(".main")).toBeHidden();
  });

  test("closes a sheet over a room, then leaves the room", async ({ app }) => {
    await openGeneral(app);
    await app.locator(".message", { hasText: "bring the mint" }).dispatchEvent("contextmenu", { clientX: 200, clientY: 630 });
    await expect(app.locator(".context-menu.sheet")).toBeVisible();
    await app.goBack();
    await expect(app.locator(".context-menu")).toBeHidden();
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    await app.goBack();
    await expect(app.locator(".main")).toBeHidden();
  });

  test("closes a dialog, and one closed by its button leaves no step behind", async ({ app }) => {
    await openGeneral(app);
    await app.getByRole("button", { name: "Room actions" }).click();
    await app.locator(".header-actions").getByRole("button", { name: "Invite people" }).click();
    const dialog = app.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await app.goBack();
    await expect(dialog).toBeHidden();
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();

    await app.getByRole("button", { name: "Room actions" }).click();
    await app.locator(".header-actions").getByRole("button", { name: "Invite people" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
    // One back leaves the room: nothing was left over from the dialog.
    await app.goBack();
    await expect(app.locator(".main")).toBeHidden();
  });

  test("a menu action that opens a dialog: back closes the dialog only", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click();
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    await app.getByRole("button", { name: "Room actions" }).click();
    await app.locator(".header-actions").getByRole("button", { name: "Room settings" }).click();
    const dialog = app.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await app.goBack();
    await expect(dialog).toBeHidden();
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
  });

  test("the pack store opened from the settings closes on back, back in the list", async ({ app }) => {
    await openApp(app);
    await app.locator(".tabbar").getByRole("button", { name: "Settings" }).click();
    await app.getByRole("button", { name: "Stickers & emoji" }).click();
    await app.getByRole("button", { name: "Open the pack store" }).click();
    await expect(app.getByRole("dialog", { name: "Sticker packs" })).toBeVisible();
    await app.goBack();
    await expect(app.getByRole("dialog", { name: "Sticker packs" })).toBeHidden();
    await expect(app.locator(".sidebar")).toBeVisible();
    await expect(app.getByRole("dialog", { name: "Settings" })).toBeHidden();
  });
});

test.describe("updates", () => {
  async function openAbout(app: Page) {
    await openApp(app);
    await app.locator(".tabbar").getByRole("button", { name: "Settings" }).click();
    await app.getByRole("button", { name: "About" }).click();
  }

  test("downloads a newer APK, and offers it again if the installer is dismissed", async ({ app }) => {
    await openAbout(app);
    await fake.answer(app, "check_apk_update", "1.99.0");
    await fake.answer(app, "install_apk_update", null);
    await fake.hold(app, "install_apk_update");
    await app.getByRole("button", { name: "Check for updates" }).click();
    await expect(app.getByText("A new version is available.")).toBeVisible();
    // Back to the room list: the banner is there, with the same choice.
    await app.goBack();
    await app.goBack();
    const banner = app.locator(".banner");
    await expect(banner).toContainText("Hearth 1.99.0 is available.");

    await banner.getByRole("button", { name: "Update", exact: true }).click();
    await fake.waiting(app, "install_apk_update");
    await fake.emit(app, "apk-update-progress", 42);
    await expect(banner).toContainText("Downloading the update (42%). Android will then ask you to install it.");
    expect(await fake.calls(app, "install_apk_update")).toEqual([{ version: "1.99.0" }]);

    await fake.unhold(app, "install_apk_update");
    await expect(banner.getByRole("button", { name: "Update", exact: true })).toBeVisible();
    expect(await fake.listeners(app, "apk-update-progress")).toBe(0);
  });

  test("says when there is nothing newer, and when the download fails", async ({ app }) => {
    await openAbout(app);
    await fake.answer(app, "check_apk_update", null);
    await app.getByRole("button", { name: "Check for updates" }).click();
    await expect(app.getByText("You're on the latest version.")).toBeVisible();

    await fake.answer(app, "check_apk_update", "1.99.0");
    await fake.fail(app, "install_apk_update", "connection lost");
    await app.getByRole("button", { name: "Check for updates" }).click();
    // The settings cover the banner, so they show the download themselves.
    await fake.hold(app, "install_apk_update");
    const about = app.locator(".chat");
    await about.getByRole("button", { name: "Update", exact: true }).click();
    await expect(about.getByText("Downloading the update…")).toBeVisible();
    await fake.unhold(app, "install_apk_update");
    await expect(app.getByText("Could not update: connection lost")).toBeVisible();
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });
    test(`list and conversation in ${scheme}`, async ({ app }) => {
      await openApp(app);
      await app.getByRole("button", { name: "Garden Club", exact: true }).click();
      await app.screenshot({ path: `test-results/mobile-list-${scheme}.png` });
      await app.locator(".room-item", { hasText: "general" }).first().click();
      await expect(app.getByText("I'll bring the mint.")).toBeVisible();
      await app.screenshot({ path: `test-results/mobile-room-${scheme}.png` });
      // Text must stay readable against its background in both themes.
      const bg = await app.evaluate(() => getComputedStyle(document.querySelector(".main")!).backgroundColor);
      expect(bg).toBe(scheme === "dark" ? "rgb(49, 51, 56)" : "rgb(255, 255, 255)");
    });
  });
}

test("sends a picked picture as base64, which is all Android's webview can pass", async ({ app }) => {
  await openGeneral(app);
  await app.locator('input[type="file"]').setInputFiles({
    name: "photo.png", mimeType: "image/png", buffer: Buffer.from([0, 255, 137, 80]),
  });
  await expect(app.locator(".staged")).toHaveCount(1);
  await app.locator(".send-button").click();
  await expect(app.locator(".staged")).toHaveCount(0);
  expect(await fake.calls(app, "send_file_bytes")).toEqual([{ base64: "AP+JUA==" }]);
  expect(await fake.callHeaders(app, "send_file_bytes")).toEqual([
    expect.objectContaining({ "x-filename": "photo.png", "x-mime": "image/png" }),
  ]);
});

test("a file too large for the webview to read is refused, not sent empty", async ({ app }) => {
  await openGeneral(app);
  // What Chromium does past its longest string: no error, an empty result.
  await app.evaluate(() => {
    FileReader.prototype.readAsDataURL = function () {
      Object.defineProperty(this, "result", { value: "" });
      setTimeout(() => this.dispatchEvent(new ProgressEvent("load")));
    };
  });
  await app.locator('input[type="file"]').setInputFiles({
    name: "film.mp4", mimeType: "video/mp4", buffer: Buffer.from("film"),
  });
  await app.locator(".send-button").click();
  await expect(app.getByText("This file is too large to send from this device")).toBeVisible();
  await expect(app.locator(".staged")).toHaveCount(1);
  expect(await fake.calls(app, "send_file_bytes")).toEqual([]);
});

test("profile and room pictures go as base64 too", async ({ app }) => {
  const picture = { name: "me.png", mimeType: "image/png", buffer: Buffer.from([0, 255, 137, 80]) };
  await openGeneral(app);
  await app.getByRole("button", { name: "Room actions" }).click();
  await app.getByRole("button", { name: "Room settings" }).click();
  const room = app.getByRole("dialog", { name: "Room settings" });
  await room.locator('input[type="file"]').setInputFiles(picture);
  await expect.poll(() => fake.calls(app, "set_room_avatar")).toEqual([{ base64: "AP+JUA==" }]);

  await openApp(app);
  await app.getByRole("button", { name: "Garden Club", exact: true }).click();
  await app.locator(".tabbar").getByRole("button", { name: "Settings" }).click();
  await app.getByRole("button", { name: /^My account/ }).click();
  await app.locator(".account-card input[type=file]").setInputFiles(picture);
  await app.getByRole("button", { name: "Save picture" }).click();
  await expect.poll(() => fake.calls(app, "set_own_avatar")).toEqual([{ base64: "AP+JUA==" }]);
});
