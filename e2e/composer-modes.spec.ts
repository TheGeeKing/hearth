import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, pickRoom, roomView } from "./fixtures";

const box = (page: Page) => roomView(page).locator("textarea");
const context = (page: Page) => page.locator(".composer-context");
const row = (page: Page, text: string) => roomView(page).locator(".message", { hasText: text });
const PHOTO = "Send a photo of the bed!";
const SWAP = "The swap is on Saturday.";
const MINT = "I'll bring the mint.";
const FILE = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") };

async function act(page: Page, text: string, button: "Reply" | "Edit") {
  await row(page, text).hover();
  await row(page, text).locator(".message-actions").getByTitle(button, { exact: true }).click();
}

test.beforeEach(async ({ app }) => {
  await openApp(app);
  await openRoom(app, "Garden Club", "general");
  await expect(row(app, MINT)).toBeVisible();
});

test.describe("replying", () => {
  test("a reply can be left with Cancel or Escape; the typed text stays and the box has focus", async ({ app }) => {
    await box(app).fill("my words");
    for (const leave of ["Cancel", "Escape"]) {
      await act(app, PHOTO, "Reply");
      await expect(context(app)).toContainText(`Replying to Jules — ${PHOTO}`);
      await expect(box(app)).toBeFocused();
      await expect(box(app)).toHaveValue("my words");
      if (leave === "Escape") await box(app).press("Escape");
      else await context(app).getByRole("button", { name: "Cancel" }).click();
      await expect(context(app)).toHaveCount(0);
      await expect(box(app)).toHaveValue("my words");
      await expect(box(app)).toBeFocused();
    }
    await box(app).press("Enter");
    await expect.poll(() => fake.calls(app, "send_message")).toHaveLength(1);
    expect((await fake.calls(app, "send_message"))[0]).toMatchObject({ body: "my words", replyTo: null });
  });

  test("picking another message replies to that one, and only once", async ({ app }) => {
    await act(app, PHOTO, "Reply");
    await act(app, SWAP, "Reply");
    await expect(context(app)).toContainText(`Replying to Sam — ${SWAP}`);
    await box(app).fill("See you there");
    await box(app).press("Enter");
    await expect(context(app)).toHaveCount(0);
    await box(app).fill("Anyone else?");
    await box(app).press("Enter");
    await expect.poll(() => fake.calls(app, "send_message")).toHaveLength(2);
    expect((await fake.calls(app, "send_message")).map((c) => c.replyTo)).toEqual(["$e2", null]);
  });

  test("leaving the room drops the reply but keeps the text", async ({ app }) => {
    await act(app, PHOTO, "Reply");
    await box(app).fill("half a reply");
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toHaveValue("");
    await expect(context(app)).toHaveCount(0);
    await pickRoom(app, "general");
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("half a reply");
    await expect(context(app)).toHaveCount(0);
  });

  test("a reply that fails to send is still a reply when it is sent again", async ({ app }) => {
    await act(app, PHOTO, "Reply");
    await box(app).fill("Here it is");
    await fake.fail(app, "send_message", "no network");
    await box(app).press("Enter");
    await expect(app.getByText("no network")).toBeVisible();
    await expect(box(app)).toHaveValue("Here it is");
    await expect(context(app)).toContainText("Replying to Jules");
    await fake.restore(app, "send_message");
    await box(app).press("Enter");
    await expect.poll(() => fake.calls(app, "send_message")).toHaveLength(2);
    expect((await fake.calls(app, "send_message"))[1]).toMatchObject({ body: "Here it is", replyTo: "$e1" });
    await expect(context(app)).toHaveCount(0);
    await expect(box(app)).toHaveValue("");
  });
});

