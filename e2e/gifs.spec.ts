// GIFs: linked ones in the chat, where the picker opens, and favourites.
import { bodies, expect, fake, message, openApp, openRoom, roomView, test } from "./fixtures";
import type { Page } from "@playwright/test";

const MAYA = ["@maya:matrix.org", "Maya"] as const;
const URL_ = "https://media1.giphy.com/media/abc/giphy.gif";
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const GIF_PREVIEW = {
  title: null, description: null, site: null, image: '{"url":"mxc://hs.org/gif"}', image_type: "image/gif", image_width: 300, image_height: 200,
};
const rendition = (url: string) => ({ url, width: 200, height: 140, size: 1 });
const FOUND = { id: "g1", title: "Happy wave", preview: rendition(PIXEL), full: rendition(URL_) };
const FILE = {
  src: '{"url":"mxc://hs.org/file"}', thumb: null, mime: "image/gif", filename: "dance.gif", size: 1, width: 300, height: 200,
};

async function withMessages(app: Page, items: unknown[], preview: unknown = GIF_PREVIEW) {
  await app.addInitScript(() => {
    if (location.protocol === "http:" && !localStorage.getItem("prefs")) localStorage.setItem("prefs", JSON.stringify({ encryptedLinkPreviews: true }));
  });
  // The usual stand-in is not a complete picture, and one that fails to load brings its link back.
  await app.addInitScript((pixel) => {
    const internals = (window as any).__TAURI_INTERNALS__;
    const usual = internals.convertFileSrc;
    internals.convertFileSrc = (src: string) => (src.includes("broken") ? usual(src) : `${pixel}#${encodeURIComponent(src)}`);
  }, PIXEL);
  await openApp(app);
  await fake.answer(app, "link_preview", preview);
  await fake.answer(app, "search_gifs", { provider: "giphy", gifs: [FOUND], next: null });
  await fake.setTimeline(app, "!general:x", items);
  await openRoom(app, "Garden Club", "general");
}
const toggle = (app: Page) => app.getByRole("button", { name: "Emoji, GIFs and stickers" });
async function openGifs(app: Page) {
  await toggle(app).click();
  await app.getByRole("tab", { name: "GIFs" }).click();
}
const panel = (app: Page) => app.locator(".expression-panel");
const card = (app: Page, name: string) => panel(app).locator(".gif-card", { hasText: name });
const back = (app: Page) => panel(app).getByRole("button", { name: "All categories" });

test("a message that is only a GIF link shows the GIF, not the link", async ({ app }) => {
  await withMessages(app, [message("$g", ...MAYA, URL_)]);
  await expect(roomView(app).locator(".link-preview img")).toBeVisible();
  await expect(roomView(app).locator(".message a")).toHaveCount(0);
  // With the GIF hidden there would be nothing left: the link is back.
  await roomView(app).locator(".link-preview").hover();
  await app.getByRole("button", { name: "Hide preview" }).click();
  await expect(bodies(roomView(app))).toHaveText([URL_]);
});

test("the hidden link of a GIF can be copied from its menu", async ({ app }) => {
  await app.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await withMessages(app, [message("$g", ...MAYA, URL_)]);
  await roomView(app).locator(".link-preview img").click({ button: "right" });
  await app.getByRole("menuitem", { name: "Copy link", exact: true }).click();
  await expect.poll(() => app.evaluate(() => navigator.clipboard.readText())).toBe(URL_);
});

test("a GIF link stays in a sentence", async ({ app }) => {
  await withMessages(app, [message("$g", ...MAYA, `look ${URL_}`)]);
  await expect(roomView(app).locator(".link-preview img")).toBeVisible();
  await expect(roomView(app).getByText(URL_)).toBeVisible();
});

for (const [when, preview] of Object.entries({
  "the homeserver has no preview": null,
  "the GIF does not load": { ...GIF_PREVIEW, image: '{"url":"mxc://hs.org/broken"}' },
})) {
  test(`a GIF link stays when ${when}`, async ({ app }) => {
    await withMessages(app, [message("$g", ...MAYA, URL_)], preview);
    await expect(bodies(roomView(app)).getByText(URL_)).toBeVisible();
  });
}

