import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, message, bodies, roomView, threadPanel } from "./fixtures";

const MAYA = ["@maya:matrix.org", "Maya"] as const;
const ALEX = ["@alex:matrix.org", "Alex"] as const;
const READ_ONLY = { can_redact_others: false, can_pin: false, can_send: false, can_react: false, can_invite: false };
const NO_PIN = { can_redact_others: true, can_pin: false, can_send: true, can_react: true, can_invite: true };

const menu = (page: Page) => page.getByRole("menu");
const entry = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });

/** Open general with these messages in it. */
async function withMessages(page: Page, ...items: unknown[]) {
  await openApp(page);
  await fake.setTimeline(page, "!general:x", items);
  await openRoom(page, "Garden Club", "general");
  await expect(bodies(roomView(page))).toHaveCount(items.length);
}

/** The menu of the message with this text. */
async function menuOf(where: Locator, text: string) {
  await bodies(where).filter({ hasText: text }).click({ button: "right", position: { x: 5, y: 5 } });
}

const picture = message("$pic", ...MAYA, "", {
  content: {
    kind: "image", body: "bed.png",
    media: { src: "mxc://x/bed", filename: "bed.png", mime: "image/png", size: 10, width: 200, height: 200, thumb: null },
  },
});
const notes = message("$doc", ...MAYA, "", {
  content: { kind: "file", body: "notes.txt", media: { src: "mxc://x/notes", filename: "notes.txt", mime: "text/plain", size: 10, width: null, height: null, thumb: null } },
});

/** Add a room to the list, as a sync would. */
const addRoom = (page: Page, change: Record<string, unknown>) =>
  page.evaluate((c) => {
    const f = (window as any).__fake;
    f.rooms.push({ ...f.rooms.find((r: any) => r.room_id === "!lonely:x"), ...c });
    f.emit("room-list", [{ op: "reset", values: f.rooms }]);
  }, change);

test.describe("files dropped on a room", () => {
  const drop = async (page: Page, paths: string[]) => {
    await expect.poll(() => fake.listeners(page, "tauri://drag-drop")).toBeGreaterThan(0);
    await fake.emit(page, "tauri://drag-drop", { paths, position: { x: 10, y: 10 } });
  };
  const FILES = ["C:/pics/bed.png", "C:/pics/notes.txt"];

  test("go in one send, to the room that is open", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await drop(app, FILES);
    await expect.poll(() => fake.calls(app, "send_files")).toEqual([
      { roomId: "!general:x", paths: FILES, replyTo: null, caption: null },
    ]);
  });

  test("answer the message chosen for a reply", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await menuOf(roomView(app), "hello there");
    await entry(app, "Reply").click();
    await drop(app, FILES);
    await expect.poll(() => fake.calls(app, "send_files")).toEqual([
      { roomId: "!general:x", paths: FILES, replyTo: "$a", caption: null },
    ]);
  });

  test("are not sent to a room we may only read", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_permissions", READ_ONLY);
    await openRoom(app, "Garden Club", "general");
    await expect(roomView(app).getByText("You can't send messages in this room.")).toBeVisible();
    await drop(app, FILES);
    // The timeline has seen the drop once the page has had a moment to react to it.
    await expect(roomView(app).locator(".dragging, .drop-hint")).toHaveCount(0);
    expect(await fake.calls(app, "send_files")).toEqual([]);
  });

  test("are not sent over old messages, where the answer would not show", async ({ app }) => {
    await openApp(app);
    const old = (n: number) => message(`$o${n}`, ...MAYA, `old ${n}.`);
    const link = message("$link", ...MAYA, "look there", {
      content: { kind: "text", body: "look there", media: null, html: 'look <a href="https://matrix.to/#/!general:x/$o2">there</a>' },
    });
    await fake.setTimeline(app, "!general:x", [...Array.from({ length: 60 }, (_, i) => message(`$n${i}`, ...MAYA, `new ${i}.`)), link]);
    await fake.setHistory(app, "!general:x", Array.from({ length: 30 }, (_, i) => [message(`$h${i}`, ...MAYA, `history ${i}`)]));
    await fake.setContext(app, "$o2", { around: [old(1), old(2), old(3)] });
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator("a.mention-pill").click();
    await expect(app.getByRole("region", { name: "Older messages" }).getByText("old 2.")).toBeInViewport();
    await drop(app, FILES);
    await expect(app.getByRole("region", { name: "Older messages" }).getByText("You're looking at older messages.")).toBeVisible();
    expect(await fake.calls(app, "send_files")).toEqual([]);
  });

  test("after A, then B, go to room B only", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.locator(".room-item", { hasText: "photos" }).click();
    await expect(bodies(roomView(app))).toHaveText(["Look at these tomatoes"]);
    // The listener of the room left is gone before the drop.
    await expect.poll(() => fake.listeners(app, "tauri://drag-drop")).toBe(1);
    await drop(app, FILES);
    await expect.poll(() => fake.calls(app, "send_files")).toEqual([
      { roomId: "!photos:x", paths: FILES, replyTo: null, caption: null },
    ]);
  });
});