test.describe("editing", () => {
  test("an edit sets the unsent text aside; leaving it any way brings the text back", async ({ app }) => {
    await box(app).fill("unsent");
    for (const leave of ["Escape", "Cancel"]) {
      await act(app, MINT, "Edit");
      await expect(context(app)).toContainText("Editing your message");
      await expect(box(app)).toHaveValue(MINT);
      await expect(box(app)).toBeFocused();
      await box(app).fill("changed my mind");
      if (leave === "Escape") await box(app).press("Escape");
      else await context(app).getByRole("button", { name: "Cancel" }).click();
      await expect(context(app)).toHaveCount(0);
      await expect(box(app)).toHaveValue("unsent");
    }
    expect(await fake.calls(app, "edit_message")).toHaveLength(0);
  });

  test("saving an edit sends it as an edit and brings the unsent text back", async ({ app }) => {
    await box(app).fill("unsent");
    await act(app, MINT, "Edit");
    await box(app).fill("I'll bring the sage.");
    await box(app).press("Enter");
    await expect(context(app)).toHaveCount(0);
    await expect(box(app)).toHaveValue("unsent");
    expect(await fake.calls(app, "edit_message")).toEqual([
      { roomId: "!general:x", itemRef: "$e3", body: "I'll bring the sage.", threadId: null },
    ]);
    expect(await fake.calls(app, "send_message")).toHaveLength(0);
  });

  test("Up in an empty box edits the last own message, and Escape gives the empty box back", async ({ app }) => {
    await box(app).press("ArrowUp");
    await expect(box(app)).toHaveValue(MINT);
    await box(app).press("Escape");
    await expect(box(app)).toHaveValue("");
    await expect(context(app)).toHaveCount(0);
    // With text in the box, Up only moves the caret.
    await box(app).fill("typing");
    await box(app).press("ArrowUp");
    await expect(context(app)).toHaveCount(0);
  });

  test("replying and editing take each other's place", async ({ app }) => {
    await box(app).fill("unsent");
    await act(app, PHOTO, "Reply");
    await act(app, MINT, "Edit");
    await expect(context(app)).toHaveText(/^Editing your message/);
    await expect(box(app)).toHaveValue(MINT);
    await act(app, PHOTO, "Reply");
    await expect(context(app)).toHaveText(/^Replying to Jules/);
    await expect(box(app)).toHaveValue("unsent");
    await box(app).press("Escape");
    await expect(context(app)).toHaveCount(0);
  });

  test("leaving the room in the middle of an edit drops it, not the unsent text", async ({ app }) => {
    await box(app).fill("unsent");
    await act(app, MINT, "Edit");
    await box(app).fill("half an edit");
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toHaveValue("");
    await pickRoom(app, "general");
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("unsent");
    expect(await fake.calls(app, "edit_message")).toHaveLength(0);
  });

  test("an edit that fails is still an edit: trying again does not post a new message", async ({ app }) => {
    await box(app).fill("unsent");
    await act(app, MINT, "Edit");
    await box(app).fill("I'll bring the sage.");
    await fake.fail(app, "edit_message", "no network");
    await box(app).press("Enter");
    await expect(app.getByText("no network")).toBeVisible();
    await expect(context(app)).toContainText("Editing your message");
    await expect(box(app)).toHaveValue("I'll bring the sage.");
    await fake.restore(app, "edit_message");
    await box(app).press("Enter");
    await expect.poll(() => fake.calls(app, "edit_message")).toHaveLength(2);
    expect(await fake.calls(app, "send_message")).toHaveLength(0);
    await expect(box(app)).toHaveValue("unsent");
  });
});

