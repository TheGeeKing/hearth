import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, message, bodies, roomView, threadPanel } from "./fixtures";

const MAYA = ["@maya:matrix.org", "Maya"] as const;

/** A formatted message with one link in it. */
const linkTo = (href: string, text = "here", id = "$link") =>
  message(id, ...MAYA, `look ${text}`, { content: { kind: "text", body: `look ${text}`, media: null, html: `look <a href="${href}">${text}</a>` } });

/** Change a room in the list, as a sync would. */
const updateRoom = (page: Page, roomId: string, change: Record<string, unknown>) =>
  page.evaluate(([id, c]) => {
    const f = (window as any).__fake;
    const at = f.rooms.findIndex((r: any) => r.room_id === id);
    if (at < 0) f.rooms.push({ ...f.rooms.find((r: any) => r.room_id === "!general:x"), room_id: id, ...c });
    else f.rooms[at] = { ...f.rooms[at], ...c };
    f.emit("room-list", [{ op: "reset", values: f.rooms }]);
  }, [roomId, change] as const);

const CLUB = { room_id: "!club:hs.org", name: "Compost club", topic: "All about compost", avatar: null, members: 12, is_space: false, join_rule: "public", membership: null };

test.describe("a message that could not be sent", () => {
  const ALEX = ["@alex:matrix.org", "Alex"] as const;
  const failed = message("t1", ...ALEX, "hello", { event_id: null, item_ref: "t1", send_state: "failed", send_error: "Too large" });

  async function withFailed(page: Page) {
    await openApp(page);
    await fake.setTimeline(page, "!general:x", [failed]);
    await openRoom(page, "Garden Club", "general");
    await expect(page.getByText("Not sent")).toHaveAttribute("title", "Too large");
  }

  test("is sent again with Retry, once however much it is clicked", async ({ app }) => {
    await withFailed(app);
    await fake.hold(app, "retry_send");
    await fake.answer(app, "retry_send", null);
    await app.getByRole("button", { name: "Retry" }).dblclick();
    await expect(app.getByRole("button", { name: "Retrying…" })).toBeDisabled();
    await fake.unhold(app, "retry_send");
    expect(await fake.calls(app, "retry_send")).toEqual([{ roomId: "!general:x", itemRef: "t1", threadId: null }]);
    await fake.emit(app, "timeline", { room_id: "!general:x", diffs: [{ op: "set", index: 0, value: { ...failed, send_state: "sending" } }] });
    await expect(app.getByText("Not sent")).toHaveCount(0);
    // Never as a new message.
    expect(await fake.calls(app, "send_message")).toEqual([]);
  });

  test("says why when the retry itself fails, and can be retried again", async ({ app }) => {
    await withFailed(app);
    await fake.fail(app, "retry_send", "This room is not open");
    await app.getByRole("button", { name: "Retry" }).click();
    await expect(app.getByText("Could not retry: This room is not open")).toBeVisible();
    await expect(app.getByRole("button", { name: "Retry" })).toBeEnabled();
  });

  test("can be deleted", async ({ app }) => {
    await withFailed(app);
    await roomView(app).locator(".not-sent").getByRole("button", { name: "Delete" }).click();
    const dialog = app.getByRole("dialog", { name: "Delete message?" });
    await expect(dialog).toContainText("It was never sent");
    await dialog.getByRole("button", { name: "Delete" }).click();
    expect(await fake.calls(app, "delete_message")).toEqual([{ roomId: "!general:x", itemRef: "t1", threadId: null }]);
  });

  test("is retried in its thread", async ({ app }) => {
    await openApp(app);
    const root = message("$root", ...MAYA, "Root", { thread: { reply_count: 1, latest_sender: null, latest_body: null } });
    await fake.setTimeline(app, "!general:x", [root]);
    await fake.setThread(app, "$root", [root, failed]);
    await fake.answer(app, "retry_send", null);
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator(".thread-chip").click();
    await threadPanel(app).getByRole("button", { name: "Retry" }).click();
    expect(await fake.calls(app, "retry_send")).toEqual([{ roomId: "!general:x", itemRef: "t1", threadId: "$root" }]);
  });
});

