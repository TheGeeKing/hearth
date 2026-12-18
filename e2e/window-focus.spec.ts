import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp, openRoom } from "./fixtures";

const inside = (dialog: Locator) => dialog.evaluate((d) => d.contains(document.activeElement));

type Opener = { name: string; button?: (page: Page) => Locator; keys?: string };

/** Windows opened by a button, which gets the keyboard back, and by a shortcut. */
const WINDOWS: Opener[] = [
  { name: "Settings", button: (p) => p.getByRole("button", { name: "Settings", exact: true }) },
  { name: "New room", button: (p) => p.locator(".sidebar").getByTitle("Create a room") },
  { name: "Join or explore rooms", button: (p) => p.getByRole("button", { name: "Explore public rooms" }) },
  { name: "Invite to general", button: (p) => p.locator(".timeline-header").getByTitle("Invite people") },
  { name: "Room settings", button: (p) => p.locator(".timeline-header").getByTitle("Room settings") },
  { name: "Go to", keys: "Control+k" },
  { name: "Keyboard shortcuts", keys: "Control+/" },
];

test.describe("windows and the keyboard", () => {
  test.beforeEach(async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
  });

  for (const { name, button, keys } of WINDOWS) {
    test(`${name}: the keyboard goes in, stays in whichever way Tab goes, and comes back`, async ({ app }) => {
      const dialog = app.getByRole("dialog", { name, exact: true });
      const opener = button?.(app);
      const composer = app.getByPlaceholder("Message #general");
      if (opener) {
        await opener.focus();
        await app.keyboard.press("Enter");
      } else {
        await composer.focus();
        await app.keyboard.press(keys!);
      }
      await expect(dialog).toBeVisible();
      await expect.poll(() => inside(dialog)).toBe(true);
      for (const key of ["Tab", "Shift+Tab"]) {
        for (let i = 0; i < 40; i++) {
          await app.keyboard.press(key);
          expect(await inside(dialog), `${key} number ${i + 1} left the window`).toBe(true);
        }
      }
      await app.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(opener ?? composer).toBeFocused();
    });
  }
});
