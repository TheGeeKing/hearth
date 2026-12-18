import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, LISTEN, message, bodies, roomView, threadPanel, pickRoom } from "./fixtures";

const MAYA = ["@maya:matrix.org", "Maya"] as const;
const GENERAL = [/Send a photo of the bed!/, /The swap is on Saturday\./, /I'll bring the mint\./];
const PHOTOS = ["Look at these tomatoes"];
const lines = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => message(`$l${from + i}`, ...MAYA, `line ${from + i}.`));

const panel = (page: Page, name: string) => page.getByRole("complementary", { name, exact: true });
const PANELS = [
  { name: "Members", button: "Member list" },
  { name: "Pinned messages", button: "Pinned messages" },
  { name: "Search messages", button: "Search messages (Ctrl+F)" },
];
const headerButton = (page: Page, title: string) => page.locator(".timeline-header").getByTitle(title);
const jumpToPresent = (page: Page) => page.getByRole("button", { name: "Jump to present" });
const inView = (line: Locator) => expect(line).toBeInViewport({ ratio: 0.9 });

/** Change rooms in the list, as a sync would. */
const updateRooms = (page: Page, change: Record<string, unknown> | null, roomId: string) =>
  page.evaluate(([c, id]) => {
    const f = (window as any).__fake;
    const at = f.rooms.findIndex((r: any) => r.room_id === id);
    if (c) f.rooms[at] = { ...f.rooms[at], ...(c as object) };
    else f.rooms.splice(at, 1);
    f.emit("room-list", [{ op: "reset", values: f.rooms }]);
  }, [change, roomId] as const);