test.describe("a room we may only read", () => {
  const READ_ONLY = { can_redact_others: false, can_pin: false, can_send: false, can_react: false, can_invite: false };
  const notice = (where: Locator) => where.getByText("You can't send messages in this room.");

  test("has a notice in place of the message box, and nothing that writes", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "room_permissions", READ_ONLY);
    await openRoom(app, "Garden Club", "general");
    await expect(notice(roomView(app))).toBeVisible();
    await expect(app.getByPlaceholder("Message #general")).toHaveCount(0);
    await expect(roomView(app).locator(".reaction")).toBeDisabled();
    await bodies(roomView(app)).last().hover();
    await expect(app.getByTitle("Reply")).toHaveCount(0);
    await expect(app.getByTitle("Add reaction")).toHaveCount(0);
    await expect(app.getByTitle("Create thread")).toHaveCount(0);
    await expect(app.getByTitle("Edit")).toHaveCount(0);
  });

  test("shows its threads, without a box either", async ({ app }) => {
    await openApp(app);
    const root = message("$root", ...MAYA, "Root", { thread: { reply_count: 1, latest_sender: null, latest_body: null } });
    await fake.setTimeline(app, "!general:x", [root]);
    await fake.answer(app, "room_permissions", READ_ONLY);
    await openRoom(app, "Garden Club", "general");
    await roomView(app).locator(".thread-chip").click();
    await expect(notice(threadPanel(app))).toBeVisible();
    await expect(app.getByPlaceholder("Reply in thread")).toHaveCount(0);
  });

  test("gets its message box back, draft included, once we may write", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByPlaceholder("Message #general").fill("half a thought");
    const rank = (id: string) => message(id, ...MAYA, "", { content: { kind: "state", body: "Maya changed the ranks.", media: null } });
    await fake.answer(app, "room_permissions", READ_ONLY);
    await fake.arrive(app, "!general:x", rank("$rank1"));
    await expect(notice(roomView(app))).toBeVisible();
    await fake.restore(app, "room_permissions");
    await fake.arrive(app, "!general:x", rank("$rank2"));
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("half a thought");
  });
});

