import { test, expect, openApp, openRoom, fake } from "./fixtures";

const box = (page: import("@playwright/test").Page, room = "general") => page.getByPlaceholder(`Message #${room}`);

test.describe("writing messages", () => {
  test("Enter sends the trimmed text into this room and clears the box", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).fill("  hello garden  ");
    await box(app).press("Enter");
    await expect(box(app)).toHaveValue("");
    const sent = await fake.calls(app, "send_message");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ roomId: "!general:x", body: "hello garden" });
  });

  test("Shift+Enter makes a new line and blank text is never sent", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).fill("   ");
    await box(app).press("Enter");
    await box(app).fill("one");
    await box(app).press("Shift+Enter");
    await box(app).type("two");
    await expect(box(app)).toHaveValue("one\ntwo");
    expect(await fake.calls(app, "send_message")).toHaveLength(0);
  });

  test("an unsent message waits in its room while you visit another, and comes back", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).fill("half a thought");
    await app.locator(".room-item", { hasText: "photos" }).first().click();
    await expect(box(app, "photos")).toHaveValue("");
    await box(app, "photos").fill("photo words");
    await app.locator(".room-item", { hasText: "general" }).first().click();
    await expect(box(app)).toHaveValue("half a thought");
    await app.locator(".room-item", { hasText: "photos" }).first().click();
    await expect(box(app, "photos")).toHaveValue("photo words");
  });

  test("a message that cannot be sent is reported and the text stays", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await fake.fail(app, "send_message", "no network");
    await box(app).fill("will fail");
    await box(app).press("Enter");
    await expect(app.getByText(/no network/)).toBeVisible();
    await expect(box(app)).toHaveValue("will fail");
  });

  test("@ offers the room's members; Enter picks one and a real mention is sent", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).click();
    await box(app).type("hi @ma");
    const option = app.getByRole("option", { name: /Maya/ });
    await expect(option).toBeVisible();
    await box(app).press("Enter");
    await expect(box(app)).toHaveValue(/hi @Maya /);
    await box(app).press("Enter");
    const sent = await fake.calls(app, "send_message");
    expect(sent[0]).toMatchObject({ roomId: "!general:x" });
    expect(JSON.stringify(sent[0])).toContain("@maya:matrix.org");
  });

  test("Escape closes the mention list without picking", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await box(app).type("@sa");
    await expect(app.getByRole("option", { name: /Sam/ })).toBeVisible();
    await box(app).press("Escape");
    await expect(app.getByRole("option")).toHaveCount(0);
    await expect(box(app)).toHaveValue("@sa");
  });

  test("the emoji panel opens, inserts an emoji, and closes again", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    const toggle = app.getByRole("button", { name: "Emoji, GIFs and stickers" });
    await toggle.click();
    await expect(app.getByRole("tab", { name: "Emoji" })).toBeVisible();
    await app.getByPlaceholder("Search emoji").fill("grinning");
    const first = app.locator(".emoji-cell").first();
    await expect(first).toBeVisible();
    await first.click();
    await expect(box(app)).not.toHaveValue("");
    await toggle.click();
    await expect(app.getByRole("tab", { name: "Emoji" })).toHaveCount(0);
  });

  test("the GIF and sticker tabs load, and a failed GIF search says why", async ({ app }) => {
    await openApp(app);
    await openRoom(app, "Garden Club", "general");
    await app.getByRole("button", { name: "Emoji, GIFs and stickers" }).click();
    await app.getByRole("tab", { name: "Stickers" }).click();
    await expect(app.getByTitle("Garden friends")).toBeVisible();
    await fake.fail(app, "search_gifs", "rate limited");
    await app.getByRole("tab", { name: "GIFs" }).click();
    await app.getByRole("button", { name: "Trending" }).click();
    await expect(app.getByText(/rate limited/)).toBeVisible();
    await expect(app.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("with no GIF key the GIF tab points to the settings", async ({ app }) => {
    await openApp(app);
    await fake.answer(app, "get_settings", { gif_provider: "giphy", gif_send_mode: "upload", gif_rating: "g", has_giphy_key: false, has_klipy_key: false, notifications: true, close_to_tray: false });
    await openRoom(app, "Garden Club", "general");
    await app.getByRole("button", { name: "Emoji, GIFs and stickers" }).click();
    await app.getByRole("tab", { name: "GIFs" }).click();
    await expect(app.getByText("GIF search needs a free API key")).toBeVisible();
  });
});