test.describe("side panels", () => {
  for (const { name, button } of PANELS) {
    test(`${name}: opens, closes with its button and with the header's, and reopens`, async ({ app }) => {
      await openApp(app);
      await openRoom(app, "Garden Club", "general");
      for (let i = 0; i < 2; i++) {
        await headerButton(app, button).click();
        await expect(panel(app, name)).toBeVisible();
        await panel(app, name).getByTitle("Close").click();
        await expect(panel(app, name)).toHaveCount(0);
        await headerButton(app, button).click();
        await expect(panel(app, name)).toBeVisible();
        await headerButton(app, button).click();
        await expect(panel(app, name)).toHaveCount(0);
      }
    });

    test(`${name}: takes the place of an open thread, and the thread takes it back`, async ({ app }) => {
      await openApp(app);
      const root = message("$root", ...MAYA, "Root", { thread: { reply_count: 1, latest_sender: null, latest_body: null } });
      await fake.setTimeline(app, "!general:x", [root]);
      await fake.setThread(app, "$root", [root, message("$r1", ...MAYA, "Reply")]);
      await openRoom(app, "Garden Club", "general");
      for (let i = 0; i < 2; i++) {
        await roomView(app).locator(".thread-chip").click();
        await expect(bodies(threadPanel(app))).toHaveText(["Root", "Reply"]);
        await expect(app.getByRole("complementary")).toHaveCount(2); // the room list and this
        await headerButton(app, button).click();
        await expect(panel(app, name)).toBeVisible();
        await expect(threadPanel(app)).toHaveCount(0);
      }
      expect(await fake.order(app, ["open_thread", "close_thread"])).toEqual(["open_thread", "close_thread", "open_thread", "close_thread"]);
    });

    test(`${name}: is closed after switching rooms, also on the way back`, async ({ app }) => {
      await openApp(app);
      await openRoom(app, "Garden Club", "general");
      await headerButton(app, button).click();
      await expect(panel(app, name)).toBeVisible();
      await pickRoom(app, "photos");
      await expect(bodies(roomView(app))).toHaveText(PHOTOS);
      await expect(panel(app, name)).toHaveCount(0);
      await pickRoom(app, "general");
      await expect(bodies(roomView(app))).toHaveText(GENERAL);
      await expect(panel(app, name)).toHaveCount(0);
    });
  }

  test("Ctrl+F opens the search in place of any other panel; Escape in the box closes it", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await headerButton(app, "Member list").click();
    await expect(panel(app, "Members")).toBeVisible();
    await app.keyboard.press("Control+f");
    await expect(panel(app, "Members")).toHaveCount(0);
    const box = app.getByPlaceholder("Search general");
    await expect(box).toBeFocused();
    await box.press("Escape");
    await expect(panel(app, "Search messages")).toHaveCount(0);
  });

  test("Ctrl+F with the search already open goes back to its box and keeps what was typed", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.keyboard.press("Control+f");
    const box = app.getByPlaceholder("Search general");
    await box.fill("swap");
    await app.getByPlaceholder("Message #general").click();
    await expect(box).not.toBeFocused();
    await app.keyboard.press("Control+f");
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("swap");
  });

  test("Ctrl+F in a window over the search leaves the focus in that window", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.keyboard.press("Control+f");
    await expect(app.getByPlaceholder("Search general")).toBeFocused();
    await app.getByTitle("Create a poll").click();
    const field = app.getByPlaceholder("What do you want to ask?");
    await field.click();
    await expect(field).toBeFocused();
    await app.keyboard.press("Control+f");
    await expect(field).toBeFocused();
  });

  test("a reopened search starts empty, and an answer from before does not show", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await fake.answer(app, "search_status", { enabled: true, indexed: 10 });
    await fake.answer(app, "search_messages", [
      { room_id: "!general:x", room_name: "general", event_id: "$e2", sender: "@sam:matrix.org", sender_name: "Sam", body: "The swap is on Saturday.", timestamp: Date.now(), highlights: [] },
    ]);
    await fake.hold(app, "search_messages");
    await app.keyboard.press("Control+f");
    await app.getByPlaceholder("Search general").fill("swap");
    await fake.waiting(app, "search_messages");
    await app.keyboard.press("Escape");
    await app.keyboard.press("Control+f");
    await fake.unhold(app, "search_messages");
    await expect(app.getByPlaceholder("Search general")).toHaveValue("");
    await expect(app.locator(".search-hit")).toHaveCount(0);
  });

  test("of two searches, the answer to the newest one stays, whichever comes last", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    const hit = (body: string) => [
      { room_id: "!general:x", room_name: "general", event_id: "$e2", sender: "@sam:matrix.org", sender_name: "Sam", body, timestamp: Date.now(), highlights: [] },
    ];
    await fake.hold(app, "search_messages");
    await app.keyboard.press("Control+f");
    await app.getByPlaceholder("Search general").fill("first");
    await fake.waiting(app, "search_messages", 1);
    await app.getByPlaceholder("Search general").fill("second");
    await fake.waiting(app, "search_messages", 2);
    await fake.answer(app, "search_messages", hit("answer to the second"));
    await fake.release(app, "search_messages", 1);
    await expect(app.locator(".search-hit-body")).toHaveText("answer to the second");
    await fake.answer(app, "search_messages", hit("answer to the first"));
    await fake.release(app, "search_messages", 0);
    await fake.answer(app, "search_messages", []);
    await expect(app.locator(".search-hit-body")).toHaveText("answer to the second");
  });
});