test.describe("the menu of a message", () => {
  const menu = (page: Page) => page.getByRole("menu");
  const entries = (page: Page) => menu(page).locator(".context-menu-label");
  const reaction = (page: Page, name: string) => menu(page).getByRole("group", { name: "React" }).locator(`[aria-label="${name}"]`);

  async function withMessage(page: Page, ...items: unknown[]) {
    await openApp(page);
    await fake.setTimeline(page, "!general:x", items);
    await openRoom(page, "Garden Club", "general");
    await expect(bodies(roomView(page))).toHaveCount(items.length);
  }
  const rightClick = (page: Page) => bodies(roomView(page)).first().click({ button: "right", position: { x: 5, y: 5 } });

  test("the More button opens the same menu as a right-click, and keeps its bar while it is open", async ({ app }) => {
    await withMessage(app, message("$a", ...MAYA, "hello there"));
    await rightClick(app);
    const all = await entries(app).allTextContents();
    expect(all).toEqual(["Reply", "Reply in thread", "Copy text", "Copy message link", "Pin", "Forward", "Mark as unread", "View source", "Report", "Delete"]);
    await app.keyboard.press("Escape");
    const more = roomView(app).getByTitle("More", { exact: true });
    await bodies(roomView(app)).first().hover();
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    expect(await entries(app).allTextContents()).toEqual(all);
    await app.mouse.move(400, 5);
    await expect(more).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(menu(app)).toHaveCount(0);
    await expect(more).toHaveAttribute("aria-expanded", "false");
  });

  test("works with the keyboard alone, reactions in a row", async ({ app }) => {
    await withMessage(app, message("$a", ...MAYA, "hello there"));
    const more = roomView(app).getByTitle("More", { exact: true });
    // From the sender's name, the bar is on the way.
    await roomView(app).locator(".message .sender").focus();
    await app.keyboard.press("Shift+Tab");
    await app.keyboard.press("Tab");
    for (let i = 0; i < 12 && !(await more.evaluate((el) => el === document.activeElement)); i++) await app.keyboard.press("Tab");
    await app.keyboard.press("Enter");
    const row = menu(app).getByRole("menuitemcheckbox");
    await expect(row.first()).toBeFocused();
    await app.keyboard.press("ArrowLeft");
    await expect(reaction(app, "More reactions")).toBeFocused();
    await app.keyboard.press("ArrowRight");
    await app.keyboard.press("ArrowRight");
    await expect(row.nth(1)).toBeFocused();
    await app.keyboard.press("ArrowDown");
    await expect(menu(app).getByRole("menuitem", { name: "Reply", exact: true })).toBeFocused();
    await app.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await expect(more).toBeVisible();
  });

  test("a quick reaction is sent, and More reactions opens the picker", async ({ app }) => {
    await withMessage(app, message("$a", ...MAYA, "hello there"));
    await rightClick(app);
    const first = menu(app).getByRole("menuitemcheckbox").first();
    const emoji = (await first.textContent())!;
    await first.click();
    expect(await fake.calls(app, "toggle_reaction")).toMatchObject([{ itemRef: "$a", key: emoji }]);
    await rightClick(app);
    await reaction(app, "More reactions").click();
    await expect(app.locator(".floating-picker")).toBeVisible();
  });

  test("copies only the selection when there is one in the message", async ({ app }) => {
    await app.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await withMessage(app, message("$a", ...MAYA, "hello there"), message("$b", ...MAYA, "another"));
    // Selects the word.
    await bodies(roomView(app)).first().dblclick({ position: { x: 5, y: 10 } });
    await bodies(roomView(app)).first().click({ button: "right", position: { x: 5, y: 10 } });
    await expect(entries(app).filter({ hasText: "Copy text" })).toHaveCount(0);
    await entries(app).filter({ hasText: "Copy selection" }).click();
    await expect.poll(() => app.evaluate(() => navigator.clipboard.readText().then((t) => t.trim()))).toBe("hello");
    // Another message has nothing selected.
    await bodies(roomView(app)).nth(1).click({ button: "right", position: { x: 5, y: 5 } });
    await expect(entries(app).filter({ hasText: "Copy text" })).toHaveCount(1);
  });

  test("a failed message can be retried and deleted, not linked to or forwarded", async ({ app }) => {
    await withMessage(app, message("t1", "@alex:matrix.org", "Alex", "hello", { event_id: null, item_ref: "t1", send_state: "failed", is_own: true, can_reply: false }));
    await fake.answer(app, "retry_send", null);
    await rightClick(app);
    const all = await entries(app).allTextContents();
    expect(all).toEqual(expect.arrayContaining(["Retry", "Copy text", "Delete"]));
    for (const no of ["Copy message link", "Forward", "View source", "Pin"]) expect(all).not.toContain(no);
    await entries(app).filter({ hasText: "Retry" }).click();
    expect(await fake.calls(app, "retry_send")).toHaveLength(1);
  });

  test("text fields keep the menu of the webview", async ({ app }) => {
    await withMessage(app, message("$a", ...MAYA, "hello there"));
    const prevented = await app.getByPlaceholder("Message #general").evaluate(
      (el) => !el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })),
    );
    expect(prevented).toBe(false);
    await expect(menu(app)).toHaveCount(0);
  });
});

