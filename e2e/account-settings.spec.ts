import { test, expect, openApp, openRoom, fake } from "./fixtures";
import type { Page } from "@playwright/test";
import { allSettings, pageLabel } from "../src/settings/pages";

const ME = "@alex:matrix.org";
const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
async function openPage(page: Page, name: string) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings(page).getByRole("button", { name, exact: true }).click();
  await expect(settings(page).getByRole("heading", { name, exact: true })).toBeVisible();
}
const panel = (page: Page) => page.locator(".user-panel");
const themeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const DARK = "rgb(49, 51, 56)";
const LIGHT = "rgb(255, 255, 255)";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test.describe("appearance", () => {
  test("the theme follows the system, live, until one is chosen", async ({ app }) => {
    await app.emulateMedia({ colorScheme: "light" });
    await openApp(app);
    expect(await background(app)).toBe(LIGHT);
    await app.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => background(app)).toBe(DARK);

    await openPage(app, "Appearance");
    await app.getByLabel("Theme").selectOption("light");
    await expect.poll(() => background(app)).toBe(LIGHT);
    await app.emulateMedia({ colorScheme: "light" });
    await app.getByLabel("Theme").selectOption("dark");
    await expect.poll(() => background(app)).toBe(DARK);
    // And back to the system's.
    await app.getByLabel("Theme").selectOption("system");
    await expect.poll(() => background(app)).toBe(LIGHT);
  });

  test("a chosen theme is there before the app has loaded", async ({ app }) => {
    await app.emulateMedia({ colorScheme: "dark" });
    await openApp(app);
    await openPage(app, "Appearance");
    await app.getByLabel("Theme").selectOption("light");
    await app.getByLabel("Text size").selectOption("large");
    await expect.poll(() => themeOf(app)).toBe("light");
    // The app itself never arrives: only what index.html does by itself counts.
    await app.route("**/assets/*.js", (route) => route.abort());
    await app.reload({ waitUntil: "domcontentloaded" });
    await expect(app.locator("#root")).toBeEmpty();
    expect(await app.evaluate(() => ({ ...document.documentElement.dataset }))).toEqual({
      theme: "light",
      text: "large",
      density: "cosy",
    });
  });

  test("text size and compact mode change the messages and stay", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    const body = app.locator(".message-body").first();
    const size = () => body.evaluate((el) => getComputedStyle(el).fontSize);
    const gap = () => app.locator(".message.group-start").first().evaluate((el) => getComputedStyle(el).marginTop);
    expect(await size()).toBe("15px");
    const cosy = parseInt(await gap());
    await openPage(app, "Appearance");
    await app.getByLabel("Text size").selectOption("larger");
    await app.getByRole("switch", { name: /Compact mode/ }).check();
    await app.keyboard.press("Escape");
    expect(await size()).toBe("19px");
    expect(parseInt(await gap())).toBeLessThan(cosy);
    await app.reload();
    await expect.poll(() => app.evaluate(() => document.documentElement.dataset.density)).toBe("compact");
  });

  test("a call takes the chosen theme, not the system's", async ({ app }) => {
    await app.emulateMedia({ colorScheme: "dark" });
    await openApp(app);
    await fake.answer(app, "start_call", { url: "about:blank", origin: "null" });
    await openPage(app, "Appearance");
    await app.getByLabel("Theme").selectOption("light");
    await app.keyboard.press("Escape");
    await openRoom(app, "Garden Club", "general");
    await app.getByRole("button", { name: /call/i }).first().click();
    await expect.poll(async () => (await fake.calls(app, "start_call")).at(-1)).toMatchObject({ dark: false });
  });
});