test.describe("sending", () => {
  test("what is typed while a message is on its way stays in the box", async ({ app }) => {
    await fake.hold(app, "send_message");
    await box(app).fill("first");
    await box(app).press("Enter");
    await fake.waiting(app, "send_message");
    await expect(box(app)).toHaveValue("");
    await box(app).fill("second");
    await fake.unhold(app, "send_message");
    await box(app).press("Enter");
    await expect
      .poll(async () => (await fake.calls(app, "send_message")).map((c) => c.body))
      .toEqual(["first", "second"]);
    await expect(box(app)).toHaveValue("");
  });

  test("a message that fails late does not replace what was typed since", async ({ app }) => {
    await fake.hold(app, "send_message");
    await box(app).fill("first");
    await box(app).press("Enter");
    await fake.waiting(app, "send_message");
    await box(app).fill("second");
    await fake.fail(app, "send_message", "no network");
    await fake.unhold(app, "send_message");
    await expect(app.getByText("no network")).toBeVisible();
    // Both texts are still there.
    await expect(box(app)).toHaveValue("first\nsecond");
  });

  test("a message that fails after leaving its room waits there, not in the next one", async ({ app }) => {
    await fake.hold(app, "send_message");
    await box(app).fill("for general");
    await box(app).press("Enter");
    await fake.waiting(app, "send_message");
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toHaveValue("");
    await fake.fail(app, "send_message", "no network");
    await fake.unhold(app, "send_message");
    await app.getByPlaceholder("Message #photos").fill("for photos");
    await pickRoom(app, "general");
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("for general");
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toHaveValue("for photos");
  });

  test("a message that fails after leaving its room and coming back is shown there", async ({ app }) => {
    await fake.hold(app, "send_message");
    await box(app).fill("for general");
    await box(app).press("Enter");
    await fake.waiting(app, "send_message");
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toBeVisible();
    await pickRoom(app, "general");
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("");
    await fake.fail(app, "send_message", "no network");
    await fake.unhold(app, "send_message");
    await expect(app.getByPlaceholder("Message #general")).toHaveValue("for general");
    await expect(app.getByText("no network")).toBeVisible();
  });

  test("the error goes away on a click, and the message can be sent again", async ({ app }) => {
    await fake.fail(app, "send_message", "no network");
    await box(app).fill("try me");
    await box(app).press("Enter");
    const error = app.getByText("no network");
    await error.click();
    await expect(error).toHaveCount(0);
    await fake.restore(app, "send_message");
    await box(app).press("Enter");
    await expect(box(app)).toHaveValue("");
    await expect.poll(() => fake.calls(app, "send_message")).toHaveLength(2);
  });

  test("Escape takes the files out of the tray first, then leaves the reply", async ({ app }) => {
    await act(app, PHOTO, "Reply");
    await app.locator('input[type="file"]').setInputFiles(FILE);
    await expect(app.locator(".staged")).toHaveCount(1);
    await expect(box(app)).toBeFocused();
    await box(app).press("Escape");
    await expect(app.locator(".staged")).toHaveCount(0);
    await expect(context(app)).toBeVisible();
    await box(app).press("Escape");
    await expect(context(app)).toHaveCount(0);
  });

  test("the text is sent before the files, with the reply", async ({ app }) => {
    await act(app, PHOTO, "Reply");
    await app.locator('input[type="file"]').setInputFiles([FILE, { ...FILE, name: "second.txt" }]);
    await box(app).fill("look at these");
    await fake.hold(app, "send_message");
    await box(app).press("Enter");
    await fake.waiting(app, "send_message");
    // The files wait until the server has the text.
    expect(await fake.calls(app, "send_file_bytes")).toHaveLength(0);
    await fake.unhold(app, "send_message");
    await expect(app.locator(".staged")).toHaveCount(0);
    expect(await fake.order(app, ["send_message", "send_file_bytes"])).toEqual(["send_message", "send_file_bytes", "send_file_bytes"]);
    const [text] = await fake.calls(app, "send_message");
    expect(text).toMatchObject({ body: "look at these", now: true });
    expect(text.replyTo).toBeTruthy();
    for (const headers of await fake.callHeaders(app, "send_file_bytes")) {
      expect(headers).not.toHaveProperty("x-caption");
      expect(headers).not.toHaveProperty("x-reply-to");
    }
    await expect(box(app)).toHaveValue("");
    await expect(context(app)).toHaveCount(0);
  });

  test("text that could not be sent stays, with its files", async ({ app }) => {
    await app.locator('input[type="file"]').setInputFiles(FILE);
    await box(app).fill("look");
    await fake.fail(app, "send_message", "no network");
    await box(app).press("Enter");
    await expect(app.getByText("no network")).toBeVisible();
    await expect(box(app)).toHaveValue("look");
    await expect(app.locator(".staged")).toHaveCount(1);
    expect(await fake.calls(app, "send_file_bytes")).toHaveLength(0);
  });

  test("a file that fails is tried again without its text", async ({ app }) => {
    await app.locator('input[type="file"]').setInputFiles(FILE);
    await box(app).fill("look");
    await fake.fail(app, "send_file_bytes", "too big");
    await box(app).press("Enter");
    await expect(app.getByText("too big")).toBeVisible();
    await expect(box(app)).toHaveValue("");
    await expect(app.locator(".staged")).toHaveCount(1);
    await fake.restore(app, "send_file_bytes");
    await box(app).press("Enter");
    await expect(app.locator(".staged")).toHaveCount(0);
    expect(await fake.calls(app, "send_message")).toHaveLength(1);
  });

  test("text added while a file uploads is kept; only what was sent goes", async ({ app }) => {
    await app.locator('input[type="file"]').setInputFiles(FILE);
    await expect(app.locator(".staged")).toHaveCount(1);
    await box(app).fill("the plan");
    await fake.answer(app, "send_file_bytes", undefined);
    await fake.hold(app, "send_file_bytes");
    await box(app).press("Enter");
    await fake.waiting(app, "send_file_bytes");
    // The text is gone from the box already.
    await expect(box(app)).toHaveValue("");
    await box(app).pressSequentially("and more");
    await fake.unhold(app, "send_file_bytes");
    await expect(app.locator(".staged")).toHaveCount(0);
    await expect(box(app)).toHaveValue("and more");
  });

  test("someone tagged while a file uploads is still tagged when the text left is sent", async ({ app }) => {
    await app.locator('input[type="file"]').setInputFiles(FILE);
    await box(app).fill("the plan");
    await fake.answer(app, "send_file_bytes", undefined);
    await fake.hold(app, "send_file_bytes");
    await box(app).press("Enter");
    await fake.waiting(app, "send_file_bytes");
    await row(app, PHOTO).locator(".sender").click();
    await app.getByRole("dialog", { name: "Profile of @jules:matrix.org" }).getByRole("button", { name: "Mention" }).click();
    await fake.unhold(app, "send_file_bytes");
    await expect(app.locator(".staged")).toHaveCount(0);
    await expect(box(app)).toHaveValue("@Jules ");
    await box(app).press("Enter");
    await expect.poll(() => fake.calls(app, "send_message")).toHaveLength(2);
    expect((await fake.calls(app, "send_message"))[1]).toMatchObject({
      body: "@Jules",
      mentions: [{ user_id: "@jules:matrix.org", text: "@Jules" }],
    });
  });

  test("files in the tray do not follow to another room", async ({ app }) => {
    await app.locator('input[type="file"]').setInputFiles(FILE);
    await expect(app.locator(".staged")).toHaveCount(1);
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toBeVisible();
    await expect(app.locator(".staged")).toHaveCount(0);
  });

  test("text written before restarting the app is still there", async ({ app }) => {
    await box(app).fill("before the restart");
    await app.reload();
    await openRoom(app, "Garden Club", "general");
    await expect(box(app)).toHaveValue("before the restart");
  });
});

