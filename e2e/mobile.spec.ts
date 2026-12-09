import { test, expect, openApp, type Page } from "./fixtures";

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

async function openGeneral(app: Page) {
  await openApp(app);
  await app.getByRole("button", { name: "Garden Club", exact: true }).click();
  await app.locator(".room-item", { hasText: "general" }).first().click();
  await expect(app.getByText("I'll bring the mint.")).toBeVisible();
}

test.describe("phone layout", () => {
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
    await app.getByRole("button", { name: "More" }).click();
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

  test("settings are usable and show the phone wording", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".tabbar").getByRole("button", { name: "Settings" }).click();
    await app.getByRole("button", { name: /^Notifications/ }).click();
    await expect(app.getByText("Stay connected in the background")).toBeVisible();
    await expect(app.getByText("Get messages while Hearth is closed", { exact: true })).toBeVisible();
    await expect(app.getByText("system tray")).toHaveCount(0);
    await app.getByRole("button", { name: /About/ }).click();
    await expect(app.getByRole("button", { name: "Check for updates" })).toHaveCount(0);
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
