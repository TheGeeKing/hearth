import { test, expect, openApp, fake } from "./fixtures";

async function openSettings(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
}
const tab = (page: import("@playwright/test").Page, name: string) =>
  page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name, exact: true }).click();

test.describe("settings", () => {
  test("opens on the account page and closes with Escape", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await expect(app.getByRole("heading", { name: "My account" })).toBeVisible();
    await expect(app.getByText("@alex:matrix.org").first()).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  });

  test("desktop toggles are saved and the backend's answer is shown", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "Notifications & tray");
    const tray = app.getByRole("switch", { name: /system tray/i });
    await expect(tray).not.toBeChecked();
    await tray.check();
    await expect.poll(async () => (await fake.calls(app, "update_desktop_settings")).at(-1)).toMatchObject({ notifications: true, closeToTray: true });
    await expect(tray).toBeChecked();
  });

  test("turning the message search on or off says when it failed", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "Messages & search");
    await fake.fail(app, "start_search_index", "no key in the store");
    await app.getByRole("switch", { name: /Search your messages/ }).click();
    await expect(app.getByRole("alert")).toContainText("Could not change the message search: no key in the store");
  });

  test("a desktop setting the backend refuses shows why and keeps the old value", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "Notifications & tray");
    await fake.fail(app, "update_desktop_settings", "tray unavailable");
    const tray = app.getByRole("switch", { name: /system tray/i });
    await tray.click();
    await expect(app.getByText(/tray unavailable/)).toBeVisible();
    await expect(tray).not.toBeChecked();
  });

  test("account notification rules load, and a change is sent and shown", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "Notifications & tray");
    await expect(app.getByText("Account notification rules")).toBeVisible();
    await expect(app.locator(".keyword-chip")).toContainText("hearth");
    await fake.answer(app, "set_push_switch", { enabled: true, mentions: true, room_mentions: true, invites: true, reactions: true, room_upgrades: true, bot_notices: false, one_to_one: "all", group: "mentions", keywords: ["hearth"] });
    await app.getByRole("switch", { name: /Reactions/ }).check();
    await expect.poll(async () => (await fake.calls(app, "set_push_switch")).length).toBe(1);
    await expect(app.getByRole("switch", { name: /Reactions/ })).toBeChecked();
  });

  test("account notification rules that cannot load say why", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "push_settings", "homeserver said no");
    await openSettings(app);
    await tab(app, "Notifications & tray");
    await expect(app.getByText("Could not load the rules: homeserver said no")).toBeVisible();
  });

  test("sessions: lists devices, asks before signing one out", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "Sessions");
    await expect(app.getByText("Hearth on Windows")).toBeVisible();
    await expect(app.getByText("Old phone")).toBeVisible();
    await app.getByRole("button", { name: /Sign out all other/i }).click();
    await expect(app.getByText(/Sign out this session|sessions\? It will/)).toBeVisible();
    await app.getByRole("button", { name: "Cancel" }).click();
    expect(await fake.calls(app, "sign_out_devices")).toHaveLength(0);
  });

  test("sessions that cannot load say why", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "list_devices", "timeout");
    await openSettings(app);
    await tab(app, "Sessions");
    await expect(app.getByText("Could not load sessions: timeout")).toBeVisible();
  });

  test("key backup shows its state and each page of settings opens without errors", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "Key backup");
    await expect(app.getByText("Recovery", { exact: true })).toBeVisible();
    await expect(app.getByText("Active: this session backs up its keys")).toBeVisible();
    for (const name of ["Rooms & spaces", "GIFs", "Stickers & emoji", "About & updates"]) {
      await tab(app, name);
      await expect(app.getByRole("heading", { name })).toBeVisible();
    }
    await expect(app.getByText("1.11.0")).toBeVisible();
  });

  test("key backup that cannot be read says why", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "key_backup_status", "no keys");
    await openSettings(app);
    await tab(app, "Key backup");
    await expect(app.getByText("Could not read the backup state: no keys")).toBeVisible();
  });

  test("appearance and seen-by settings show on sample messages, without the backend", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "Appearance");
    const preview = app.locator(".chat-preview");
    await expect(preview.locator(".message")).toHaveCount(4);
    const fontSize = () => preview.locator(".message-body").first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    const before = await fontSize();
    await app.getByLabel("Text size").selectOption("larger");
    await expect.poll(fontSize).toBeGreaterThan(before);
    await app.getByRole("switch", { name: /Compact mode/ }).click();
    await expect(preview.locator(".message.group-start").first()).toHaveCSS("margin-top", "6px");
    await app.getByLabel("Theme").selectOption("light");
    await expect(app.locator("html")).toHaveAttribute("data-theme", "light");
    await tab(app, "Messages & search");
    await app.getByRole("combobox", { name: /^Seen by/ }).selectOption("text");
    await expect(preview).toContainText("Seen by Sam and Maya");
    expect(await fake.calls(app, "list_room_members")).toEqual([]);
  });

  test("GIF settings: the provider and rating are saved", async ({ app }) => {
    await openApp(app);
    await openSettings(app);
    await tab(app, "GIFs");
    await app.getByLabel("Content rating").selectOption("pg");
    await expect.poll(async () => (await fake.calls(app, "update_settings")).at(-1)).toMatchObject({ gifRating: "pg" });
  });
});
