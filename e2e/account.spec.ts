import { test, expect, openApp, fake } from "./fixtures";

const me = { account_id: "a1", user_id: "@alex:matrix.org", device_id: "HEARTH", homeserver: "https://matrix.org", session_ended: false };
const signedOut = (page: import("@playwright/test").Page) =>
  page.addInitScript(() => (window as any).__fake.answer("restore_session", null));

test.describe("signing in", () => {
  test("with no saved session the login screen shows", async ({ app }) => {
    await signedOut(app);
    await app.goto("/");
    await expect(app.getByRole("heading", { name: "Hearth" })).toBeVisible();
    await expect(app.getByPlaceholder("Homeserver, e.g. matrix.org")).toBeVisible();
  });

  test("a password sign-in checks the server, then enters the chat", async ({ app }) => {
    await signedOut(app);
    await app.addInitScript(() => {
      const f = (window as any).__fake;
      f.answer("check_homeserver", { homeserver: "https://example.org", login_flows: ["password"], supports_oauth: false });
    });
    await app.goto("/");
    await app.getByPlaceholder("Homeserver, e.g. matrix.org").fill("example.org");
    await app.getByRole("button", { name: "Continue" }).click();
    await app.getByPlaceholder("Username").fill("alex");
    await app.getByPlaceholder("Password").fill("not-a-real-password");
    await app.evaluate((u) => (window as any).__fake.answer("login_password", () => u), me);
    await app.getByRole("button", { name: "Sign in" }).click();
    await expect(app.getByRole("button", { name: "Garden Club" })).toBeVisible();
    expect((await fake.calls(app, "login_password"))[0]).toMatchObject({ server: "example.org", username: "alex" });
  });

  test("a server that cannot be reached says why", async ({ app }) => {
    await signedOut(app);
    await app.goto("/");
    await app.evaluate(() => (window as any).__fake.fail("check_homeserver", "no such host"));
    await app.getByPlaceholder("Homeserver, e.g. matrix.org").fill("nowhere.invalid");
    await app.getByRole("button", { name: "Continue" }).click();
    await expect(app.getByText(/no such host/)).toBeVisible();
  });

  test("a wrong password shows the error and clears the field", async ({ app }) => {
    await signedOut(app);
    await app.addInitScript(() => (window as any).__fake.answer("check_homeserver", { homeserver: "https://example.org", login_flows: ["password"], supports_oauth: false }));
    await app.goto("/");
    await app.evaluate(() => (window as any).__fake.fail("login_password", "Forbidden"));
    await app.getByPlaceholder("Homeserver, e.g. matrix.org").fill("example.org");
    await app.getByRole("button", { name: "Continue" }).click();
    await app.getByPlaceholder("Username").fill("alex");
    await app.getByPlaceholder("Password").fill("wrong");
    await app.getByRole("button", { name: "Sign in" }).click();
    await expect(app.getByText(/Forbidden/)).toBeVisible();
    await expect(app.getByPlaceholder("Password")).toHaveValue("");
  });

  test("a restore failure is explained on the login screen", async ({ app }) => {
    await app.addInitScript(() => (window as any).__fake.fail("restore_session", "keychain locked"));
    await app.goto("/");
    await expect(app.getByText(/Could not restore your session: keychain locked/)).toBeVisible();
  });
});