test.describe("forwarding a message", () => {
  const dialog = (page: Page) => page.getByRole("dialog", { name: "Forward message" });
  const rowOf = (page: Page, name: string) => dialog(page).locator(".forward-row", { hasText: name });
  const forward = async (page: Page, where: Locator, text: string) => {
    await menuOf(where, text);
    await entry(page, "Forward").click();
    await expect(dialog(page)).toBeVisible();
  };

  test("sends nothing on opening, then the message as it is, to the room chosen", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await forward(app, roomView(app), "hello there");
    await expect(dialog(app)).toContainText("hello there");
    expect(await fake.calls(app, "forward_message")).toEqual([]);
    await rowOf(app, "photos").getByRole("button", { name: "Send" }).click();
    await expect(rowOf(app, "photos").getByRole("button", { name: "Sent" })).toBeDisabled();
    expect(await fake.calls(app, "forward_message")).toEqual([
      { roomId: "!general:x", eventId: "$a", threadId: null, targetRoomId: "!photos:x" },
    ]);
    // The others have not been sent anything.
    await expect(rowOf(app, "general").getByRole("button", { name: "Send" })).toBeEnabled();
  });

  test("names the thread of a message that is in one", async ({ app }) => {
    const root = message("$root", ...MAYA, "Which seeds?", { thread: { reply_count: 1, latest_sender: MAYA[0], latest_sender_name: "Maya", latest_body: "Basil" } });
    await openApp(app);
    await fake.setTimeline(app, "!general:x", [root]);
    await fake.setThread(app, "$root", [root, message("$r1", ...MAYA, "Basil")]);
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator(".thread-chip").click();
    await expect(bodies(threadPanel(app))).toHaveCount(2);
    await forward(app, threadPanel(app), "Basil");
    await rowOf(app, "photos").getByRole("button", { name: "Send" }).click();
    await expect(rowOf(app, "photos").getByRole("button", { name: "Sent" })).toBeVisible();
    expect(await fake.calls(app, "forward_message")).toEqual([
      { roomId: "!general:x", eventId: "$r1", threadId: "$root", targetRoomId: "!photos:x" },
    ]);
  });

  test("shows a refusal and does not mark the room as sent to", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await fake.fail(app, "forward_message", "You are not in that room");
    await forward(app, roomView(app), "hello there");
    await rowOf(app, "photos").getByRole("button", { name: "Send" }).click();
    await expect(dialog(app).getByText("You are not in that room")).toBeVisible();
    await expect(rowOf(app, "photos").getByRole("button", { name: "Send" })).toBeEnabled();
    await expect(rowOf(app, "photos").getByRole("button", { name: "Sent" })).toHaveCount(0);
  });

  test("offers only the rooms we are in", async ({ app }) => {
    await openApp(app);
    await addRoom(app, { room_id: "!asked:x", name: "Seed library", is_knocked: true });
    await fake.setTimeline(app, "!general:x", [message("$a", ...MAYA, "hello there")]);
    await openRoom(app, "Garden Club", "general");
    await forward(app, roomView(app), "hello there");
    // Not the space, the invitation or the room we only asked to join.
    await expect(dialog(app).locator(".forward-name")).toHaveText(["# general", "@ Maya", "# photos", "# lonely"]);
  });
});