test.describe("switching rooms", () => {
  test("a room visited again shows its messages once each, with what arrived meanwhile", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    await pickRoom(app, "photos");
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await fake.arrive(app, "!general:x", message("$new", ...MAYA, "While you were away"));
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await pickRoom(app, "general");
    await expect(bodies(roomView(app))).toHaveText([...GENERAL, "While you were away"]);
  });

  test("late updates of the room just left do not show in the next one", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    await pickRoom(app, "photos");
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await fake.emit(app, "timeline", { room_id: "!general:x", diffs: [{ op: "reset", values: [message("$late", ...MAYA, "Too late")] }] });
    await fake.emit(app, "typing", { room_id: "!general:x", users: [{ user_id: "@maya:matrix.org", name: "Maya" }] });
    await fake.arrive(app, "!photos:x", message("$p2", ...MAYA, "And peppers"));
    await expect(bodies(roomView(app))).toHaveText([...PHOTOS, "And peppers"]);
    await expect(app.locator(".typing-indicator")).toHaveText("");
  });

  test("going A, B, A while all of them are still opening ends on A, whole", async ({ app }) => {
    await openApp(app);
    await fake.hold(app, "open_room");
    await openRoom(app, "Garden Club", "general");
    await fake.waiting(app, "open_room", 1);
    await pickRoom(app, "photos");
    await fake.waiting(app, "open_room", 2);
    await pickRoom(app, "general");
    await fake.waiting(app, "open_room", 3);
    await fake.unhold(app, "open_room");
    await expect(app.getByPlaceholder("Message #general")).toBeVisible();
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    expect((await fake.calls(app, "open_room")).map((c) => c.roomId)).toEqual(["!general:x", "!photos:x", "!general:x"]);
    expect(await fake.listeners(app, "timeline")).toBe(1);
  });

  test("a room left before its view was ready is not opened after the next one", async ({ app }) => {
    await openApp(app);
    await fake.hold(app, LISTEN);
    await openRoom(app, "Garden Club", "general");
    await fake.waiting(app, LISTEN);
    await pickRoom(app, "photos");
    await fake.waiting(app, LISTEN, 2);
    // The room that is showing gets ready first, the one left behind last.
    await fake.release(app, LISTEN, 1);
    await fake.unhold(app, LISTEN);
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    expect((await fake.calls(app, "open_room")).map((c) => c.roomId)).toEqual(["!photos:x"]);
    expect(await fake.listeners(app, "timeline")).toBe(1);
    expect(await fake.listeners(app, "typing")).toBe(1);
  });

  test("the error of a room left behind does not show in the next one", async ({ app }) => {
    await openApp(app);
    await fake.hold(app, "open_room");
    await openRoom(app, "Garden Club", "general");
    await fake.waiting(app, "open_room");
    await pickRoom(app, "photos");
    await fake.waiting(app, "open_room", 2);
    await fake.fail(app, "open_room", "server unreachable");
    await fake.release(app, "open_room");
    await fake.restore(app, "open_room");
    await fake.unhold(app, "open_room");
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await expect(app.getByText("server unreachable")).toHaveCount(0);
  });

  test("a room that fails to open works when it is picked again", async ({ app }) => {
    await openApp(app);
    await fake.fail(app, "open_room", "server unreachable");
    await openRoom(app, "Garden Club", "general");
    await expect(app.getByText("server unreachable")).toBeVisible();
    await fake.restore(app, "open_room");
    await pickRoom(app, "photos");
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await pickRoom(app, "general");
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    await expect(app.getByText("server unreachable")).toHaveCount(0);
  });

  test("clicking the room that is open changes nothing", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    await app.getByPlaceholder("Message #general").fill("half a thought");
    await headerButton(app, "Member list").click();
    await pickRoom(app, "general");
    await expect(panel(app, "Members")).toBeVisible();
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("half a thought");
    expect(await fake.calls(app, "open_room")).toHaveLength(1);
  });

  test("a renamed or newly unread room stays open as it is", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    await headerButton(app, "Member list").click();
    await app.getByPlaceholder("Message #general").fill("half a thought");
    await updateRooms(app, { name: "greenhouse", unread_messages: 2, unread_notifications: 2 }, "!general:x");
    await expect(app.getByRole("heading", { name: "greenhouse" })).toBeVisible();
    await expect(app.getByPlaceholder("Message #greenhouse")).toHaveValue("half a thought");
    await expect(panel(app, "Members")).toBeVisible();
    expect(await fake.calls(app, "open_room")).toHaveLength(1);
  });

  test("a space reopens the room it was last on", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "photos");
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await expect(bodies(roomView(app))).toHaveText(["Everything is encrypted now"]);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await expect(app.locator(".room-item.selected")).toHaveText(/photos/);
  });

  test("leaving a room moves to the next one, and its space does not reopen it", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.locator(".room-item", { hasText: "general" }).first().click({ button: "right" });
    await app.getByRole("menuitem", { name: "Leave room" }).click();
    await app.getByRole("dialog").getByRole("button", { name: "Leave" }).click();
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await updateRooms(app, null, "!general:x");
    await expect(app.locator(".room-item", { hasText: "general" })).toHaveCount(0);

    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await expect(bodies(roomView(app))).toHaveText(["Everything is encrypted now"]);
    await app.getByRole("button", { name: "Garden Club", exact: true }).click();
    await expect(app.locator(".room-item.selected")).toHaveText(/photos/);
    await expect(app.getByText("Opening room…")).toHaveCount(0);
  });

  test("a room we are removed from while it is open says so, and a room not arrived yet still waits", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await updateRooms(app, null, "!general:x");
    await expect(app.getByRole("heading", { name: "You are no longer in this room" })).toBeVisible();
    await expect(app.getByText("Opening room…")).toHaveCount(0);
    await app.getByRole("button", { name: "Back to the list" }).click();
    await expect(app.locator(".space-home").getByRole("heading", { name: "Garden Club" })).toBeVisible();
  });

  test("a declined invitation closes; an accepted one turns into the room", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await pickRoom(app, "Book club");
    await fake.setTimeline(app, "!invited:x", [message("$b1", ...MAYA, "Welcome to the club")]);
    await app.getByRole("button", { name: "Accept" }).click();
    await updateRooms(app, { is_invite: false }, "!invited:x");
    await expect(bodies(roomView(app))).toHaveText(["Welcome to the club"]);

    await updateRooms(app, { is_invite: true }, "!invited:x");
    await app.getByRole("button", { name: "Decline" }).click();
    await expect(app.getByText("Pick a conversation on the left.")).toBeVisible();
  });

  test("a declined invitation closes when the list drops it before the answer arrives", async ({ app }) => {
    await openApp(app);
    await app.getByRole("button", { name: "Direct messages", exact: true }).click();
    await pickRoom(app, "Book club");
    await fake.hold(app, "decline_invite");
    await app.getByRole("button", { name: "Decline" }).click();
    await fake.waiting(app, "decline_invite");
    // The sync reports the room gone before the call returns.
    await updateRooms(app, null, "!invited:x");
    await fake.release(app, "decline_invite");
    await expect(app.getByText("Pick a conversation on the left.")).toBeVisible();
    await expect(app.getByRole("heading", { name: "You are no longer in this room" })).toHaveCount(0);
  });
});

