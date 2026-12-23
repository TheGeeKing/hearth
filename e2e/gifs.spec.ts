// GIFs: linked ones in the chat, and the picker.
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

test("a message that is only a GIF link shows the GIF, not the link", async ({ app }) => {
  await withMessages(app, [message("$g", ...MAYA, URL_)]);
  await expect(roomView(app).locator(".link-preview img")).toBeVisible();
  await expect(roomView(app).locator(".message a")).toHaveCount(0);
  // With the GIF hidden there would be nothing left: the link is back.
  await roomView(app).locator(".link-preview").hover();
  await app.getByRole("button", { name: "Hide preview" }).click();
  await expect(bodies(roomView(app))).toHaveText([URL_]);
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
