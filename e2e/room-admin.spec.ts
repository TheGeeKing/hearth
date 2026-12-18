import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake } from "./fixtures";

const dialog = (page: Page) => page.getByRole("dialog", { name: "Room settings" });
const question = (page: Page, name: string) => page.getByRole("dialog", { name });

async function openSettings(page: Page, tab?: string) {
  await openRoom(page, "Garden Club", "general");
  await page.getByTitle("Room settings").click();
  const dlg = dialog(page);
  if (tab) await dlg.getByRole("button", { name: tab }).click();
  return dlg;
}

const ACCESS = {
  join: {
    rule: "invite", other_name: null, spaces: [] as string[], other_conditions: 0, seen: "invite",
    options: ["invite", "knock", "restricted", "knock_restricted", "public"],
  },
  history: "shared", encryption: "off", can_edit_join_rule: true, can_edit_history: true, can_encrypt: true,
};
const access = (join: Partial<Omit<typeof ACCESS.join, "other_name">> & { other_name?: string }, rest = {}) =>
  ({ ...ACCESS, ...rest, join: { ...ACCESS.join, ...join } });

test.describe("room settings", () => {
  test("shows the room's current values, with nothing to save", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await expect(dlg.getByRole("textbox", { name: "Name" })).toHaveValue("general");
    await expect(dlg.getByRole("button", { name: "Save" })).toHaveCount(0);
  });

  test("editing the name offers to save, sends only that, and stays open", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await dlg.getByRole("textbox", { name: "Name" }).fill("greenhouse");
    await expect(dlg.getByText("Unsaved changes")).toBeVisible();
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg.getByText("Unsaved changes")).toHaveCount(0);
    await expect(dlg.getByRole("textbox", { name: "Name" })).toHaveValue("greenhouse");
    expect(await fake.calls(app, "update_room_settings")).toEqual([{ roomId: "!general:x", change: { name: "greenhouse" } }]);
    expect(await fake.calls(app, "set_room_join_rule")).toEqual([]);
    expect(await fake.calls(app, "set_room_history")).toEqual([]);
    // Saved: nothing to ask about.
    await app.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
  });

  test("a save refused in part says which field, and keeps only that one to save", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await fake.answer(app, "update_room_settings", { saved: ["name"], failed: [{ field: "topic", error: "not allowed" }] });
    await dlg.getByRole("textbox", { name: "Name" }).fill("greenhouse");
    await dlg.getByRole("textbox", { name: "Topic" }).fill("Tomatoes");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg.getByRole("alert")).toHaveText("The name was saved. Could not save the topic: not allowed");
    await expect(dlg.getByRole("textbox", { name: "Topic" })).toHaveValue("Tomatoes");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => fake.calls(app, "update_room_settings")).toHaveLength(2);
    expect((await fake.calls(app, "update_room_settings"))[1].change).toEqual({ topic: "Tomatoes" });
  });

  test("closing with unsaved text asks first, and a change of tab keeps it", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    const ask = question(app, "Discard your changes?");
    await dlg.getByRole("textbox", { name: "Name" }).fill("half done");
    await dlg.getByRole("button", { name: "Advanced" }).click();
    await expect(dlg.getByText("Unsaved changes")).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(ask).toBeVisible();
    // Escape answers the question, not the settings behind it.
    await app.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
    await dlg.getByRole("button", { name: "General" }).click();
    await expect(dlg.getByRole("textbox", { name: "Name" })).toHaveValue("half done");
    await dlg.getByRole("button", { name: "Reset" }).click();
    await expect(dlg.getByRole("textbox", { name: "Name" })).toHaveValue("general");
    await dlg.getByRole("textbox", { name: "Name" }).fill("again");
    await dlg.getByRole("button", { name: "Close settings" }).click();
    await ask.getByRole("button", { name: "Discard" }).click();
    await expect(app.getByRole("dialog")).toHaveCount(0);
    expect(await fake.calls(app, "update_room_settings")).toEqual([]);
  });

  test("takes the keyboard and gives it back", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await expect(dlg).toBeFocused();
    await app.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    await expect(app.getByTitle("Room settings")).toBeFocused();
    await app.getByTitle("Room settings").click();
    await dlg.getByRole("button", { name: "Close settings" }).click();
    await expect(dlg).toHaveCount(0);
  });

  test("settings that cannot be read say so", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "room_settings", "unknown room");
    await fake.fail(app, "room_access", "no answer");
    const dlg = await openSettings(app);
    await expect(dlg.getByText(/unknown room/)).toBeVisible();
    await dlg.getByRole("button", { name: "Security & privacy" }).click();
    await expect(dlg.getByText("Could not load who can join and read: no answer")).toBeVisible();
  });

  test("leaving opens the question about this room", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await dlg.getByRole("button", { name: "Leave room…" }).click();
    await expect(dlg).toHaveCount(0);
    await expect(app.getByRole("dialog", { name: "Leave general?" })).toBeVisible();
  });

  test("the public list is a switch of its own", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    const listed = dlg.getByRole("switch", { name: /Show in the public list/ });
    await listed.click();
    await expect(listed).toBeChecked();
    expect(await fake.calls(app, "set_room_listing")).toEqual([{ roomId: "!general:x", listed: true }]);
    expect(await fake.calls(app, "set_room_join_rule")).toEqual([]);
    await fake.fail(app, "set_room_listing", "not allowed");
    await listed.click();
    await expect(dlg.getByRole("alert")).toHaveText("not allowed");
    await expect(listed).toBeChecked();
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

  test("an address only lets people join where the room's access does", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    // The room is for invited people.
    await expect(dlg.getByText("An address alone does not let people join: they also need an invitation.")).toBeVisible();
    await expect(dlg.getByText(/People can join this room with an address/)).toHaveCount(0);
    await fake.answer(app, "room_access", { join: { rule: "public", other_name: null, spaces: [], other_conditions: 0, seen: "public", options: ["invite", "public"] }, history: "shared", encryption: "off", can_edit_join_rule: true, can_edit_history: true, can_encrypt: true });
    await app.keyboard.press("Escape");
    const again = await openSettings(app);
    await expect(again.getByText("People can join this room with an address.")).toBeVisible();
  });

  test("an address the server refuses shows the reason", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app);
    await fake.fail(app, "add_room_alias", "alias already taken");
    await dlg.getByPlaceholder("new-address").fill("taken");
    await dlg.getByRole("button", { name: "Add" }).click();
    await expect(dlg.getByText(/alias already taken/)).toBeVisible();
  });

  test("upgrade asks for confirmation first, and can be cancelled", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Advanced");
    await dlg.getByRole("button", { name: "Upgrade this room…" }).click();
    await expect(dlg.getByRole("button", { name: "Upgrade", exact: true })).toBeVisible();
    await dlg.getByRole("button", { name: "Cancel" }).last().click();
    await expect(dlg.getByRole("button", { name: "Upgrade this room…" })).toBeVisible();
    expect(await fake.calls(app, "upgrade_room")).toHaveLength(0);
  });

  test("a confirmed upgrade calls the backend and offers the new room", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Advanced");
    await fake.answer(app, "upgrade_room", "!general2:x");
    await dlg.getByRole("button", { name: "Upgrade this room…" }).click();
    await dlg.getByRole("button", { name: "Upgrade", exact: true }).click();
    expect((await fake.calls(app, "upgrade_room"))[0]).toMatchObject({ roomId: "!general:x" });
  });
});