test.describe("moving around a long room", () => {
  async function longRoom(page: Page) {
    await openApp(page);
    await fake.setTimeline(page, "!general:x", lines(100, 300));
    await openRoom(page, "Garden Club", "general");
    await inView(line(page, 299));
  }
  const line = (page: Page, n: number) => bodies(roomView(page)).filter({ hasText: `line ${n}.` });
  const pin = (n: number) => [{ event_id: `$l${n}`, sender: "@maya:matrix.org", sender_name: "Maya", timestamp: Date.now(), body: `line ${n}.` }];
  const hit = (n: number, room = "general") => [
    { room_id: `!${room}:x`, room_name: room, event_id: `$l${n}`, sender: "@maya:matrix.org", sender_name: "Maya", body: `line ${n}.`, timestamp: Date.now(), highlights: [] },
  ];

  test("a pinned message far up is reached with one click, and Jump to present returns", async ({ app }) => {
    await longRoom(app);
    await fake.answer(app, "pinned_messages", pin(110));
    await headerButton(app, "Pinned messages").click();
    await app.locator(".pinned-jump").click();
    await inView(line(app, 110));
    await jumpToPresent(app).click();
    await inView(line(app, 299));
    await expect(jumpToPresent(app)).toHaveCount(0);
    // And once more: the way back did not wear out the way there.
    await app.locator(".pinned-jump").click();
    await inView(line(app, 110));
  });

  test("a search result from older history is loaded and reached", async ({ app }) => {
    await longRoom(app);
    await fake.setHistory(app, "!general:x", [lines(50, 100), lines(0, 50)]);
    await fake.answer(app, "search_messages", hit(10));
    await app.keyboard.press("Control+f");
    await app.getByPlaceholder("Search general").fill("line");
    await app.locator(".search-hit").click();
    await inView(line(app, 10));
    await jumpToPresent(app).click();
    await inView(line(app, 299));
  });

  test("a pinned message that is not loaded yet is fetched and reached", async ({ app }) => {
    await longRoom(app);
    await fake.setHistory(app, "!general:x", [lines(50, 100), lines(0, 50)]);
    await fake.answer(app, "pinned_messages", pin(10));
    await headerButton(app, "Pinned messages").click();
    await fake.hold(app, "paginate_back");
    await app.locator(".pinned-jump").click();
    await fake.waiting(app, "paginate_back");
    await expect(app.getByText("Loading the message…")).toBeVisible();
    await fake.unhold(app, "paginate_back");
    await inView(line(app, 10));
    await expect(app.getByText("Loading the message…")).toHaveCount(0);
  });

  test("a pinned message that cannot be loaded says why", async ({ app }) => {
    await longRoom(app);
    await fake.answer(app, "pinned_messages", pin(10));
    await fake.fail(app, "paginate_back", "server unreachable");
    await headerButton(app, "Pinned messages").click();
    await app.locator(".pinned-jump").click();
    await expect(app.getByText("server unreachable")).toBeVisible();
    await expect(app.getByText("Loading the message…")).toHaveCount(0);
  });

  test("a quote and a pin notice lead to a message that is not loaded yet", async ({ app }) => {
    await openApp(app);
    const quote = { event_id: "$l10", sender: "@maya:matrix.org", sender_name: "Maya", body: "line 10.", unavailable: false };
    const notice = { kind: "state", body: "Maya pinned a message to this room.", media: null, link: { text: "a message", event_id: "$l20" }, subject: null };
    await fake.setTimeline(app, "!general:x", [
      ...lines(100, 300),
      message("$answer", ...MAYA, "My answer", { in_reply_to: quote }),
      message("$notice", ...MAYA, "", { content: notice }),
    ]);
    await fake.setHistory(app, "!general:x", [lines(50, 100), lines(0, 50)]);
    await openRoom(app, "Garden Club", "general");
    await app.getByRole("button", { name: "Jump to replied message" }).click();
    await inView(line(app, 10));
    await jumpToPresent(app).click();
    await app.getByRole("button", { name: "a message", exact: true }).click();
    await inView(line(app, 20));
  });

  test("scrolling away gives up a jump that is still loading", async ({ app }) => {
    await longRoom(app);
    await fake.setHistory(app, "!general:x", [lines(50, 100), lines(0, 50)]);
    await fake.answer(app, "pinned_messages", pin(10));
    await headerButton(app, "Pinned messages").click();
    await fake.hold(app, "paginate_back");
    await app.locator(".pinned-jump").click();
    await fake.waiting(app, "paginate_back");
    await app.locator(".timeline-scroll").hover();
    await app.mouse.wheel(0, 50);
    await expect(app.getByText("Loading the message…")).toHaveCount(0);
    await fake.unhold(app, "paginate_back");
    await app.waitForTimeout(300);
    await inView(line(app, 299));
  });

  test("a search result that no longer exists says so and leaves the view alone", async ({ app }) => {
    await longRoom(app);
    await fake.answer(app, "search_messages", hit(999));
    await app.keyboard.press("Control+f");
    await app.getByPlaceholder("Search general").fill("line");
    await app.locator(".search-hit").click();
    await expect(app.getByText("That message could not be found in this room.")).toBeVisible();
    await inView(line(app, 299));
  });

  test("a search result in another room opens that room at the message", async ({ app }) => {
    await openApp(app);
    await fake.setTimeline(app, "!photos:x", lines(50, 250));
    await fake.setHistory(app, "!photos:x", [lines(0, 50)]);
    await openRoom(app, "Garden Club", "general");
    await fake.answer(app, "search_messages", hit(10, "photos"));
    await app.keyboard.press("Control+f");
    await app.getByRole("checkbox", { name: "All rooms" }).check();
    await app.getByPlaceholder("Search all rooms").fill("line");
    await app.locator(".search-hit").click();
    await expect(app.getByPlaceholder("Message #photos")).toBeVisible();
    await inView(line(app, 10));
    // Coming back later is an ordinary visit, at the newest message.
    await pickRoom(app, "general");
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    await pickRoom(app, "photos");
    await inView(line(app, 249));
  });

  test("leaving during a jump stops it, with nothing left over in the next room", async ({ app }) => {
    await longRoom(app);
    await fake.setHistory(app, "!general:x", Array.from({ length: 20 }, (_, i) => [message(`$h${i}`, ...MAYA, `old ${i}`)]));
    await fake.answer(app, "search_messages", hit(999));
    await app.keyboard.press("Control+f");
    await app.getByPlaceholder("Search general").fill("line");
    await fake.hold(app, "paginate_back");
    await app.locator(".search-hit").click();
    await fake.waiting(app, "paginate_back");
    await pickRoom(app, "photos");
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await fake.unhold(app, "paginate_back");
    await fake.arrive(app, "!photos:x", message("$p2", ...MAYA, "And peppers"));
    await expect(bodies(roomView(app))).toHaveText([...PHOTOS, "And peppers"]);
    await expect(app.locator(".timeline .error")).toHaveCount(0);
  });

  test("a reply's quote leads to the original, also when that is far up", async ({ app }) => {
    await openApp(app);
    await fake.setTimeline(app, "!general:x", [
      ...lines(100, 300),
      message("$answer", ...MAYA, "My answer", {
        in_reply_to: { event_id: "$l105", sender: "@maya:matrix.org", sender_name: "Maya", body: "line 105.", unavailable: false },
      }),
    ]);
    await openRoom(app, "Garden Club", "general");
    await app.getByRole("button", { name: "Jump to replied message" }).click();
    await inView(line(app, 105));
    await jumpToPresent(app).click();
    await inView(app.getByText("My answer"));
  });

  test("messages that were on screen do not count as new after scrolling up; later ones do", async ({ app }) => {
    await longRoom(app);
    await fake.arrive(app, "!general:x", message("$seen", ...MAYA, "seen at once"));
    await inView(app.getByText("seen at once"));
    await app.locator(".timeline-scroll").evaluate((el) => (el.scrollTop = -1500));
    await expect(jumpToPresent(app)).toBeVisible();
    await fake.arrive(app, "!general:x", message("$unseen", ...MAYA, "not seen yet"));
    await expect(app.getByRole("button", { name: "1 new message" })).toBeVisible();
    await app.getByRole("button", { name: "1 new message" }).click();
    await inView(app.getByText("not seen yet"));
    await expect(app.locator(".jump-present")).toHaveCount(0);
  });

  test("a room with many unread messages opens on the first one, even far up", async ({ app }) => {
    await openApp(app);
    await updateRooms(app, { unread_messages: 150, unread_notifications: 150 }, "!general:x");
    await fake.setTimeline(app, "!general:x", [...lines(100, 150), { type: "readMarker", id: "marker" }, ...lines(150, 300)]);
    await openRoom(app, "Garden Club", "general");
    await inView(app.locator(".unread-divider"));
    await inView(line(app, 150));
    await expect(app.getByText("Could not find the first unread message.")).toHaveCount(0);
    await jumpToPresent(app).click();
    await inView(line(app, 299));
    // The bar leads back to the same place.
    await app.getByRole("button", { name: "Jump to first unread" }).click();
    await inView(line(app, 150));
  });

  test("the unread bar goes away with Mark as read, and stays away on the next visit", async ({ app }) => {
    await openApp(app);
    await fake.hold(app, "mark_read");
    await openRoom(app, "Garden Club", "photos");
    const bar = app.locator(".unread-bar");
    await expect(bar).toContainText("3 new messages");
    await fake.unhold(app, "mark_read");
    await bar.getByRole("button", { name: "Mark as read" }).click();
    await expect(bar).toHaveCount(0);
    await updateRooms(app, { unread_messages: 0, unread_notifications: 0 }, "!photos:x");
    await pickRoom(app, "general");
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    await pickRoom(app, "photos");
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await expect(bar).toHaveCount(0);
  });

  test("a room left before it counts as read is not marked as read", async ({ app }) => {
    await app.clock.install();
    await openApp(app);
    await openRoom(app, "Garden Club", "photos");
    await app.clock.runFor(200);
    await expect(bodies(roomView(app))).toHaveText(PHOTOS);
    await pickRoom(app, "general");
    await app.clock.runFor(5_000);
    await expect(bodies(roomView(app))).toHaveText(GENERAL);
    const read = (await fake.calls(app, "mark_read")).map((c) => c.roomId);
    expect(read).not.toContain("!photos:x");
    expect(read).toContain("!general:x");
  });
});

test("a space reopens its last room after a restart", async ({ app }) => {
  await openApp(app);
  const space = app.getByRole("button", { name: "Garden Club", exact: true });
  await space.click();
  await app.locator(".room-item", { hasText: "photos" }).first().click();
  await expect(app.locator(".timeline-header h2")).toContainText("photos");

  await app.reload();
  await space.click();
  await expect(app.locator(".timeline-header h2")).toContainText("photos");
});