test.describe("my account", () => {
  test("the panel shows the display name, and a new one at once", async ({ app }) => {
    await openApp(app);
    await expect(panel(app).getByText("Alex", { exact: true })).toBeVisible();
    await openPage(app, "My account");
    const name = app.getByLabel("Display name");
    await expect(name).toHaveValue("Alex");
    await expect(app.getByRole("button", { name: "Save name" })).toHaveCount(0);
    await name.fill("Alexandra");
    await name.press("Enter");
    await expect(panel(app).getByText("Alexandra", { exact: true })).toBeAttached();
    expect(await fake.calls(app, "set_own_name")).toEqual([{ name: "Alexandra" }]);
    await expect(app.getByRole("button", { name: "Save name" })).toHaveCount(0);

    // Blank removes it: the user ID is what is left.
    await name.fill("");
    await app.getByRole("button", { name: "Save name" }).click();
    await expect(panel(app).getByText("alex", { exact: true })).toBeAttached();
  });

  test("a name the homeserver refuses is kept in the box, with the reason", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "set_own_name", "too many requests");
    await openPage(app, "My account");
    await app.getByLabel("Display name").fill("Alexandra");
    await app.getByRole("button", { name: "Save name" }).click();
    await expect(app.getByText("too many requests")).toBeVisible();
    await expect(app.getByLabel("Display name")).toHaveValue("Alexandra");
    await expect(panel(app).getByText("Alex", { exact: true })).toBeAttached();
  });

  test("a picture is previewed, then saved or not, and can be removed", async ({ app }) => {
    await openApp(app);
    await openPage(app, "My account");
    const pick = () =>
      app.locator(".account-card input[type=file]").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: PNG });
    await pick();
    await expect(app.getByAltText("The picture you picked")).toBeVisible();
    await app.locator(".account-card").getByRole("button", { name: "Cancel" }).click();
    await expect(app.getByAltText("The picture you picked")).toHaveCount(0);
    expect(await fake.calls(app, "set_own_avatar")).toHaveLength(0);

    await pick();
    await app.getByRole("button", { name: "Save picture" }).click();
    await expect(panel(app).locator("img")).toHaveCount(1);
    await app.getByRole("button", { name: "Remove picture" }).click();
    await expect(panel(app).locator("img")).toHaveCount(0);
  });

  test("the name and picture follow a switch of account", async ({ app }) => {
    await openApp(app);
    await app.evaluate(() => {
      const f = (window as any).__fake;
      f.answer("list_accounts", [
        { account_id: "a1", user_id: "@alex:matrix.org", active: true },
        { account_id: "a2", user_id: "@work:example.org", active: false },
      ]);
      f.answer("switch_account", { account_id: "a2", user_id: "@work:example.org", device_id: "D2", homeserver: "https://example.org", session_ended: false });
    });
    await openPage(app, "My account");
    await app.getByLabel("Display name").fill("Alexandra");
    await app.getByRole("button", { name: "Save name" }).click();
    await expect(panel(app).getByText("Alexandra")).toBeAttached();
    await app.keyboard.press("Escape");
    // The other account's profile is slow: nothing of the first one stands in for it.
    await fake.hold(app, "get_user_profile");
    await app.getByTitle("Switch account").click();
    await app.getByRole("menuitem", { name: /@work:example.org/ }).click();
    await expect(panel(app).getByText("work", { exact: true })).toBeVisible();
    await expect(panel(app).getByText("Alexandra")).toHaveCount(0);
    await fake.unhold(app, "get_user_profile");
  });

  test("an account managed by its provider gets a link instead of a password form", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "own_account", {
      can_change_name: false, can_change_avatar: true, can_change_password: false,
      provider_managed: true, management_url: "https://account.example.org/",
    });
    await openPage(app, "My account");
    await expect(app.getByRole("button", { name: "Open your account page" })).toBeVisible();
    await expect(app.getByRole("button", { name: "Change password" })).toHaveCount(0);
    await expect(app.getByLabel("Display name")).toBeDisabled();
  });
});