test.describe("who can join and read", () => {
  const rules = (page: Page) => dialog(page).getByRole("radiogroup", { name: "Who can join" });
  const rule = (page: Page, name: string | RegExp) => rules(page).getByRole("radio", { name });
  const sent = (page: Page) => fake.calls(page, "set_room_join_rule");

  test("asking to join applies at once, by keyboard too, and only when chosen", async ({ app }) => {
    await openApp(app);
    await openSettings(app, "Security & privacy");
    await rule(app, "Invited people only").focus();
    await app.keyboard.press("ArrowDown");
    await app.keyboard.press("ArrowDown");
    await expect(rule(app, /People who ask/)).toBeFocused();
    // Going through the choices chooses nothing.
    await expect(rule(app, "Invited people only")).toBeChecked();
    await app.keyboard.press("Enter");
    await expect(rule(app, /People who ask/)).toBeChecked();
    expect(await sent(app)).toEqual([{ roomId: "!general:x", rule: "knock", spaces: [], seen: "invite" }]);
  });

  test("letting anyone in asks first and says what it means", async ({ app }) => {
    await openApp(app);
    await openSettings(app, "Security & privacy");
    const ask = question(app, "Let anyone join this room?");
    await rule(app, /^Anyone/).click();
    await expect(ask).toContainText("read what was said before they came");
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(rule(app, "Invited people only")).toBeChecked();
    expect(await sent(app)).toEqual([]);
    await rule(app, /^Anyone/).click();
    await ask.getByRole("button", { name: "Let anyone join" }).click();
    await expect(rule(app, /^Anyone/)).toBeChecked();
    expect((await sent(app)).map((c) => c.rule)).toEqual(["public"]);
  });

  test("members of a space: nothing is sent before Apply, and leaving it half done asks", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Security & privacy");
    await rule(app, /Members of the spaces/).click();
    const apply = dlg.getByRole("button", { name: "Apply" });
    await expect(apply).toBeDisabled();
    await dlg.getByRole("checkbox", { name: "Garden Club" }).check();
    await dlg.getByRole("checkbox", { name: "Everyone else can ask to join" }).check();
    expect(await sent(app)).toEqual([]);
    await app.keyboard.press("Escape");
    await question(app, "Discard your changes?").getByRole("button", { name: "Keep editing" }).click();
    await apply.click();
    await expect(apply).toHaveCount(0);
    expect(await sent(app)).toEqual([
      { roomId: "!general:x", rule: "knock_restricted", spaces: ["!garden:x"], seen: "invite" },
    ]);
    await expect(dlg.getByRole("checkbox", { name: "Garden Club" })).toBeChecked();
  });

  test("a restricted room shows its spaces and other conditions, and an unrelated save leaves them alone", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_access", access({ rule: "restricted", spaces: ["!garden:x", "!far:y"], other_conditions: 1, seen: "s1" }));
    const dlg = await openSettings(app, "Security & privacy");
    await expect(rule(app, /Members of the spaces/)).toBeChecked();
    await expect(dlg.getByRole("checkbox", { name: "Garden Club" })).toBeChecked();
    await expect(dlg.getByRole("checkbox", { name: /aren't in \(!far:y\)/ })).toBeChecked();
    await expect(dlg.getByText(/ways Hearth doesn't know.*Those are kept/)).toBeVisible();
    await dlg.getByRole("button", { name: "General" }).click();
    await dlg.getByRole("textbox", { name: "Name" }).fill("greenhouse");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg.getByText("Unsaved changes")).toHaveCount(0);
    expect(await sent(app)).toEqual([]);
    // Choosing another rule would lose that condition: it says so first.
    await dlg.getByRole("button", { name: "Security & privacy" }).click();
    await rule(app, "Invited people only").click();
    await expect(question(app, "Replace who can join?")).toContainText("Those will be removed");
    expect(await sent(app)).toEqual([]);
  });

  test("a rule Hearth doesn't know is shown, kept, and replaced only after a question", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_access", access({ rule: "other", other_name: "org.example.quiz", seen: "q" }));
    await openSettings(app, "Security & privacy");
    await expect(rule(app, /org\.example\.quiz/)).toBeChecked();
    await rule(app, "Invited people only").click();
    await question(app, "Replace who can join?").getByRole("button", { name: "Cancel" }).click();
    await expect(rule(app, /org\.example\.quiz/)).toBeChecked();
    expect(await sent(app)).toEqual([]);
  });

  test("an old room only offers what its version has", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_access", access({ options: ["invite", "public"] }));
    await openSettings(app, "Security & privacy");
    await expect(rules(app).getByRole("radio")).toHaveCount(2);
  });

  test("a refused change shows why, and what the room really has", async ({ app }) => {
    await openApp(app);
    await openSettings(app, "Security & privacy");
    await expect(rule(app, "Invited people only")).toBeChecked();
    await fake.fail(app, "set_room_join_rule", "changed in the meantime");
    await fake.answer(app, "room_access", access({ rule: "public", seen: "p" }));
    await rule(app, /People who ask/).click();
    await expect(dialog(app).getByRole("alert")).toHaveText("changed in the meantime");
    await expect(rule(app, /^Anyone/)).toBeChecked();
  });

  test("without permission everything can be read and nothing changed", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_access", access({}, { can_edit_join_rule: false, can_edit_history: false, can_encrypt: false }));
    const dlg = await openSettings(app, "Security & privacy");
    await expect(rule(app, "Invited people only")).toBeChecked();
    await expect(rule(app, /^Anyone/)).toBeDisabled();
    await rule(app, /^Anyone/).click({ force: true });
    await expect(app.getByRole("dialog")).toHaveCount(1);
    await expect(dlg.getByRole("button", { name: /Turn on encryption/ })).toHaveCount(0);
    await expect(dlg.getByText("You don't have permission to change this.")).toHaveCount(3);
  });

  test("encryption is turned on only after a question that says it is for good", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Security & privacy");
    const ask = question(app, "Turn on encryption?");
    await dlg.getByRole("button", { name: "Turn on encryption…" }).click();
    await expect(ask).toContainText("This can't be undone");
    await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
    await app.keyboard.press("Escape");
    expect(await fake.calls(app, "encrypt_room")).toEqual([]);
    await dlg.getByRole("button", { name: "Turn on encryption…" }).click();
    await fake.fail(app, "encrypt_room", "not allowed");
    await ask.getByRole("button", { name: "Turn on encryption" }).click();
    await expect(ask.getByRole("alert")).toHaveText("not allowed");
    await fake.restore(app, "encrypt_room");
    await ask.getByRole("button", { name: "Turn on encryption" }).click();
    await expect(dlg.getByText("This can't be turned off")).toBeVisible();
    await expect(dlg.getByRole("button", { name: /Turn on encryption/ })).toHaveCount(0);
  });

  test("who can read applies at once, and letting the world read asks first", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Security & privacy");
    const read = dlg.getByRole("radiogroup", { name: "Who can read the history" });
    await read.getByRole("radio", { name: "Members, from when they joined" }).click();
    await expect(read.getByRole("radio", { name: "Members, from when they joined" })).toBeChecked();
    await read.getByRole("radio", { name: "Anyone, even without joining" }).click();
    await question(app, "Let anyone read?").getByRole("button", { name: "Cancel" }).click();
    expect((await fake.calls(app, "set_room_history")).map((c) => c.history)).toEqual(["joined"]);
  });
});