test("the picker opens above its button", async ({ app }) => {
  await withMessages(app, []);
  await toggle(app).click();
  const button = (await toggle(app).boundingBox())!;
  const box = (await panel(app).boundingBox())!;
  expect(box.x).toBeLessThan(button.x);
  expect(box.x + box.width).toBeGreaterThanOrEqual(button.x + button.width);
  expect(box.x + box.width - (button.x + button.width)).toBeLessThan(24);
  expect(box.y + box.height).toBeLessThanOrEqual(button.y);
});

test("a GIF starred in the picker is sent again from the favourites", async ({ app }) => {
  await withMessages(app, []);
  await openGifs(app);
  await expect(card(app, "Trending")).toBeVisible();
  await expect(card(app, "Favourites")).toHaveCount(0);
  await card(app, "Trending").click();
  await panel(app).locator(".gif-item").hover();
  await panel(app).getByRole("button", { name: "Add to favourite GIFs" }).click();
  expect(await fake.calls(app, "send_gif")).toEqual([]);
  await back(app).click();
  // The first card, now that there is one.
  await expect(panel(app).locator(".gif-card").first()).toHaveText("Favourites");
  await card(app, "Favourites").click();
  await expect(panel(app).locator(".gif-cell")).toHaveCount(1);
  await panel(app).getByPlaceholder("Search favourites").fill("nothing");
  await expect(panel(app).getByText("No favourite matches.")).toBeVisible();
  await panel(app).getByPlaceholder("Search favourites").fill("wave");
  await panel(app).locator(".gif-cell").click();
  await expect(panel(app)).toHaveCount(0);
  expect(await fake.calls(app, "send_gif")).toMatchObject([{ roomId: "!general:x", provider: "giphy", id: "g1", url: URL_ }]);
});

test("GIFs starred in a chat, linked or posted as files, are sent again without an API key", async ({ app }) => {
  const posted = message("$f", ...MAYA, "", { content: { kind: "image", body: "", media: FILE } });
  await withMessages(app, [message("$g", ...MAYA, URL_), posted]);
  await fake.answer(app, "get_settings", { gif_provider: "giphy", gif_send_mode: "upload", gif_rating: "g", has_giphy_key: false, has_klipy_key: false, notifications: true, close_to_tray: false });
  for (const picture of [".link-preview .image-wrap", ".message-body > .image-wrap"]) {
    await roomView(app).locator(picture).hover();
    await roomView(app).locator(picture).getByRole("button", { name: "Add to favourite GIFs" }).click();
  }
  await openGifs(app);
  await expect(panel(app).locator(".gif-cell img")).toHaveCount(2);
  // The latest starred comes first.
  await panel(app).locator(".gif-cell").first().click();
  await expect(panel(app)).toHaveCount(0);
  expect(await fake.calls(app, "send_saved_gif")).toMatchObject([{ roomId: "!general:x", src: FILE.src, filename: "dance.gif" }]);
  await openGifs(app);
  await panel(app).locator(".gif-cell").last().click();
  await expect(panel(app)).toHaveCount(0);
  expect((await fake.calls(app, "send_message")).at(-1)).toMatchObject({ roomId: "!general:x", body: URL_ });
});

/** Answers `search_gifs` with pages of 24, three of them. */
const paged = (app: Page) =>
  app.evaluate((pixel) => {
    const internals = (window as any).__TAURI_INTERNALS__;
    const usual = internals.invoke;
    (window as any).__asked = [];
    internals.invoke = async (cmd: string, args: any, options: unknown) => {
      if (cmd !== "search_gifs") return usual(cmd, args, options);
      (window as any).__asked.push([args.query, args.cursor]);
      const from = args.cursor ?? 0;
      const gifs = Array.from({ length: 24 }, (_, i) => {
        const size = { url: `${pixel}#${args.query}${from + i}`, width: 200, height: 100 + ((from + i) % 5) * 40, size: 1 };
        return { id: `${args.query}${from + i}`, title: `${args.query} ${from + i}`, preview: size, full: size };
      });
      return { provider: "giphy", gifs, next: from < 48 ? from + 24 : null };
    };
  }, PIXEL);
const asked = (app: Page) => app.evaluate(() => (window as any).__asked);

