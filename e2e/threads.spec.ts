import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, LISTEN, message, bodies, roomView, threadPanel, pickRoom } from "./fixtures";

const MAYA = ["@maya:matrix.org", "Maya"] as const;
const summary = (reply_count: number) => ({
  reply_count, latest_sender: "@maya:matrix.org", latest_sender_name: "Maya", latest_body: "latest",
});

const seeds = message("$seeds", ...MAYA, "Which seeds?", { thread: summary(3) });
const tools = message("$tools", ...MAYA, "Which tools?", { thread: summary(1) });
const quiet = message("$quiet", ...MAYA, "Nobody answered this");
const SEEDS = ["Which seeds?", "Basil", "Chives", "Dill"];
const TOOLS = ["Which tools?", "A spade"];

/** A room with a thread of three replies, one of one reply, and a message without a thread. */
async function gardenWithThreads(page: Page) {
  await openApp(page);
  await fake.setTimeline(page, "!general:x", [seeds, tools, quiet]);
  await fake.setThread(page, "$seeds", [
    seeds,
    message("$s1", ...MAYA, "Basil"),
    message("$s2", "@sam:matrix.org", "Sam", "Chives"),
    message("$s3", "@alex:matrix.org", "Alex", "Dill", { can_edit: true }),
  ]);
  await fake.setThread(page, "$tools", [tools, message("$t1", ...MAYA, "A spade")]);
  await openRoom(page, "Garden Club", "general");
  await expect(bodies(roomView(page))).toHaveText(["Which seeds?", "Which tools?", "Nobody answered this"]);
}

const row = (page: Page, text: string) => roomView(page).locator(".message", { hasText: text });
const openThread = (page: Page, root: string) => row(page, root).locator(".thread-chip").click();
const closeThread = (page: Page) => threadPanel(page).getByTitle("Close thread").click();
const replyBox = (page: Page) => page.getByPlaceholder("Reply in thread");
const threadCalls = (page: Page) => fake.order(page, ["open_thread", "close_thread"]);

test.describe("opening and closing threads", () => {
  test("a thread shows its root, every reply in order, and their count", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await expect(threadPanel(app).locator(".thread-divider")).toHaveText("3 replies");
    expect(await fake.calls(app, "open_thread")).toEqual([{ roomId: "!general:x", threadId: "$seeds" }]);
  });

  test("a thread closed and reopened several times still has every reply, once", async ({ app }) => {
    await gardenWithThreads(app);
    for (let i = 0; i < 4; i++) {
      await openThread(app, "Which seeds?");
      await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
      await expect(threadPanel(app).locator(".thread-divider")).toHaveText("3 replies");
      await closeThread(app);
      await expect(threadPanel(app)).toHaveCount(0);
    }
    expect(await threadCalls(app)).toEqual(Array(4).fill(["open_thread", "close_thread"]).flat());
    expect((await fake.open(app)).thread).toBeNull();
    expect(await fake.listeners(app, "thread-timeline")).toBe(0);
  });

  test("switching straight from one thread to another and back shows each one whole", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await openThread(app, "Which tools?");
    await expect(bodies(threadPanel(app))).toHaveText(TOOLS);
    await expect(threadPanel(app).locator(".thread-divider")).toHaveText("1 reply");
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    // The previous thread is always closed before the next one opens.
    expect(await threadCalls(app)).toEqual(["open_thread", "close_thread", "open_thread", "close_thread", "open_thread"]);
    expect((await fake.open(app)).thread).toEqual({ roomId: "!general:x", threadId: "$seeds" });
  });

  test("clicking the open thread's button again leaves it as it is", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await replyBox(app).fill("half a reply");
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await expect(replyBox(app)).toHaveValue("half a reply");
    expect(await threadCalls(app)).toEqual(["open_thread"]);
  });

  test("a message without replies opens as an empty thread, and takes the first reply", async ({ app }) => {
    await gardenWithThreads(app);
    await row(app, "Nobody answered this").hover();
    await row(app, "Nobody answered this").getByTitle("Create thread").click();
    await expect(bodies(threadPanel(app))).toHaveText(["Nobody answered this"]);
    await expect(threadPanel(app).getByText("No replies yet.")).toBeVisible();
    await expect(threadPanel(app).locator(".thread-divider")).toHaveCount(0);

    await replyBox(app).fill("Now I do");
    await replyBox(app).press("Enter");
    await expect.poll(() => fake.calls(app, "send_message")).toHaveLength(1);
    expect((await fake.calls(app, "send_message"))[0]).toMatchObject({ roomId: "!general:x", threadId: "$quiet", body: "Now I do" });
    await fake.arriveInThread(app, "$quiet", message("$q1", "@alex:matrix.org", "Alex", "Now I do"));
    await expect(threadPanel(app).locator(".thread-divider")).toHaveText("1 reply");
    await expect(threadPanel(app).getByText("No replies yet.")).toHaveCount(0);
  });
});