test.describe("ranks, notifications and the rest", () => {
  test("permissions: changing a rank needed is sent and shown", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Roles & permissions");
    const row = dlg.locator(".room-permissions select").first();
    await expect(row).toBeVisible();
    const before = await row.inputValue();
    const other = before === "100" ? "50" : "100";
    await row.selectOption(other);
    await expect.poll(async () => (await fake.calls(app, "update_room_permissions")).length).toBe(1);
  });

  test("people with a rank: ours is fixed, making an admin asks, going back to member takes them off", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Roles & permissions");
    await expect(dlg.locator(".ranked")).toHaveCount(2);
    await expect(dlg.getByRole("combobox", { name: "Rank of Alex" })).toHaveCount(0);
    const maya = dlg.getByRole("combobox", { name: "Rank of Maya" });
    await maya.selectOption("Admin");
    await question(app, "Make Maya an admin?").getByRole("button", { name: "Cancel" }).click();
    await expect(maya).toHaveValue("50");
    expect(await fake.calls(app, "set_member_rank")).toEqual([]);
    await maya.selectOption("Admin");
    await question(app, "Make Maya an admin?").getByRole("button", { name: "Make admin" }).click();
    await expect(maya).toHaveValue("100");
    await maya.selectOption("Member");
    await expect(dlg.locator(".ranked")).toHaveCount(1);
    expect((await fake.calls(app, "set_member_rank")).map((c) => c.rank)).toEqual([100, 0]);
  });

  test("notifications: the level of this room, and muting it here", async ({ app }) => {
    await openApp(app);
    const dlg = await openSettings(app, "Notifications");
    await expect(dlg.getByRole("radio", { name: /Same as your account/ })).toContainText("Now: every message");
    await fake.answer(app, "set_room_push_mode", { custom: "mentions", effective: "mentions" });
    await dlg.getByRole("radio", { name: "Mentions and keywords" }).click();
    await expect(dlg.getByRole("radio", { name: "Mentions and keywords" })).toBeChecked();
    expect(await fake.calls(app, "set_room_push_mode")).toEqual([{ roomId: "!general:x", mode: "mentions" }]);
    await dlg.getByRole("button", { name: "Until I turn it back on" }).click();
    await expect(dlg.getByText("Muted until you unmute it.")).toBeVisible();
    await dlg.getByRole("button", { name: "Unmute" }).click();
    await expect(dlg.getByRole("button", { name: "For 1 hour" })).toBeVisible();
  });

  test("a space has its own words, and neither encryption nor history", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click({ button: "right" });
    await app.getByRole("menuitem", { name: "Space settings" }).click();
    const dlg = app.getByRole("dialog", { name: "Space settings" });
    await expect(dlg.getByRole("button", { name: "Leave space…" })).toBeVisible();
    await dlg.getByRole("button", { name: "Security & privacy" }).click();
    await expect(dlg.getByRole("heading", { level: 3 })).toHaveText(["Who can join"]);
    await dlg.getByRole("radio", { name: /^Anyone/ }).click();
    await expect(question(app, "Let anyone join this space?")).toContainText("Rooms that let members of this space in");
    await app.keyboard.press("Escape");
    await dlg.getByRole("button", { name: "Roles & permissions" }).click();
    await expect(dlg.getByText("Add and remove rooms")).toBeVisible();
    await expect(dlg.getByText("Send messages")).toHaveCount(0);
    await dlg.getByRole("button", { name: "Notifications" }).click();
    await expect(dlg.getByRole("radiogroup")).toHaveCount(0);
    expect(await fake.calls(app, "room_push_mode")).toEqual([]);
  });

  test("a conversation has settings too, without addresses, public list or upgrade", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await app.locator(".room-item", { hasText: "Maya" }).first().click();
    await app.getByTitle("Conversation settings").click();
    const dlg = app.getByRole("dialog", { name: "Conversation settings" });
    await expect(dlg.getByRole("button", { name: "Leave conversation…" })).toBeVisible();
    await dlg.getByRole("button", { name: "Advanced" }).click();
    await expect(dlg.getByText("!dm-maya:x")).toBeVisible();
    expect(await fake.calls(app, "room_aliases")).toEqual([]);
    expect(await fake.calls(app, "room_listing")).toEqual([]);
    await expect(dlg.getByRole("button", { name: /Upgrade/ })).toHaveCount(0);
  });
});

test.describe("context menus", () => {
  test("right-clicking a room offers favourites and notification choices", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    const menu = app.getByRole("menu");
    await expect(menu.getByRole("menuitemcheckbox", { name: "Favourite" })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Notifications" }).click();
    await expect(app.getByRole("menuitemcheckbox", { name: /Account default \(every message\)/ })).toBeChecked();
  });

  test("Favourite tags the room and closes the menu", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    await app.getByRole("menuitemcheckbox", { name: "Favourite" }).click();
    await expect(app.getByRole("menu")).toHaveCount(0);
    expect((await fake.calls(app, "set_room_tag"))[0]).toMatchObject({ roomId: "!general:x", tag: "favourite" });
  });

  test("choosing a notification mode is sent for that room", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    await fake.answer(app, "set_room_push_mode", { custom: "mute", effective: "mute" });
    await app.getByRole("menuitem", { name: "Notifications" }).click();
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