test.describe("a message from long ago", () => {
  const old = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => message(`$o${from + i}`, ...MAYA, `old ${from + i}.`));
  const far = (page: Page) => page.getByRole("region", { name: "Older messages" });
  const line = (page: Page, n: number) => bodies(far(page)).filter({ hasText: `old ${n}.` });
  const present = (page: Page) => far(page).getByRole("button", { name: "Jump to present" });

  /** A long room, with a link to a message too far back to page to. */
  async function longRoom(page: Page, root: Record<string, unknown> = {}) {
    await openApp(page);
    await fake.setTimeline(page, "!general:x", [
      ...Array.from({ length: 60 }, (_, i) => message(`$n${i}`, ...MAYA, `new ${i}.`)),
      linkTo("https://matrix.to/#/!general:x/$o100"),
    ]);
    await fake.setHistory(page, "!general:x", Array.from({ length: 30 }, (_, i) => [message(`$h${i}`, ...MAYA, `history ${i}`)]));
    const around = old(80, 120).map((m) => (m.event_id === "$o100" ? { ...m, ...root } : m));
    await fake.setContext(page, "$o100", { around, before: [old(40, 80), old(0, 40)], after: [old(120, 160)] });
    await openRoom(page, "Garden Club", "general");
    await expect(bodies(roomView(page)).last()).toHaveText("look #general › message");
  }
  const jump = (page: Page) => roomView(page).locator("a.mention-pill").click();

  test("opens over the live ones, and Jump to present goes back", async ({ app }) => {
    await longRoom(app);
    await fake.hold(app, "open_focused");
    await jump(app);
    await fake.waiting(app, "open_focused");
    await expect(app.getByText("Loading the message…")).toBeVisible();
    await app.getByPlaceholder("Message #general").fill("half a thought");
    await fake.unhold(app, "open_focused");
    await expect(line(app, 100)).toBeInViewport();
    await expect(app.getByText("Loading the message…")).toHaveCount(0);
    // A few pages of the room were tried first, not all of them.
    const paged = (await fake.calls(app, "paginate_back")).length;
    expect(paged).toBeLessThan(12);
    await expect(app.getByPlaceholder("Message #general")).toBeHidden();
    await present(app).click();
    await expect(far(app)).toHaveCount(0);
    await expect(roomView(app).locator("a.mention-pill")).toBeInViewport();
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("half a thought");
    expect(await fake.calls(app, "close_focused")).toHaveLength(1);
  });

  test("keeps the files that wait to be sent", async ({ app }) => {
    await longRoom(app);
    await app.locator('input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await expect(app.locator(".staged")).toHaveCount(1);
    await jump(app);
    await expect(line(app, 100)).toBeInViewport();
    await expect(app.locator(".staged")).toBeHidden();
    await present(app).click();
    await expect(app.locator(".staged")).toBeVisible();
  });

  test("can be asked for again from there, and leads on to another one", async ({ app }) => {
    const quote = { event_id: "$o5", sender: "@maya:matrix.org", sender_name: "Maya", body: "old 5.", unavailable: false };
    await longRoom(app, { in_reply_to: quote });
    await fake.setContext(app, "$o5", { around: old(0, 10) });
    await fake.answer(app, "pinned_messages", [{ event_id: "$o100", sender: "@maya:matrix.org", sender_name: "Maya", body: "old 100.", timestamp: 0 }]);
    await app.getByTitle("Pinned messages").click();
    for (let i = 0; i < 2; i++) {
      await app.locator(".pinned-jump").click();
      await expect(line(app, 100)).toBeInViewport();
      await expect(present(app)).toBeVisible();
      await expect(app.getByText("Loading the message…")).toHaveCount(0);
    }
    await far(app).getByRole("button", { name: "Jump to replied message" }).click();
    await expect(line(app, 5)).toBeInViewport();
    await expect(line(app, 100)).toHaveCount(0);
    expect((await fake.calls(app, "open_focused")).map((c) => c.eventId)).toEqual(["$o100", "$o100", "$o5"]);
  });

  test("loads more both ways without moving what is being read", async ({ app }) => {
    await longRoom(app);
    await jump(app);
    await expect(line(app, 100)).toBeInViewport();
    const scroller = far(app).locator(".focused-scroll");
    await scroller.evaluate((el) => (el.scrollTop = 300));
    const at = (await line(app, 90).boundingBox())!.y;
    await expect(line(app, 40)).toHaveCount(1);
    expect(Math.abs((await line(app, 90).boundingBox())!.y - at)).toBeLessThan(2);
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await expect(line(app, 0)).toHaveCount(1);
    await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(line(app, 159)).toHaveCount(1);
    await expect(bodies(far(app))).toHaveCount(160);
    await expect(bodies(far(app)).first()).toHaveText("old 0.");
  });

  test("marks nothing as read while the new messages are out of sight", async ({ app }) => {
    await longRoom(app);
    await expect.poll(async () => (await fake.calls(app, "mark_read")).length).toBeGreaterThan(0);
    await jump(app);
    await expect(line(app, 100)).toBeInViewport();
    const read = (await fake.calls(app, "mark_read")).length;
    await fake.arrive(app, "!general:x", message("$fresh", ...MAYA, "did you see this?"));
    await app.evaluate(() => window.dispatchEvent(new Event("focus")));
    await app.waitForTimeout(1500);
    expect(await fake.calls(app, "mark_read")).toHaveLength(read);
    await present(app).click();
    await expect(bodies(roomView(app)).last()).toHaveText("did you see this?");
    await expect(bodies(roomView(app)).last()).toBeInViewport();
    await expect.poll(async () => (await fake.calls(app, "mark_read")).length).toBeGreaterThan(read);
  });

  test("is for reading: answering it goes back to the present", async ({ app }) => {
    await longRoom(app, { reactions: [{ key: "x", count: 1, mine: false, senders: [] }] });
    await jump(app);
    await expect(far(app).locator(".reaction")).toBeDisabled();
    await line(app, 100).hover();
    await expect(far(app).getByTitle("Add reaction")).toHaveCount(0);
    await line(app, 100).click({ button: "right" });
    await expect(app.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
    await app.getByRole("menuitem", { name: "Reply", exact: true }).click();
    await expect(far(app)).toHaveCount(0);
    await app.getByPlaceholder("Message #general").fill("late answer");
    await app.keyboard.press("Enter");
    expect(await fake.calls(app, "send_message")).toMatchObject([{ body: "late answer", replyTo: "$o100" }]);
  });

  test("that the server does not give says so, and leaves the room alone", async ({ app }) => {
    await longRoom(app);
    await fake.fail(app, "open_focused", "M_NOT_FOUND");
    await jump(app);
    await expect(app.getByText("Could not load that message: M_NOT_FOUND")).toBeVisible();
    await expect(far(app)).toHaveCount(0);
    await expect(app.getByPlaceholder("Message #general")).toBeVisible();
  });

  test("is closed with the room, and a late answer changes nothing in the next one", async ({ app }) => {
    await longRoom(app);
    await fake.hold(app, "open_focused");
    await jump(app);
    await fake.waiting(app, "open_focused");
    await app.locator(".room-item", { hasText: "photos" }).click();
    await fake.unhold(app, "open_focused");
    await expect(bodies(roomView(app))).toHaveText(["Look at these tomatoes"]);
    await app.waitForTimeout(100);
    await expect(far(app)).toHaveCount(0);
    await expect.poll(() => fake.listeners(app, "focused-timeline")).toBe(0);
  });
});

test.describe("links to rooms and messages", () => {
  /** Open general with these messages in it. */
  async function withMessages(page: Page, ...items: unknown[]) {
    await openApp(page);
    await updateRoom(page, "!photos:x", { aliases: ["#photos:hs.org"] });
    await fake.setTimeline(page, "!general:x", items);
    await openRoom(page, "Garden Club", "general");
    await expect(bodies(roomView(page))).toHaveCount(Math.min(items.length, 120));
  }
  const pill = (page: Page) => roomView(page).locator("a.mention-pill");
  const preview = (page: Page, name: string) => page.getByRole("dialog", { name });

  for (const [form, href] of Object.entries({
    "a matrix.to ID": "https://matrix.to/#/!photos:x?via=x",
    "a matrix.to address": "https://matrix.to/#/%23photos%3Ahs.org",
    "a matrix: ID": "matrix:roomid/photos:x",
    "a matrix: address": "matrix:r/photos:hs.org?action=join",
  })) {
    test(`${form} of a room we are in shows its name and opens it`, async ({ app }) => {
      await withMessages(app, linkTo(href));
      await expect(pill(app)).toHaveText("#photos");
      await pill(app).click();
      await expect(bodies(roomView(app))).toHaveText(["Look at these tomatoes"]);
      expect(await fake.calls(app, "room_preview")).toEqual([]);
      expect(await fake.calls(app, "join_room")).toEqual([]);
    });
  }

  test("a bare link in plain text works the same, and gets no web preview", async ({ app }) => {
    await withMessages(app, message("$m", ...MAYA, "see https://matrix.to/#/#photos:hs.org."));
    await expect(pill(app)).toHaveText("#photos");
    expect(await fake.calls(app, "link_preview")).toEqual([]);
    await pill(app).click();
    await expect(bodies(roomView(app))).toHaveText(["Look at these tomatoes"]);
  });

  test("a pill follows the room's name", async ({ app }) => {
    await withMessages(app, linkTo("https://matrix.to/#/!photos:x"));
    await updateRoom(app, "!photos:x", { name: "pictures" });
    await expect(pill(app)).toHaveText("#pictures");
  });

  test("a link to a message in another room goes to it", async ({ app }) => {
    await openApp(app);
    await fake.setTimeline(app, "!photos:x", Array.from({ length: 150 }, (_, i) => message(`$p${i}`, ...MAYA, `photo ${i}.`)));
    await fake.setTimeline(app, "!general:x", [linkTo("https://matrix.to/#/!photos:x/$p3")]);
    await openRoom(app, "Garden Club", "general");
    await expect(pill(app)).toHaveText("#photos › message");
    await pill(app).click();
    await expect(bodies(roomView(app)).filter({ hasText: "photo 3." })).toBeInViewport();
  });

  test("a link to a message of the room on screen scrolls to it", async ({ app }) => {
    const lines = Array.from({ length: 150 }, (_, i) => message(`$g${i}`, ...MAYA, `line ${i}.`));
    await withMessages(app, ...lines, linkTo("https://matrix.to/#/!general:x/$g3"));
    await expect(bodies(roomView(app)).filter({ hasText: "line 3." })).not.toBeInViewport();
    await pill(app).click();
    await expect(bodies(roomView(app)).filter({ hasText: "line 3." })).toBeInViewport();
    expect(await fake.calls(app, "open_room")).toHaveLength(1);
  });

  test("a person opens their card, and a web link the browser", async ({ app }) => {
    await withMessages(app, linkTo("matrix:u/sam:matrix.org"), linkTo("https://example.org/a", "there", "$web"));
    await roomView(app).getByRole("link", { name: "there" }).click();
    expect(await fake.calls(app, "plugin:opener|open_url")).toMatchObject([{ url: "https://example.org/a" }]);
    await expect(pill(app)).toHaveText("@here");
    await pill(app).click();
    await expect(app.locator(".profile-mxid")).toHaveText("@sam:matrix.org");
    expect(await fake.calls(app, "plugin:opener|open_url")).toHaveLength(1);
  });

  test("a room we are not in is previewed on a click, and joined only on Join", async ({ app }) => {
    await withMessages(app, linkTo("https://matrix.to/#/#compost:hs.org/$there?via=hs.org", "#photos"));
    // The address, whatever the sender wrote.
    await expect(pill(app)).toHaveText("#compost:hs.org › message");
    await expect(pill(app)).toHaveAttribute("title", "#compost:hs.org › $there");
    expect(await fake.calls(app, "room_preview")).toEqual([]);
    await fake.answer(app, "room_preview", CLUB);
    await pill(app).click();
    const dialog = preview(app, "Compost club");
    await expect(dialog).toContainText("#compost:hs.org");
    await expect(dialog).toContainText("12 members");
    await expect(dialog).toContainText("All about compost");
    expect(await fake.calls(app, "room_preview")).toEqual([{ target: "#compost:hs.org", via: ["hs.org"] }]);
    expect(await fake.calls(app, "join_room")).toEqual([]);

    await fake.answer(app, "join_room", "!club:hs.org");
    await fake.setTimeline(app, "!club:hs.org", [message("$there", ...MAYA, "Welcome to the heap")]);
    await dialog.getByRole("button", { name: "Join room" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await fake.calls(app, "join_room")).toEqual([{ target: "#compost:hs.org?via=hs.org" }]);
    await updateRoom(app, "!club:hs.org", { name: "Compost club" });
    await expect(bodies(roomView(app))).toHaveText(["Welcome to the heap"]);
    await expect(roomView(app).locator(".message.flash")).toHaveCount(1);
  });

  test("closing the preview joins nothing, also when the answer comes later", async ({ app }) => {
    await withMessages(app, linkTo("https://matrix.to/#/!far:hs.org"));
    await fake.answer(app, "room_preview", { ...CLUB, membership: "joined" });
    await fake.hold(app, "room_preview");
    await roomView(app).getByRole("link", { name: "here" }).click();
    const dialog = preview(app, "Link to a room");
    await expect(dialog).toContainText("!far:hs.org");
    await expect(dialog.getByRole("button", { name: "Join room" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await fake.unhold(app, "room_preview");
    await app.waitForTimeout(100);
    await expect(app.getByRole("heading", { name: "general", exact: true })).toBeVisible();
    expect(await fake.calls(app, "join_room")).toEqual([]);
  });

  test("a room without a preview says so, and a refused join shows why", async ({ app }) => {
    await withMessages(app, linkTo("https://matrix.to/#/!secret:hs.org"));
    await fake.fail(app, "room_preview", "M_FORBIDDEN");
    await fake.fail(app, "join_room", "Could not join: you are not invited");
    await roomView(app).getByRole("link", { name: "here" }).click();
    const dialog = preview(app, "Link to a room");
    await expect(dialog).toContainText("There is no preview of this room");
    await dialog.getByRole("button", { name: "Join room" }).click();
    await expect(dialog).toContainText("you are not invited");
  });

  test("a room that has to let people in is asked to", async ({ app }) => {
    await withMessages(app, linkTo("https://matrix.to/#/#compost:hs.org"));
    await fake.answer(app, "room_preview", { ...CLUB, join_rule: "knock" });
    await fake.answer(app, "knock_room", "!club:hs.org");
    await pill(app).click();
    await preview(app, "Compost club").getByRole("button", { name: "Ask to join" }).click();
    expect(await fake.calls(app, "knock_room")).toEqual([{ target: "#compost:hs.org", reason: null }]);
    expect(await fake.calls(app, "join_room")).toEqual([]);
  });

  test("an address we didn't know of a room we are in opens it", async ({ app }) => {
    await withMessages(app, linkTo("https://matrix.to/#/#old-photos:hs.org"));
    await fake.answer(app, "room_preview", { ...CLUB, room_id: "!photos:x", membership: "joined" });
    await pill(app).click();
    await expect(bodies(roomView(app))).toHaveText(["Look at these tomatoes"]);
    await expect(app.getByRole("dialog")).toHaveCount(0);
  });
});

test.describe("a formatted message with a mention", () => {
  const SAM = ["@sam:matrix.org", "Sam"] as const;
  /** Maya is linked with no name of her own in the text; her name arrives with the people of the room, asked for by who has read the message. */
  const mention = message("$m1", ...SAM, "hi", {
    content: { kind: "text", body: "hi", media: null, html: 'hi <a href="https://matrix.to/#/@maya:matrix.org">@</a>' },
    read_by: ["@maya:matrix.org"],
  });
  const pill = (page: Page) => roomView(page).locator("a.mention-pill");

  test("takes the person's name from the room once it is known, with the page quiet", async ({ app }) => {
    await openApp(app);
    await fake.setTimeline(app, "!general:x", [mention]);
    await openRoom(app, "Garden Club", "general");
    await expect(bodies(roomView(app))).toHaveCount(1);
    await expect.poll(() => fake.calls(app, "list_room_members")).toEqual([{ roomId: "!general:x" }]);
    await expect(pill(app)).toHaveText("@Maya");
  });
});

test.describe("a message with reactions from people we don't know yet", () => {
  test("asks for their names with the page quiet", async ({ app }) => {
    await openApp(app);
    const reacted = message("$r1", "@sam:matrix.org", "Sam", "hi", {
      reactions: [{ key: "🍵", count: 1, mine: false, senders: ["@priya:matrix.org"] }],
    });
    await fake.setTimeline(app, "!general:x", [reacted]);
    await openRoom(app, "Garden Club", "general");
    await expect(bodies(roomView(app))).toHaveCount(1);
    await expect.poll(() => fake.calls(app, "member_names")).toEqual([{ roomId: "!general:x", userIds: ["@priya:matrix.org"] }]);
  });
});