test.describe("replies and late updates", () => {
  test("a reply that arrives while the thread is open is added and counted", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await fake.arriveInThread(app, "$seeds", message("$s4", ...MAYA, "Fennel"));
    await expect(bodies(threadPanel(app))).toHaveText([...SEEDS, "Fennel"]);
    await expect(threadPanel(app).locator(".thread-divider")).toHaveText("4 replies");
    // Replies belong to the panel, not to the room.
    await expect(roomView(app).getByText("Fennel")).toHaveCount(0);
  });

  test("a reply that arrives while the thread is closed is there when it reopens", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await closeThread(app);
    await fake.arriveInThread(app, "$seeds", message("$s4", ...MAYA, "Fennel"));
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText([...SEEDS, "Fennel"]);
    await expect(threadPanel(app).locator(".thread-divider")).toHaveText("4 replies");
  });

  test("a thread that arrives in parts ends up whole and in order", async ({ app }) => {
    await gardenWithThreads(app);
    await fake.setThread(app, "$seeds", [message("$s3", "@alex:matrix.org", "Alex", "Dill")]);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(["Dill"]);
    await fake.emit(app, "thread-timeline", {
      room_id: "!general:x", thread_id: "$seeds", diffs: [
        { op: "pushFront", value: message("$s2", "@sam:matrix.org", "Sam", "Chives") },
        { op: "pushFront", value: message("$s1", ...MAYA, "Basil") },
        { op: "pushFront", value: seeds },
      ],
    });
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await expect(threadPanel(app).locator(".thread-divider")).toHaveText("3 replies");
  });

  test("late updates of the previous thread, or of another room, do not reach this one", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await openThread(app, "Which tools?");
    await expect(bodies(threadPanel(app))).toHaveText(TOOLS);
    const late = [{ op: "pushBack", value: message("$late", ...MAYA, "Too late") }];
    await fake.emit(app, "thread-timeline", { room_id: "!general:x", thread_id: "$seeds", diffs: late });
    await fake.emit(app, "thread-timeline", { room_id: "!photos:x", thread_id: "$tools", diffs: late });
    // Events are handled in order: once this one shows, the late ones have been dealt with.
    await fake.arriveInThread(app, "$tools", message("$t2", ...MAYA, "A rake"));
    await expect(bodies(threadPanel(app))).toHaveText([...TOOLS, "A rake"]);
  });

  test("an edit and a removal change only their reply, and the count follows", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    const diffs = (d: unknown[]) => fake.emit(app, "thread-timeline", { room_id: "!general:x", thread_id: "$seeds", diffs: d });
    await diffs([{ op: "set", index: 1, value: message("$s1", ...MAYA, "Thai basil") }]);
    await expect(bodies(threadPanel(app))).toHaveText(["Which seeds?", "Thai basil", "Chives", "Dill"]);
    await diffs([{ op: "remove", index: 2 }]);
    await expect(bodies(threadPanel(app))).toHaveText(["Which seeds?", "Thai basil", "Dill"]);
    await expect(threadPanel(app).locator(".thread-divider")).toHaveText("2 replies");
  });
});

test.describe("a first reply", () => {
  test("the first reply to a message stays under it when the thread is opened again", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await closeThread(app);
    await fake.arriveInThread(app, "$quiet", message("$q1", ...MAYA, "Hello?"));
    await fake.arrive(app, "!general:x", { ...quiet, thread: summary(1) });
    await openThread(app, "Nobody answered this");
    await expect(bodies(threadPanel(app))).toHaveText(["Nobody answered this", "Hello?"]);
  });
});