test.describe("reporting a message", () => {
  const dialog = (page: Page) => page.getByRole("dialog", { name: "Report message" });

  test("asks first: nothing goes before the confirmation, and Cancel sends nothing", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await menuOf(roomView(app), "hello there");
    await entry(app, "Report").click();
    await expect(dialog(app)).toBeVisible();
    expect(await fake.calls(app, "report_message")).toEqual([]);
    await dialog(app).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(app)).toHaveCount(0);
    expect(await fake.calls(app, "report_message")).toEqual([]);
  });

  test("sends that message and the reason typed", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"), message("$b", ...MAYA, "another"));
    await menuOf(roomView(app), "another");
    await entry(app, "Report").click();
    await dialog(app).getByRole("textbox").fill("spam");
    await dialog(app).getByRole("button", { name: "Report", exact: true }).click();
    await expect(dialog(app).getByText("Thanks.")).toBeVisible();
    expect(await fake.calls(app, "report_message")).toEqual([{ roomId: "!general:x", eventId: "$b", reason: "spam" }]);
  });

  test("a refusal is shown, not thanked, and can be tried again", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await fake.fail(app, "report_message", "Too many requests");
    await menuOf(roomView(app), "hello there");
    await entry(app, "Report").click();
    await dialog(app).getByRole("button", { name: "Report", exact: true }).click();
    await expect(dialog(app).getByText("Too many requests")).toBeVisible();
    await expect(dialog(app).getByText("Thanks.")).toHaveCount(0);
    await expect(dialog(app).getByRole("button", { name: "Report", exact: true })).toBeEnabled();
  });

  test("is not offered for our own message", async ({ app }) => {
    await withMessages(app, message("$a", ...ALEX, "mine"));
    await menuOf(roomView(app), "mine");
    await expect(menu(app)).toBeVisible();
    await expect(entry(app, "Report")).toHaveCount(0);
  });
});

test.describe("pinning", () => {
  test("pins and unpins that message, one call each", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"), message("$b", ...MAYA, "another"));
    await menuOf(roomView(app), "another");
    await entry(app, "Pin").click();
    await expect.poll(() => fake.calls(app, "set_pinned")).toEqual([{ roomId: "!general:x", eventId: "$b", pinned: true }]);
    await menuOf(roomView(app), "another");
    await entry(app, "Unpin").click();
    await expect.poll(() => fake.calls(app, "set_pinned")).toHaveLength(2);
    expect((await fake.calls(app, "set_pinned"))[1]).toEqual({ roomId: "!general:x", eventId: "$b", pinned: false });
    // The other message was never touched, and now offers Pin again.
    await menuOf(roomView(app), "hello there");
    await expect(entry(app, "Pin")).toBeVisible();
  });

  test("a refusal is shown, and the message stays unpinned", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await fake.fail(app, "set_pinned", "You need a higher rank");
    await menuOf(roomView(app), "hello there");
    await entry(app, "Pin").click();
    await expect(roomView(app).getByText("You need a higher rank")).toBeVisible();
    await menuOf(roomView(app), "hello there");
    await expect(entry(app, "Pin")).toBeVisible();
  });

  test("is not offered without the right to", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_permissions", NO_PIN);
    await fake.setTimeline(app, "!general:x", [message("$a", ...MAYA, "hello there")]);
    await openRoom(app, "Garden Club", "general");
    await menuOf(roomView(app), "hello there");
    await expect(entry(app, "Reply")).toBeVisible();
    await expect(entry(app, "Pin")).toHaveCount(0);
    await expect(entry(app, "Unpin")).toHaveCount(0);
  });
});

test.describe("marking as unread", () => {
  test("marks from that message, by the one above it, and is not read again while we stay", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "first one"), message("$b", ...MAYA, "second one"), message("$c", ...MAYA, "third one"));
    await expect.poll(async () => (await fake.calls(app, "mark_read")).length).toBeGreaterThan(0);
    await menuOf(roomView(app), "second one");
    await entry(app, "Mark as unread").click();
    await expect(roomView(app).locator(".unread-divider")).toHaveCount(1);
    expect(await fake.calls(app, "mark_unread_from")).toEqual([{ roomId: "!general:x", beforeEventId: "$a" }]);
    const read = (await fake.calls(app, "mark_read")).length;
    // The window coming back to the front is what would mark it all as read.
    await app.evaluate(() => window.dispatchEvent(new Event("focus")));
    await fake.arrive(app, "!general:x", message("$d", ...MAYA, "fourth one"));
    await expect(bodies(roomView(app)).last()).toHaveText("fourth one");
    await app.waitForTimeout(1500);
    expect(await fake.calls(app, "mark_read")).toHaveLength(read);
  });

  test("a refusal is shown and nothing is marked", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "first one"), message("$b", ...MAYA, "second one"));
    await fake.fail(app, "mark_unread_from", "The server is down");
    await menuOf(roomView(app), "second one");
    await entry(app, "Mark as unread").click();
    await expect(roomView(app).getByText("The server is down")).toBeVisible();
    await expect(roomView(app).locator(".unread-divider")).toHaveCount(0);
  });
});