test("a category opens like a search, and loads more as it is scrolled", async ({ app }) => {
  await withMessages(app, []);
  await fake.answer(app, "gif_categories", [
    { name: "high five", query: "high five gif", preview_url: PIXEL },
    { name: "aww", query: "aww", preview_url: null },
  ]);
  await paged(app);
  await openGifs(app);
  await expect(panel(app).locator(".gif-card")).toHaveText(["Trending", "high five", "aww"]);
  // Looking at the cards costs no search.
  expect(await asked(app)).toEqual([]);
  await card(app, "high five").click();
  await expect(panel(app).getByRole("heading", { name: "high five" })).toBeVisible();
  await expect(panel(app).locator(".gif-cell")).toHaveCount(24);
  expect(await asked(app)).toEqual([["high five gif", null]]);

  const places = () => panel(app).locator(".gif-column").evaluateAll((columns) => columns.map((c) => [...c.querySelectorAll(".gif-cell")].map((g) => g.getAttribute("title"))));
  const before = await places();
  const toEnd = () => panel(app).locator(".gif-scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await toEnd();
  await expect(panel(app).locator(".gif-cell")).toHaveCount(48);
  // What was already there has not moved.
  const after = await places();
  before.forEach((column, i) => expect(after[i].slice(0, column.length)).toEqual(column));
  await toEnd();
  await expect(panel(app).locator(".gif-cell")).toHaveCount(72);
  await toEnd();
  expect(await asked(app)).toEqual([["high five gif", null], ["high five gif", 24], ["high five gif", 48]]);

  await back(app).click();
  await expect(card(app, "aww")).toBeVisible();
  await panel(app).getByPlaceholder("Search GIPHY").fill("cat");
  await expect(panel(app).locator(".gif-cell").first()).toHaveAttribute("title", "cat 0");
  await panel(app).getByPlaceholder("Search GIPHY").fill("");
  await expect(card(app, "aww")).toBeVisible();
});

test("a page that fails keeps the GIFs there are, and can be tried again", async ({ app }) => {
  await withMessages(app, []);
  await fake.answer(app, "search_gifs", { provider: "giphy", gifs: [FOUND], next: 1 });
  await openGifs(app);
  await fake.hold(app, "search_gifs");
  await card(app, "Trending").click();
  await fake.unhold(app, "search_gifs");
  // The second page holds the same GIF: that is the end, not a loop.
  await expect(panel(app).locator(".gif-cell")).toHaveCount(1);
  await expect.poll(async () => (await fake.calls(app, "search_gifs")).length).toBe(2);
  await fake.fail(app, "search_gifs", "rate limited");
  await panel(app).getByPlaceholder("Search GIPHY").fill("wave");
  await expect(panel(app).getByText("rate limited")).toBeVisible();
  await expect(panel(app).locator(".gif-cell")).toHaveCount(1);
  await fake.answer(app, "search_gifs", { provider: "giphy", gifs: [FOUND, { ...FOUND, id: "g2" }], next: null });
  await panel(app).getByRole("button", { name: "Try again" }).click();
  await expect(panel(app).locator(".gif-cell")).toHaveCount(2);
});

test("without categories the other cards still work", async ({ app }) => {
  await withMessages(app, []);
  await fake.fail(app, "gif_categories", "offline");
  await openGifs(app);
  await expect(panel(app).getByText("Couldn't load the categories: offline")).toBeVisible();
  await card(app, "Trending").click();
  await expect(panel(app).locator(".gif-cell")).toHaveCount(1);
});

test("the picker uses the provider chosen in the settings, or the only one with a key", async ({ app }) => {
  await withMessages(app, []);
  const settings = { gif_provider: "klipy", gif_send_mode: "upload", gif_rating: "g", has_giphy_key: true, has_klipy_key: true, notifications: true, close_to_tray: false };
  await fake.answer(app, "get_settings", settings);
  await openGifs(app);
  await expect(panel(app).getByPlaceholder("Search KLIPY")).toBeVisible();
  await expect(panel(app).getByRole("button", { name: "GIPHY" })).toHaveCount(0);
  await toggle(app).click();
  await fake.answer(app, "get_settings", { ...settings, has_klipy_key: false });
  await openGifs(app);
  await expect(panel(app).getByPlaceholder("Search GIPHY")).toBeVisible();
});