test.describe("changing the password", () => {
  const fill = async (page: Page, current: string, next: string, again = next) => {
    await page.getByLabel("Current password").fill(current);
    await page.getByLabel("New password", { exact: true }).fill(next);
    await page.getByLabel("New password, again").fill(again);
    await page.getByRole("button", { name: "Change password" }).click();
  };
  const open = async (page: Page) => {
    await openApp(page);
    await openPage(page, "My account");
    await page.getByRole("button", { name: "Change password" }).click();
  };
  const boxes = (page: Page) =>
    page.locator(".password-form input[type=password]").evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value));

  test("the other sessions stay signed in unless asked, and it says so", async ({ app }) => {
    await open(app);
    await expect(app.getByRole("switch", { name: /Sign out my other sessions/ })).not.toBeChecked();
    await fill(app, "old-test", "new-test");
    await expect(app.getByText("Password changed. Your other sessions are still signed in.")).toBeVisible();
    expect(await fake.calls(app, "change_password")).toEqual([
      { currentPassword: "old-test", newPassword: "new-test", signOutOthers: false },
    ]);
    await app.getByRole("button", { name: "Change password" }).click();
    expect(await boxes(app)).toEqual(["", "", ""]);

    await app.getByRole("switch", { name: /Sign out my other sessions/ }).check();
    await fill(app, "old-test", "new-test");
    await expect(app.getByText("Your other sessions were signed out.")).toBeVisible();
    expect((await fake.calls(app, "change_password")).at(-1)).toMatchObject({ signOutOthers: true });
  });

  test("a refusal says why, and nothing typed is left", async ({ app }) => {
    await open(app);
    await fake.fail(app, "change_password", "Your current password is not right");
    await fill(app, "old-test", "new-test");
    await expect(app.getByRole("alert")).toHaveText("Your current password is not right");
    expect(await boxes(app)).toEqual(["", "", ""]);
    expect(await app.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("-test");
  });

  test("two different new passwords are not sent", async ({ app }) => {
    await open(app);
    await fill(app, "old-test", "new-test", "new-tset");
    await expect(app.getByRole("alert")).toContainText("not the same");
    expect(await fake.calls(app, "change_password")).toHaveLength(0);
  });
});

test.describe("privacy", () => {
  test("someone ignored can be shown again", async ({ app }) => {
    await openApp(app);
    await openPage(app, "Privacy");
    await expect(app.getByText("@spam:bad.org")).toBeVisible();
    await app.getByRole("button", { name: "Stop ignoring spam" }).click();
    await expect(app.getByText("@spam:bad.org")).toHaveCount(0);
    await expect(app.getByText("@troll:bad.org")).toBeVisible();
    expect(await fake.calls(app, "stop_ignoring")).toEqual([{ userId: "@spam:bad.org" }]);

    await fake.fail(app, "stop_ignoring", "offline");
    await app.getByRole("button", { name: "Stop ignoring troll" }).click();
    await expect(app.getByText("offline")).toBeVisible();
    await expect(app.getByText("@troll:bad.org")).toBeVisible();
    await fake.restore(app, "stop_ignoring");
    await app.getByRole("button", { name: "Stop ignoring troll" }).click();
    await expect(app.getByText("You aren't ignoring anyone.")).toBeVisible();
  });

  test("private read receipts are off until asked, and stay off when refused", async ({ app }) => {
    await openApp(app);
    await openPage(app, "Privacy");
    const toggle = app.getByRole("switch", { name: /Private read receipts/ });
    await expect(toggle).not.toBeChecked();
    await fake.fail(app, "set_private_receipts", "Your homeserver doesn't support private read receipts");
    await toggle.click();
    await expect(app.getByText("Your homeserver doesn't support private read receipts")).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await fake.restore(app, "set_private_receipts");
    await toggle.click();
    await expect(toggle).toBeChecked();
    expect((await fake.calls(app, "set_private_receipts")).at(-1)).toEqual({ private: true });
  });
});