test.describe("saving and opening what was sent", () => {
  test("Save image and Save file ask for that file under its name", async ({ app }) => {
    await withMessages(app, picture, notes);
    await bodies(roomView(app)).first().locator("xpath=ancestor::article").click({ button: "right", position: { x: 5, y: 5 } });
    await entry(app, "Save image").click();
    await roomView(app).locator("article.message").nth(1).click({ button: "right", position: { x: 5, y: 5 } });
    await entry(app, "Save file").click();
    await expect.poll(() => fake.calls(app, "save_media")).toEqual([
      { src: "mxc://x/bed", filename: "bed.png" },
      { src: "mxc://x/notes", filename: "notes.txt" },
    ]);
  });

  test("Open externally asks for that file", async ({ app }) => {
    await withMessages(app, picture, notes);
    await roomView(app).locator("article.message").nth(1).click({ button: "right", position: { x: 5, y: 5 } });
    await entry(app, "Open externally").click();
    await expect.poll(() => fake.calls(app, "open_media")).toEqual([{ src: "mxc://x/notes", filename: "notes.txt" }]);
    expect(await fake.calls(app, "save_media")).toEqual([]);
  });

  test("a refusal says Could not save it, with the reason", async ({ app }) => {
    await withMessages(app, notes);
    await fake.fail(app, "save_media", "The disk is full");
    await roomView(app).locator("article.message").first().click({ button: "right", position: { x: 5, y: 5 } });
    await entry(app, "Save file").click();
    await expect(alert(app, "Could not save it: The disk is full")).toBeVisible();
  });

  test("a refusal to open says so", async ({ app }) => {
    await withMessages(app, notes);
    await fake.fail(app, "open_media", "No app for that");
    await roomView(app).locator("article.message").first().click({ button: "right", position: { x: 5, y: 5 } });
    await entry(app, "Open externally").click();
    await expect(alert(app, "Could not open it: No app for that")).toBeVisible();
  });
});

test.describe("copying the link of a message", () => {
  test("puts the link the backend gave for that message on the clipboard", async ({ app }) => {
    await app.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await withMessages(app, message("$a", ...MAYA, "hello there"), message("$b", ...MAYA, "another"));
    await fake.answer(app, "message_link", "https://matrix.to/#/!general:x/$b?via=elsewhere.org");
    await menuOf(roomView(app), "another");
    await entry(app, "Copy message link").click();
    await expect.poll(() => app.evaluate(() => navigator.clipboard.readText())).toBe("https://matrix.to/#/!general:x/$b?via=elsewhere.org");
    expect(await fake.calls(app, "message_link")).toEqual([{ roomId: "!general:x", eventId: "$b" }]);
    await expect(app.getByText("Link copied")).toBeVisible();
  });

  test("a refusal says Could not copy the link", async ({ app }) => {
    await withMessages(app, message("$a", ...MAYA, "hello there"));
    await fake.fail(app, "message_link", "No server name");
    await menuOf(roomView(app), "hello there");
    await entry(app, "Copy message link").click();
    await expect(alert(app, "Could not copy the link: No server name")).toBeVisible();
  });
});

