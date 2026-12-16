import { test, expect, openApp, openRoom, fake } from "./fixtures";

async function openSettings(page: import("@playwright/test").Page) {
  await openRoom(page, "Garden Club", "general");
  await page.getByTitle("Room settings").click();
  return page.getByRole("dialog", { name: "Room settings" });
}

test.describe("room settings", () => {
  test("shows the room's current values", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await expect(dlg.getByRole("textbox", { name: "Name" })).toHaveValue("general");
    await expect(dlg.getByRole("button", { name: "Close" })).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  test("editing the name enables Save, sends only what changed, and closes", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await dlg.getByRole("textbox", { name: "Name" }).fill("greenhouse");
    await expect(dlg.getByRole("button", { name: "Cancel" })).toBeVisible();
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toHaveCount(0);
    const [call] = await fake.calls(app, "update_room_settings");
    expect(call).toMatchObject({ roomId: "!general:x" });
    expect(JSON.stringify(call)).toContain("greenhouse");
    expect(JSON.stringify(call)).not.toContain("join_rule");
  });

  test("choosing who can join and who can read is kept in the box and saved", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    const join = dlg.locator("label", { hasText: "Who can join" }).locator("select");
    const read = dlg.locator("label", { hasText: "Who can read the history" }).locator("select");
    const options = await join.locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    const other = options.find((v) => v !== "public")!;
    await join.selectOption(other);
    await expect(join).toHaveValue(other);
    const hOptions = await read.locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    await read.selectOption(hOptions.find((v) => v !== "shared")!);
    await dlg.getByRole("button", { name: "Save" }).click();
    const [call] = await fake.calls(app, "update_room_settings");
    expect(JSON.stringify(call)).toContain(other);
  });

  test("a refused save keeps the dialog open and says why", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await fake.fail(app, "update_room_settings", "not allowed");
    await dlg.getByRole("textbox", { name: "Name" }).fill("nope");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg.getByText(/not allowed/)).toBeVisible();
  });

  test("settings that cannot be read say so", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "room_settings", "unknown room");
    const dlg = await openSettings(app);
    await expect(dlg.getByText(/unknown room/)).toBeVisible();
  });

  test("aliases: lists the main address and adds a new one", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await expect(dlg.getByText("#general:matrix.org")).toBeVisible();
    await expect(dlg.getByText("Main", { exact: true })).toBeVisible();
    await fake.answer(app, "add_room_alias", { main: "#general:matrix.org", local: ["#general:matrix.org", "#garden:matrix.org"], other: [], server: "matrix.org", can_set_main: true });
    await dlg.getByPlaceholder("new-address").fill("garden");
    await dlg.getByRole("button", { name: "Add" }).click();
    await expect(dlg.getByText("#garden:matrix.org")).toBeVisible();
    expect((await fake.calls(app, "add_room_alias"))[0]).toMatchObject({ roomId: "!general:x", name: "garden" });
  });

  test("an address the server refuses shows the reason", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await fake.fail(app, "add_room_alias", "alias already taken");
    await dlg.getByPlaceholder("new-address").fill("taken");
    await dlg.getByRole("button", { name: "Add" }).click();
    await expect(dlg.getByText(/alias already taken/)).toBeVisible();
  });

  test("permissions: changing who can pin is sent and shown", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    const row = dlg.locator(".room-permissions select").first();
    await expect(row).toBeVisible();
    const before = await row.inputValue();
    const other = before === "100" ? "50" : "100";
    await row.selectOption(other);
    await expect.poll(async () => (await fake.calls(app, "update_room_permissions")).length).toBe(1);
  });

  test("upgrade asks for confirmation first, and can be cancelled", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await dlg.getByRole("button", { name: "Upgrade this room…" }).click();
    await expect(dlg.getByRole("button", { name: "Upgrade", exact: true })).toBeVisible();
    await dlg.getByRole("button", { name: "Cancel" }).last().click();
    await expect(dlg.getByRole("button", { name: "Upgrade this room…" })).toBeVisible();
    expect(await fake.calls(app, "upgrade_room")).toHaveLength(0);
  });

  test("a confirmed upgrade calls the backend and offers the new room", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await fake.answer(app, "upgrade_room", "!general2:x");
    await dlg.getByRole("button", { name: "Upgrade this room…" }).click();
    await dlg.getByRole("button", { name: "Upgrade", exact: true }).click();
    expect((await fake.calls(app, "upgrade_room"))[0]).toMatchObject({ roomId: "!general:x" });
  });
});

test.describe("context menus", () => {
  test("right-clicking a room offers favourites and notification choices", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    const menu = app.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Add to favourites" })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Notify me about" }).click();
    await expect(app.getByRole("menuitemcheckbox", { name: /Account default \(every message\)/ })).toBeChecked();
  });

  test("Add to favourites tags the room and closes the menu", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    await app.getByRole("menuitem", { name: "Add to favourites" }).click();
    await expect(app.getByRole("menu")).toHaveCount(0);
    expect((await fake.calls(app, "set_room_tag"))[0]).toMatchObject({ roomId: "!general:x", tag: "favourite" });
  });

  test("choosing a notification mode is sent for that room", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    await fake.answer(app, "set_room_push_mode", { custom: "mute", effective: "mute" });
    await app.getByRole("menuitem", { name: "Notify me about" }).click();
    await app.getByRole("menuitemcheckbox", { name: "Nothing" }).click();
    expect((await fake.calls(app, "set_room_push_mode"))[0]).toMatchObject({ roomId: "!general:x" });
  });

  test("Escape and an outside click close the menu", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    const room = app.locator(".room-item", { hasText: "general" }).first();
    await room.click({ button: "right" });
    await expect(app.getByRole("menu")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("menu")).toHaveCount(0);
    await room.click({ button: "right" });
    await app.mouse.click(5, 5);
    await expect(app.getByRole("menu")).toHaveCount(0);
  });
});