test.describe("finding a setting", () => {
  test("the search goes to the setting, by mouse or keyboard", async ({ app }) => {
    await openApp(app);
    await openPage(app, "My account");
    const box = app.getByRole("searchbox", { name: "Search settings" });
    await box.fill("dark");
    await box.press("Enter");
    await expect(app.getByRole("heading", { name: "Appearance" })).toBeVisible();
    await expect(app.getByLabel("Theme")).toBeFocused();

    await box.fill("blocked");
    await box.press("ArrowDown");
    await app.keyboard.press("Enter");
    await expect(app.getByRole("heading", { name: "Ignored people" })).toBeVisible();

    await box.fill("no such thing");
    await expect(app.getByText("No setting matches.")).toBeVisible();
    // Escape empties the search, then closes.
    await app.keyboard.press("Escape");
    await expect(box).toHaveValue("");
    await app.keyboard.press("Escape");
    await expect(settings(app)).toHaveCount(0);
    await expect(app.getByRole("button", { name: "Settings", exact: true })).toBeFocused();
  });

  test("every setting the search knows is on its page", async ({ app }) => {
    test.setTimeout(60_000);
    await openApp(app);
    await openPage(app, "My account");
    const box = app.getByRole("searchbox", { name: "Search settings" });
    for (const entry of allSettings) {
      await box.fill(`${entry.title} ${pageLabel(entry.page)}`);
      await settings(app).locator(".settings-result", { hasText: entry.title }).first().click();
      await expect(app.locator(".setting-found", { hasText: entry.title }).first(), entry.title).toBeVisible();
    }
  });
});

test.describe("on Linux", () => {
  test.use({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Safari/605.1.15" });

  test("settings don't speak of a Windows credential store", async ({ app }) => {
    await openApp(app);
    await openPage(app, "GIFs");
    await expect(app.getByText(/Keys are kept in your desktop's keyring/)).toBeVisible();
    await settings(app).getByRole("button", { name: "Messages & search" }).click();
    await expect(app.getByText(/with a key in your desktop's keyring/)).toBeVisible();
    await expect(settings(app).getByText(/Windows/)).toHaveCount(0);
  });
});

test("preferences saved by an older version keep their values", async ({ app }) => {
  const old = {
    roomSort: "az", roomOrder: ["!b:x", "!a:x"], spaceSort: "recent", spaceOrder: ["!garden:x"], animatedImages: "click",
    hideSpaceRooms: true, linkPreviews: false, encryptedLinkPreviews: true, encryptedPreviewNoticeDismissed: true,
    readByStyle: "text", readByAvatarSize: 19, sendTyping: false, searchIndex: false, searchHistory: false,
  };
  await app.addInitScript((p) => {
    if (!localStorage.getItem("prefs")) localStorage.setItem("prefs", JSON.stringify(p));
  }, old);
  await openApp(app);
  await openPage(app, "Privacy");
  await expect(app.getByRole("switch", { name: /typing/ })).not.toBeChecked();
  await expect(app.getByRole("switch", { name: /Show link previews/ })).not.toBeChecked();
  await expect(app.getByRole("switch", { name: /Link previews in encrypted/ })).toBeChecked();
  await settings(app).getByRole("button", { name: "Messages & search" }).click();
  await expect(app.getByRole("combobox", { name: /^Seen by/ })).toHaveValue("text");
  await settings(app).getByRole("button", { name: "Appearance" }).click();
  await app.getByRole("switch", { name: /Compact mode/ }).check();
  const now = await app.evaluate(() => JSON.parse(localStorage.getItem("prefs")!));
  // What is new since gets its default.
  expect(now).toEqual({ ...old, theme: "system", textSize: "default", compact: true, listFilter: "all", openImagesIn: "app", collapsedSpaces: [] });
});

test("the profile card and the panel name the same person", async ({ app }) => {
  await openApp(app);
  await app.getByTitle("Your profile").click();
  await expect(app.getByRole("dialog", { name: `Profile of ${ME}` }).getByRole("heading", { name: "Alex" })).toBeVisible();
});