test.describe("accounts", () => {
  test("the switcher lists accounts and switches to another one", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "list_accounts", [
      { account_id: "a1", user_id: "@alex:matrix.org", active: true },
      { account_id: "a2", user_id: "@alex:example.org", active: false },
    ]);
    await fake.answer(app, "switch_account", { ...me, account_id: "a2", user_id: "@alex:example.org" });
    await app.getByTitle("Switch account").click();
    await expect(app.getByRole("menuitem", { name: "@alex:matrix.org (current)" })).toBeVisible();
    await app.getByRole("menuitem", { name: "@alex:example.org" }).click();
    await expect(app.getByText("@alex:example.org").first()).toBeVisible();
    expect((await fake.calls(app, "switch_account"))[0]).toMatchObject({ accountId: "a2" });
  });

  test("a switch that fails returns to the current account with a notice", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "list_accounts", [
      { account_id: "a1", user_id: "@alex:matrix.org", active: true },
      { account_id: "a2", user_id: "@alex:example.org", active: false },
    ]);
    await fake.fail(app, "switch_account", "token expired");
    await app.getByTitle("Switch account").click();
    await app.getByRole("menuitem", { name: "@alex:example.org" }).click();
    await expect(app.getByText(/Could not switch account: token expired/)).toBeVisible();
    await expect(app.getByRole("button", { name: "Garden Club" })).toBeVisible();
  });

  test("Add account opens the login screen with a way back", async ({ app }) => {
    await openApp(app);
    await app.getByTitle("Switch account").click();
    await app.getByRole("menuitem", { name: "Add account" }).click();
    await expect(app.getByPlaceholder("Homeserver, e.g. matrix.org")).toBeVisible();
    await app.getByRole("button", { name: /Back to your account/ }).click();
    await expect(app.getByRole("button", { name: "Garden Club" })).toBeVisible();
  });

  test("signing out falls back to the login screen when no account is left", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "logout", undefined);
    await fake.answer(app, "restore_session", null);
    await app.getByTitle("Switch account").click();
    await app.getByRole("menuitem", { name: "Sign out of this account" }).click();
    await expect(app.getByPlaceholder("Homeserver, e.g. matrix.org")).toBeVisible();
  });

  const ended = async (app: import("@playwright/test").Page) => {
    await openApp(app);
    await fake.answer(app, "check_homeserver", { homeserver: "https://matrix.org", login_flows: ["password"], supports_oauth: false });
    await fake.emit(app, "session-expired", "a1");
    const popup = app.getByRole("dialog", { name: "Your session has ended" });
    await expect(popup).toBeVisible();
    return popup;
  };

  test("an ended session opens a pop-up, and signing in again returns to the chat", async ({ app }) => {
    const popup = await ended(app);
    await fake.fail(app, "sign_in_again_password", "Wrong password.");
    await popup.getByLabel("Password").fill("wrong");
    await popup.getByRole("button", { name: "Sign in again" }).click();
    await expect(popup.getByText("4 attempts left.")).toBeVisible();
    await fake.answer(app, "sign_in_again_password", me);
    await popup.getByLabel("Password").fill("right");
    await popup.getByRole("button", { name: "Sign in again" }).click();
    await expect(popup).toBeHidden();
    await expect(app.getByRole("button", { name: "Garden Club" })).toBeVisible();
    expect(await fake.calls(app, "logout")).toHaveLength(0);
  });

  test("the pop-up of an ended session deletes the data once confirmed", async ({ app }) => {
    const popup = await ended(app);
    await fake.answer(app, "logout", undefined);
    await fake.answer(app, "restore_session", null);
    await popup.getByRole("button", { name: "Delete data" }).click();
    expect(await fake.calls(app, "logout")).toHaveLength(0);
    await app.getByRole("button", { name: "Delete and sign out" }).click();
    await expect(app.getByPlaceholder("Homeserver, e.g. matrix.org")).toBeVisible();
    expect(await fake.calls(app, "logout")).toHaveLength(1);
  });

  test("the pop-up put off leaves a reminder that opens it again", async ({ app }) => {
    const popup = await ended(app);
    await popup.getByRole("button", { name: "Not now" }).click();
    await expect(popup).toBeHidden();
    await app.getByRole("button", { name: /Your session has ended/ }).click();
    await expect(popup).toBeVisible();
  });
});

test("the account menu ends just above the panel, however many accounts there are", async ({ app }) => {
  await openApp(app);
  const panel = (await app.locator(".user-panel").boundingBox())!;
  for (const n of [1, 9]) {
    await fake.answer(app, "list_accounts", Array.from({ length: n }, (_, i) => ({ account_id: `a${i + 1}`, user_id: `@alex${i}:matrix.org`, active: i === 0 })));
    await app.getByTitle("Switch account").click();
    await expect(app.locator("body > .context-menu").getByText("Add account")).toBeVisible();
    const menu = (await app.locator("body > .context-menu").boundingBox())!;
    expect(Math.abs(menu.y + menu.height + 4 - panel.y)).toBeLessThanOrEqual(1);
    await app.keyboard.press("Escape");
  }
});
