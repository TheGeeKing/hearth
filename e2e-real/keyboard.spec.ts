import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { App } from "./app";
import { composer, makeRoom, openRoom, waitForEvents, roomRow } from "./ui";
import type { Loc } from "./ui-types";

// Real key presses of the operating system, with the keyboard of a French person. The browser's
// own key events (the driver's) have no AltGraph, so only this proves it. The window is brought
// onto the screen and given the focus, and `altgr.ps1` stops typing as soon as the window in
// front is not the test's. Runs only with `pnpm e2e:real --os-input`.
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "altgr.ps1");
const OS_INPUT = process.env.HEARTH_E2E_OS_INPUT === "1";

/** Type keys into the window of the app. Throws (typing nothing more) if it is not in front. */
function type(app: App, hwnd: number, keys: string, click?: { x: number; y: number }) {
  const done = spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-ProcessId", String(app.pid), "-Window", String(hwnd), "-Keys", keys, ...(click ? ["-ClickX", String(click.x), "-ClickY", String(click.y)] : [])],
    { encoding: "utf8", timeout: 60_000 },
  );
  // Where the keyboard was, as the script saw it.
  if (done.stderr) console.log(done.stderr.trim());
  if (done.status !== 0) throw new Error(`altgr.ps1 stopped (${done.status}): ${done.stderr}`);
}

/** The middle of an element, in device pixels from the top left of the page. */
async function middleOf(page: Page, target: Loc) {
  const at = (await (target as Locator).boundingBox())!;
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  return { x: Math.round((at.x + at.width / 2) * ratio), y: Math.round((at.y + at.height / 2) * ratio) };
}

test.describe("[5] AltGr", () => {
  // Windows only: the keys are sent with SendInput (altgr.ps1) to the window on the screen. On Linux the
  // same would be xdotool on Xvfb, which is not built yet.
  test.skip(process.platform !== "win32", "types real keys through Windows SendInput (altgr.ps1); no Linux version yet");
  test.skip(!OS_INPUT, "types real keys: run with pnpm e2e:real --os-input");

  test("[5] AltGr types @ # { [ | \\ and ~ and triggers no shortcut", async ({ aliceApp: alice }) => {
    const first = await makeRoom(alice.matrix, "Keys one", false);
    const second = await makeRoom(alice.matrix, "Keys two", false);
    await expect.poll(() => alice.matrix.joinedRooms()).toHaveLength(2);
    // Windows only (see the skip below): the page is Playwright's.
    const page = alice.app.page as Page;
    await openRoom(alice.app, first);
    const heading = page.locator(".timeline-header").getByRole("heading");
    const named = await heading.first().innerText();

    const hwnd = await alice.app.invoke<number | null>("e2e_to_screen");
    try {
      expect(hwnd, "the window's handle").toBeTruthy();
      // The window takes its place on the screen before any key goes.
      await expect.poll(async () => (await alice.app.invoke<[number, number, boolean] | null>("e2e_window"))?.[0]).toBeGreaterThan(-1000);

      // AltGr + 0 3 4 5 6 8 type @ # { [ | \, AltGr + 2 is the dead key of ~, which Space finishes.
      const box = composer(page);
      await box.click();
      type(alice.app, hwnd!, "altgr+0,altgr+3,altgr+4,altgr+5,altgr+6,altgr+8,altgr+2,space", await middleOf(page, box));
      await expect(box).toHaveValue("@#{[|\\~");
      // No window opened, and the room is the same.
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(await heading.first().innerText()).toBe(named);
      await box.press("Enter");
      const [sent] = await waitForEvents(alice.matrix, first, alice.user.userId, 1);
      expect(sent.content.body).toBe("@#{[|\\~");

      // The same keys with the left Alt do change the room (Alt+Down: the next one); AltGr+Down does not.
      await box.click();
      type(alice.app, hwnd!, "lalt+down", await middleOf(page, box));
      await expect.poll(async () => heading.first().innerText()).not.toBe(named);
      await roomRow(page, first).click();
      await expect.poll(async () => heading.first().innerText()).toBe(named);
      await composer(page).click();
      type(alice.app, hwnd!, "altgr+down", await middleOf(page, composer(page)));
      await page.waitForTimeout(500);
      expect(await heading.first().innerText()).toBe(named);
      expect(second).toBeTruthy();
    } finally {
      // Out of sight again, whatever happened.
      await alice.app.invoke("e2e_off_screen").catch(() => {});
    }
  });
});
