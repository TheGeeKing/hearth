import type { Page } from "@playwright/test";
import { test, expect, openApp, fake } from "./fixtures";

const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
async function openPage(page: Page, name: string) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings(page).getByRole("button", { name, exact: true }).click();
  await expect(settings(page).getByRole("heading", { name, exact: true })).toBeVisible();
}

test.describe("the GIF keys", () => {
  const giphy = (page: Page) => settings(page).locator(".settings-key", { hasText: "GIPHY" });
  const klipy = (page: Page) => settings(page).locator(".settings-key", { hasText: "KLIPY" });

  test("a saved key is sent to its provider, and the field is emptied", async ({ app }) => {
    await openApp(app);
    await openPage(app, "GIFs");
    await expect(klipy(app)).toContainText("No key");
    await klipy(app).getByPlaceholder("Paste the API key").fill("klipy-test-key");
    await klipy(app).getByRole("button", { name: "Save" }).click();
    await expect(klipy(app)).toContainText("Key saved");
    await expect(klipy(app).getByPlaceholder("Replace the API key")).toHaveValue("");
    expect(await fake.calls(app, "set_gif_key")).toEqual([{ provider: "klipy", key: "klipy-test-key" }]);
  });

  test("a refused key says why and stays in the field", async ({ app }) => {
    await openApp(app);
    await openPage(app, "GIFs");
    await fake.fail(app, "set_gif_key", "That key was refused");
    await giphy(app).getByPlaceholder("Replace the API key").fill("wrong-key");
    await giphy(app).getByRole("button", { name: "Save" }).click();
    await expect(giphy(app).getByText("That key was refused")).toBeVisible();
    await expect(giphy(app).getByPlaceholder("Replace the API key")).toHaveValue("wrong-key");
    await expect(giphy(app)).toContainText("Key saved");
  });

  test("removing a key sends no key at all", async ({ app }) => {
    await openApp(app);
    await openPage(app, "GIFs");
    await giphy(app).getByRole("button", { name: "Remove" }).click();
    await expect(giphy(app)).toContainText("No key");
    expect(await fake.calls(app, "set_gif_key")).toEqual([{ provider: "giphy", key: null }]);
  });
});

test.describe("ignored people", () => {
  test("a list that could not be read says so, not that nobody is ignored", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "ignored_users", "The server did not answer");
    await openPage(app, "Privacy");
    await expect(settings(app).getByText(/Could not load the list: The server did not answer/)).toBeVisible();
    await expect(settings(app).getByText("You aren't ignoring anyone.")).toHaveCount(0);
  });
});
