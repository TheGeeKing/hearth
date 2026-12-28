import { test, expect, openApp, openRoom, fake, message, timeline } from "./fixtures";

test.describe("rooms and the live timeline", () => {
  test("opening a room shows its messages, oldest first", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    // The heading comes before the messages, which are read only once below.
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    const bodies = await app.locator(".message .body, .msg .body, article").allInnerTexts();
    const text = bodies.join("\n");
    expect(text.indexOf("Send a photo")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Send a photo")).toBeLessThan(text.indexOf("The swap is on Saturday"));
    expect(text.indexOf("The swap is on Saturday")).toBeLessThan(text.indexOf("I'll bring the mint"));
    await expect(app.getByText("(edited)")).toBeVisible();
    expect(await fake.calls(app, "open_room")).toEqual([expect.objectContaining({ roomId: "!general:x" })]);
  });

  test("a new message, an edit and a removal show up without reloading", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    // The fake backend resets the timeline shortly after open_room; an update sent before that is wiped.
    await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    await timeline(app, "!general:x", [
      { op: "pushBack", value: message("$new", "@maya:matrix.org", "Maya", "Fresh from the backend") },
    ]);
    await expect(app.getByText("Fresh from the backend")).toBeVisible();
    await timeline(app, "!general:x", [
      { op: "set", index: 3, value: message("$new", "@maya:matrix.org", "Maya", "Fresh, then edited", { edited: true }) },
    ]);
    await expect(app.getByText("Fresh, then edited")).toBeVisible();
    await expect(app.getByText("Fresh from the backend")).toHaveCount(0);
    await timeline(app, "!general:x", [{ op: "remove", index: 3 }]);
    await expect(app.getByText("Fresh, then edited")).toHaveCount(0);
  });

  test("an update for another room does not touch this one", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await timeline(app, "!photos:x", [
      { op: "pushBack", value: message("$p", "@maya:matrix.org", "Maya", "Only for photos") },
    ]);
    await app.waitForTimeout(150);
    await expect(app.getByText("Only for photos")).toHaveCount(0);
  });

  test("switching rooms shows the other room and does not pile up listeners", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    const before = await fake.listeners(app, "timeline");
    for (let i = 0; i < 3; i++) {
      await app.locator(".room-item", { hasText: "photos" }).first().click();
      await expect(app.getByText("Look at these tomatoes")).toBeVisible();
      await app.locator(".room-item", { hasText: "general" }).first().click();
      await expect(app.getByText("I'll bring the mint.")).toBeVisible();
    }
    expect(await fake.listeners(app, "timeline")).toBe(before);
  });

  test("an unread room is marked, reading it tells the backend, and the mark goes when it says so", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    const photos = app.locator(".room-item", { hasText: "photos" }).first();
    await expect(photos).toHaveClass(/unread/);
    await photos.click();
    await expect(app.getByText("Look at these tomatoes")).toBeVisible();
    await expect.poll(async () => (await fake.calls(app, "mark_read")).length).toBeGreaterThan(0);
    // The backend answers with the room list as it is now.
    await app.evaluate(() => {
      const f = (window as any).__fake;
      f.emit("room-list", [{ op: "reset", values: f.rooms.map((r: any) => (r.room_id === "!photos:x" ? { ...r, unread_messages: 0, unread_notifications: 0 } : r)) }]);
    });
    await expect(photos).not.toHaveClass(/unread/);
  });

  test("a direct message with a mention shows a count", async ({ app }) => {
    await openApp(app);
    await app.evaluate(() => {
      const f = (window as any).__fake;
      f.emit("room-list", [{ op: "reset", values: f.rooms.map((r: any) => (r.is_dm ? { ...r, unread_notifications: 4, unread_messages: 4 } : r)) }]);
    });
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await expect(app.locator(".room-item", { hasText: "Maya" }).locator(".badge")).toHaveText("4");
  });

  test("a room with no messages still opens", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Rooms", exact: true }).click();
    await app.locator(".room-item", { hasText: "lonely" }).first().click();
    await expect(app.getByRole("heading", { name: "lonely", exact: true }).first()).toBeVisible();
    await expect(app.getByPlaceholder("Message #lonely")).toBeVisible();
  });

  test("an invitation can be read and accepted", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await app.locator(".room-item", { hasText: "Book club" }).first().click();
    await expect(app.getByText("invited you to join this room")).toBeVisible();
    await expect(app.getByText("Maya").first()).toBeVisible();
    await app.getByRole("button", { name: "Accept" }).click();
    await expect.poll(async () => (await fake.calls(app, "accept_invite")).length).toBe(1);
  });

  test("an invitation whose details cannot be read says so", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "invite_details", "server unreachable");
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await app.locator(".room-item", { hasText: "Book club" }).first().click();
    await expect(app.getByText("Could not load the invite details: server unreachable")).toBeVisible();
    // The buttons still work without the details.
    await expect(app.getByRole("button", { name: "Decline" })).toBeEnabled();
  });
});

test("dragging a space with the mouse reorders the rail", async ({ app }) => {
  await openApp(app);
  await app.evaluate(() => {
    const f = (window as any).__fake;
    const garden = f.rooms.find((r: any) => r.room_id === "!garden:x");
    f.emit("room-list", [{ op: "append", values: [{ ...garden, room_id: "!tools:x", name: "Tool Shed", children: [] }] }]);
  });
  const order = () =>
    app.locator("[data-space-id] .rail-button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  await expect.poll(order).toEqual(["Garden Club", "Tool Shed"]);
  const garden = (await app.locator('[data-space-id="!garden:x"]').boundingBox())!;
  const tools = (await app.locator('[data-space-id="!tools:x"]').boundingBox())!;
  await app.mouse.move(garden.x + garden.width / 2, garden.y + garden.height / 2);
  await app.mouse.down();
  await app.mouse.move(garden.x + garden.width / 2, tools.y + tools.height - 4, { steps: 8 });
  await app.mouse.up();
  await expect.poll(order).toEqual(["Tool Shed", "Garden Club"]);
  // The drop is not a click on the space.
  await expect(app.locator(".sidebar-header h1")).toHaveText("Direct Messages");
});

test("a video room has a camera and joins its call from the room", async ({ app }) => {
  await openApp(app);
  await fake.setTimeline(app, "!video:x", []);
  await app.evaluate(() => {
    const f = (window as any).__fake;
    f.rooms.push({ ...f.rooms[1], room_id: "!video:x", name: "hangout", is_video_room: true });
    f.emit("room-list", [{ op: "reset", values: f.rooms }]);
  });
  await app.getByRole("button", { name: "Rooms", exact: true }).click();
  const row = app.locator(".room-item", { hasText: "hangout" });
  await expect(row.getByRole("img", { name: "Video room" })).toBeVisible();
  await row.click();
  await expect(app.getByText("This is a video room. Its call is always open.")).toBeVisible();
  expect(await fake.calls(app, "start_call")).toEqual([]);
  await app.getByRole("button", { name: "Join the call" }).last().click();
  const call = app.getByRole("dialog", { name: "Call" });
  await expect(call).toBeVisible();
  expect(await fake.calls(app, "start_call")).toEqual([expect.objectContaining({ roomId: "!video:x", intent: "join" })]);
  await call.getByRole("button", { name: "Leave" }).click();
  await expect(call).toHaveCount(0);
  expect((await fake.calls(app, "stop_call")).length).toBeGreaterThan(0);
});