test.describe("threads that are slow or fail", () => {
  test("a thread closed while it is still loading can be reopened", async ({ app }) => {
    await gardenWithThreads(app);
    await fake.hold(app, "open_thread");
    await openThread(app, "Which seeds?");
    await fake.waiting(app, "open_thread");
    await closeThread(app);
    await expect(threadPanel(app)).toHaveCount(0);
    await fake.unhold(app, "open_thread");
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    expect(await fake.listeners(app, "thread-timeline")).toBe(1);
  });

  test("a thread closed before it started loading is never opened in the backend", async ({ app }) => {
    await gardenWithThreads(app);
    // The panel subscribes to the backend's updates first; it is closed before that is done.
    await fake.hold(app, LISTEN);
    await openThread(app, "Which seeds?");
    await fake.waiting(app, LISTEN);
    await closeThread(app);
    await fake.unhold(app, LISTEN);
    await openThread(app, "Which tools?");
    await expect(bodies(threadPanel(app))).toHaveText(TOOLS);
    await closeThread(app);
    const opened = (await fake.calls(app, "open_thread")).map((c) => c.threadId);
    expect(opened).toEqual(["$tools"]);
    expect((await fake.open(app)).thread).toBeNull();
    expect(await fake.listeners(app, "thread-timeline")).toBe(0);
  });

  test("a thread closed while it waits for the server is not left open", async ({ app }) => {
    await gardenWithThreads(app);
    await fake.hold(app, "open_thread");
    await openThread(app, "Which seeds?");
    await fake.waiting(app, "open_thread");
    await closeThread(app);
    await fake.unhold(app, "open_thread");
    await expect(threadPanel(app)).toHaveCount(0);
    await expect.poll(async () => (await fake.open(app)).thread).toBeNull();
  });

  test("of two threads opened quickly, the last one stays open whichever finishes first", async ({ app }) => {
    await gardenWithThreads(app);
    await fake.hold(app, "open_thread");
    await openThread(app, "Which seeds?");
    await fake.waiting(app, "open_thread");
    await openThread(app, "Which tools?");
    await fake.waiting(app, "open_thread", 2);
    await fake.release(app, "open_thread", 1);
    await expect(bodies(threadPanel(app))).toHaveText(TOOLS);
    await fake.unhold(app, "open_thread");
    await expect.poll(async () => (await fake.open(app)).thread?.threadId).toBe("$tools");
    await expect(bodies(threadPanel(app))).toHaveText(TOOLS);
  });

  test("a reply sent while the thread is still opening waits for it and goes through", async ({ app }) => {
    await gardenWithThreads(app);
    await fake.hold(app, "open_thread");
    await openThread(app, "Which seeds?");
    await fake.waiting(app, "open_thread");
    await replyBox(app).fill("Parsley");
    await replyBox(app).press("Enter");
    await fake.unhold(app, "open_thread");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await expect(replyBox(app)).toHaveValue("");
    await expect(threadPanel(app).locator(".error")).toHaveCount(0);
    expect((await fake.calls(app, "send_message")).map((c) => [c.body, c.threadId])).toEqual([["Parsley", "$seeds"]]);
  });

  test("a long thread that loads in pieces ends up with every reply, back to its root", async ({ app }) => {
    await gardenWithThreads(app);
    const replies = Array.from({ length: 11 }, (_, i) => message(`$long${i}`, ...MAYA, `Reply ${i + 1}`));
    await fake.setThread(app, "$seeds", [seeds, ...replies], 3);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(["Which seeds?", ...replies.map((r) => r.content.body)]);
  });

  test("a thread that cannot be opened says why, and opens on the next try", async ({ app }) => {
    await gardenWithThreads(app);
    await fake.fail(app, "open_thread", "thread not found");
    await openThread(app, "Which seeds?");
    await expect(threadPanel(app).getByText("thread not found")).toBeVisible();
    await closeThread(app);
    await fake.restore(app, "open_thread");
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await expect(threadPanel(app).getByText("thread not found")).toHaveCount(0);
  });

  test("the error of a thread left behind does not show in the next one", async ({ app }) => {
    await gardenWithThreads(app);
    await fake.hold(app, "open_thread");
    await openThread(app, "Which seeds?");
    await fake.waiting(app, "open_thread");
    await openThread(app, "Which tools?");
    await fake.waiting(app, "open_thread", 2);
    await fake.fail(app, "open_thread", "thread not found");
    await fake.release(app, "open_thread");
    await fake.restore(app, "open_thread");
    await fake.unhold(app, "open_thread");
    await expect(bodies(threadPanel(app))).toHaveText(TOOLS);
    await expect(threadPanel(app).locator(".error")).toHaveCount(0);
  });

  test("a reply that fails to send is reported and kept, and the report can be dismissed", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await fake.fail(app, "send_message", "no network");
    await replyBox(app).fill("Parsley");
    await replyBox(app).press("Enter");
    const error = threadPanel(app).getByText("no network");
    await expect(error).toBeVisible();
    await expect(replyBox(app)).toHaveValue("Parsley");
    await error.click();
    await expect(error).toHaveCount(0);
  });
});