test.describe("older messages", () => {
  const old = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => message(`$o${from + i}`, ...MAYA, `old ${from + i}.`));
  const far = (page: Page) => page.getByRole("region", { name: "Older messages" });
  const line = (page: Page, n: number) => bodies(far(page)).filter({ hasText: `old ${n}.` });

  /** A long room with a link to a message too far back to page to; `failing` makes its pages fail from the start. */
  async function longRoom(page: Page, before: unknown[][] = [], failing = "") {
    await openApp(page);
    const link = message("$link", ...MAYA, "look there", {
      content: { kind: "text", body: "look there", media: null, html: 'look <a href="https://matrix.to/#/!general:x/$o100">there</a>' },
    });
    await fake.setTimeline(page, "!general:x", [...Array.from({ length: 60 }, (_, i) => message(`$n${i}`, ...MAYA, `new ${i}.`)), link]);
    await fake.setHistory(page, "!general:x", Array.from({ length: 30 }, (_, i) => [message(`$h${i}`, ...MAYA, `history ${i}`)]));
    const around = old(80, 120).map((m) => (m.event_id === "$o101" ? { ...m, is_own: true, sender: ALEX[0], sender_name: ALEX[1] } : m));
    await fake.setContext(page, "$o100", { around, before, after: [] });
    await openRoom(page, "Garden Club", "general");
    await expect(bodies(roomView(page)).last()).toHaveText("look #general › message");
    if (failing) await fake.fail(page, "paginate_focused", failing);
    await roomView(page).locator("a.mention-pill").click();
    await expect(line(page, 100)).toBeInViewport();
  }

  test("a page that fails says why, and scrolling asks again", async ({ app }) => {
    await longRoom(app, [old(40, 80)], "The server is busy");
    const scroller = far(app).locator(".focused-scroll");
    await expect(far(app).getByText("Could not load more messages: The server is busy")).toBeVisible();
    const asked = (await fake.calls(app, "paginate_focused")).length;
    await fake.restore(app, "paginate_focused");
    await scroller.evaluate((el) => (el.scrollTop = 20));
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await expect(line(app, 40)).toHaveCount(1);
    expect((await fake.calls(app, "paginate_focused")).length).toBeGreaterThan(asked);
  });

  test("the menu has no Edit, Delete or Mark as unread, even on our own message", async ({ app }) => {
    await longRoom(app);
    await line(app, 101).click({ button: "right", position: { x: 5, y: 5 } });
    await expect(entry(app, "Copy text")).toBeVisible();
    for (const name of ["Edit", "Delete", "Mark as unread"]) await expect(entry(app, name)).toHaveCount(0);
    await app.keyboard.press("Escape");
    await line(app, 100).click({ button: "right", position: { x: 5, y: 5 } });
    for (const name of ["Edit", "Delete", "Mark as unread"]) await expect(entry(app, name)).toHaveCount(0);
  });
});

test.describe("a reply inside a thread", () => {
  test("a click on its quote goes to the message in the thread, not the room", async ({ app }) => {
    const root = message("$root", ...MAYA, "Which seeds?", { thread: { reply_count: 2, latest_sender: MAYA[0], latest_sender_name: "Maya", latest_body: "Chives" } });
    const first = message("$r1", ...MAYA, "Basil");
    const second = message("$r2", ...MAYA, "Chives", {
      in_reply_to: { event_id: "$r1", sender: MAYA[0], sender_name: "Maya", body: "Basil", unavailable: false },
    });
    await openApp(app);
    await fake.setTimeline(app, "!general:x", [root]);
    await fake.setThread(app, "$root", [root, first, second]);
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator(".thread-chip").click();
    await expect(bodies(threadPanel(app))).toHaveCount(3);
    // By keyboard: the bar of the message lies over the quote while the pointer is on it.
    await threadPanel(app).getByRole("button", { name: "Jump to replied message" }).focus();
    await app.keyboard.press("Enter");
    await expect(threadPanel(app).locator('.message[data-event-id="$r1"]')).toHaveClass(/flash/);
    await expect(threadPanel(app)).toBeVisible();
    await expect(app.getByRole("region", { name: "Older messages" })).toHaveCount(0);
    expect(await fake.calls(app, "open_focused")).toEqual([]);
  });
});

test.describe("Up in an empty message box", () => {
  const box = (page: Page) => roomView(page).locator("textarea");

  for (const modifier of ["Alt", "Control", "Shift"]) {
    test(`with ${modifier} edits nothing; without it edits the last own message`, async ({ app }) => {
      await withMessages(app, message("$a", ...ALEX, "I'll bring the mint.", { can_edit: true }));
      await box(app).press(`${modifier}+ArrowUp`);
      await expect(app.locator(".composer-context")).toHaveCount(0);
      await expect(box(app)).toHaveValue("");
      await box(app).press("ArrowUp");
      await expect(box(app)).toHaveValue("I'll bring the mint.");
    });
  }
});