test.describe("the pop-ups of the message box", () => {
  test("Escape closes the mention list first, then leaves the reply", async ({ app }) => {
    await act(app, PHOTO, "Reply");
    await box(app).pressSequentially("@sa");
    await expect(app.getByRole("option", { name: /Sam/ })).toBeVisible();
    await box(app).press("Escape");
    await expect(app.getByRole("option")).toHaveCount(0);
    await expect(context(app)).toBeVisible();
    await box(app).press("Escape");
    await expect(context(app)).toHaveCount(0);
    await expect(box(app)).toHaveValue("@sa");
  });

  test("the emoji panel closes with Escape, a click outside and its button, and the reply stays", async ({ app }) => {
    const toggle = app.getByRole("button", { name: "Emoji, GIFs and stickers" });
    const panel = app.locator(".expression-panel");
    await act(app, PHOTO, "Reply");
    for (const close of [
      () => app.keyboard.press("Escape"),
      () => app.locator(".timeline-header h2").click(),
      () => toggle.click(),
    ]) {
      await toggle.click();
      await expect(app.getByPlaceholder("Search emoji")).toBeFocused();
      await close();
      await expect(panel).toHaveCount(0);
      await expect(context(app)).toBeVisible();
    }
  });

  test("a poll opened from the keyboard over the emoji panel closes first on Escape", async ({ app }) => {
    await app.getByRole("button", { name: "Emoji, GIFs and stickers" }).click();
    await expect(app.getByPlaceholder("Search emoji")).toBeFocused();
    await app.getByTitle("Create a poll").focus();
    await app.keyboard.press("Enter");
    const poll = app.getByRole("dialog");
    await expect(poll).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(poll).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(app.locator(".expression-panel")).toHaveCount(0);
  });

  test("the emoji panel does not stay open in the next room", async ({ app }) => {
    await app.getByRole("button", { name: "Emoji, GIFs and stickers" }).click();
    await expect(app.locator(".expression-panel")).toBeVisible();
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toBeVisible();
    await expect(app.locator(".expression-panel")).toHaveCount(0);
  });

  test("a mention asked from a profile goes into this room's box once", async ({ app }) => {
    await box(app).fill("hello");
    await row(app, PHOTO).locator(".sender").click();
    await app.getByRole("dialog", { name: "Profile of @jules:matrix.org" }).getByRole("button", { name: "Mention" }).click();
    await expect(app.getByRole("dialog")).toHaveCount(0);
    await expect(box(app)).toHaveValue("hello @Jules ");
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toHaveValue("");
    await pickRoom(app, "general");
    await expect(box(app)).toHaveValue("hello @Jules ");
  });
});