test.describe("threads and the rest of the room", () => {
  test("leaving the room closes the thread; coming back starts without it", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await pickRoom(app, "photos");
    await expect(app.getByText("Look at these tomatoes")).toBeVisible();
    await expect(threadPanel(app)).toHaveCount(0);
    expect(await fake.order(app, ["open_room", "open_thread", "close_thread"])).toEqual(["open_room", "open_thread", "close_thread", "open_room"]);
    await pickRoom(app, "general");
    await expect(bodies(roomView(app))).toHaveCount(3);
    await expect(threadPanel(app)).toHaveCount(0);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
  });

  test("each thread and the room keep their own unsent text", async ({ app }) => {
    await gardenWithThreads(app);
    const room = app.getByPlaceholder("Message #general");
    await room.fill("for the room");
    await openThread(app, "Which seeds?");
    await expect(replyBox(app)).toHaveValue("");
    await replyBox(app).fill("about seeds");
    await openThread(app, "Which tools?");
    await expect(replyBox(app)).toHaveValue("");
    await replyBox(app).fill("about tools");
    await openThread(app, "Which seeds?");
    await expect(replyBox(app)).toHaveValue("about seeds");
    await closeThread(app);
    await expect(room).toHaveValue("for the room");
    await pickRoom(app, "photos");
    await pickRoom(app, "general");
    await openThread(app, "Which tools?");
    await expect(replyBox(app)).toHaveValue("about tools");
  });

  test("editing a reply can be left with Escape, and the unsent reply comes back", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    await replyBox(app).fill("unsent");
    await threadPanel(app).locator(".message", { hasText: "Dill" }).hover();
    await threadPanel(app).locator(".message", { hasText: "Dill" }).getByTitle("Edit").click();
    const edit = threadPanel(app).locator("textarea");
    await expect(edit).toHaveValue("Dill");
    await edit.press("Escape");
    await expect(threadPanel(app).getByText("Editing your message")).toHaveCount(0);
    await expect(replyBox(app)).toHaveValue("unsent");
    // Escape left the edit, not the thread.
    await expect(threadPanel(app)).toBeVisible();
  });

  test("an edit under way in one thread does not follow to the next", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await threadPanel(app).locator(".message", { hasText: "Dill" }).hover();
    await threadPanel(app).locator(".message", { hasText: "Dill" }).getByTitle("Edit").click();
    await threadPanel(app).locator("textarea").fill("Dill, changed");
    await openThread(app, "Which tools?");
    await expect(replyBox(app)).toHaveValue("");
    await openThread(app, "Which seeds?");
    await expect(replyBox(app)).toHaveValue("");
    expect(await fake.calls(app, "edit_message")).toHaveLength(0);
  });

  test("the menu inside a thread leaves out what only works in the room", async ({ app }) => {
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await threadPanel(app).getByText("Basil").click({ button: "right", position: { x: 5, y: 5 } });
    await expect(app.getByRole("menuitem", { name: "View source" })).toBeVisible();
    await expect(app.getByRole("menuitem", { name: "Mark as unread" })).toHaveCount(0);
  });

  test("freeing a long history leaves the open thread alone", async ({ app }) => {
    await app.clock.install();
    await gardenWithThreads(app);
    await openThread(app, "Which seeds?");
    await expect(bodies(threadPanel(app))).toHaveText(SEEDS);
    // Past 300 loaded messages the room is reopened after a few idle seconds at the bottom.
    const many = Array.from({ length: 320 }, (_, i) => message(`$m${i}`, ...MAYA, `line ${i}`));
    await fake.emit(app, "timeline", { room_id: "!general:x", diffs: [{ op: "append", values: many }] });
    await expect(roomView(app).getByText("line 319")).toBeVisible();
    await fake.arrive(app, "!general:x", message("$last", ...MAYA, "the last line"));
    await expect(roomView(app).getByText("the last line")).toBeVisible();
    await app.clock.runFor(10_000);
    await fake.arriveInThread(app, "$seeds", message("$s4", ...MAYA, "Fennel"));
    await expect(bodies(threadPanel(app))).toHaveText([...SEEDS, "Fennel"]);
    // Once the thread is closed the history may go, with nothing new arriving.
    await closeThread(app);
    await app.clock.runFor(10_000);
    await expect.poll(() => fake.calls(app, "open_room")).toHaveLength(2);
  });
});
