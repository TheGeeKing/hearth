// Scrolling back through a room: what is on screen may only move by what was scrolled.
import type { Page } from "@playwright/test";
import { test, expect, openApp, openRoom, fake, message, pickRoom } from "./fixtures";

const MAYA = ["@maya:matrix.org", "Maya"] as const;
const SAM = ["@sam:matrix.org", "Sam"] as const;
const GENERAL = "!general:x";
const NOON = new Date(2026, 5, 10, 12).getTime();

/** Message `n`, a few to a few hundred words long, all on one day. */
const varied = (n: number) =>
  message(`$m${n}`, ...(n % 8 < 4 ? MAYA : SAM), `${n} ${"some words of a message ".repeat(1 + ((n * 7919) % 23))}`, { timestamp: NOON + n * 1000 });
const short = (n: number) => message(`$m${n}`, ...MAYA, `line ${n}.`, { timestamp: NOON + n * 1000 });
const range = <T>(from: number, to: number, make: (n: number) => T) => Array.from({ length: to - from }, (_, i) => make(from + i));

/** Answer held calls to `cmd` as they come, `ms` later: `pages` are what `paginate_back` brings. */
const serve = (page: Page, cmd: string, ms: number, pages: unknown[][] = []) =>
  page.evaluate(([cmd, ms, pages, room]) => {
    const f = (window as any).__fake;
    let at = 0;
    let busy = false;
    setInterval(() => {
      if (busy || !f.heldCount(cmd)) return;
      busy = true;
      setTimeout(() => {
        const older = pages[at];
        if (older) {
          at++;
          // Like the SDK: the date divider at the top goes, a new one comes above the older messages.
          f.emit("timeline", { room_id: room, diffs: [
            { op: "remove", index: 0 },
            ...[...older].reverse().map((value) => ({ op: "pushFront", value })),
            { op: "pushFront", value: { type: "dateDivider", id: `divider${at}`, timestamp: (older[0] as any).timestamp } },
          ] });
        }
        if (cmd === "paginate_back") f.answer(cmd, at >= pages.length);
        while (f.heldCount(cmd)) f.release(cmd, 0);
        busy = false;
      }, ms);
    }, 5);
  }, [cmd, ms, pages, GENERAL] as const);

/**
 * Scroll by `step` px at most 60 times a second, `frames` times, and compare each painted frame with the one before.
 * Returns the frames where the view moved by something else (`jumps`), or where a message on screen
 * was pushed by another one (`pushes`), how many were held at an end of the list, and what was on
 * screen at the end.
 */
const scrollBy = (page: Page, step: number, frames: number, scroller = ".timeline-scroll") =>
  page.evaluate(([step, frames, scroller]) => new Promise<{ jumps: string[]; pushes: string[]; held: number; first: string }>((done) => {
    const el = document.querySelector<HTMLElement>(scroller)!;
    const onScreen = () => {
      const view = el.getBoundingClientRect();
      const found = new Map<string, number>();
      for (const row of el.querySelectorAll<HTMLElement>("[data-key]")) {
        const { top, bottom } = row.getBoundingClientRect();
        if (bottom > view.top && top < view.bottom) found.set(row.dataset.key!, top - view.top);
      }
      return found;
    };
    const jumps: string[] = [];
    const pushes: string[] = [];
    let before = onScreen();
    let scrolled = 0;
    let held = 0;
    let frame = 0;
    let steppedAt = 0;
    // What is painted: a new resize observer is called in the same frame, after the app's own has
    // corrected the view. A task after the frame could see an update that is not laid out yet.
    const nextFrame = () => requestAnimationFrame(() => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        sample();
      });
      observer.observe(el);
    });
    const sample = () => {
      const now = onScreen();
      const moves = [...now].filter(([key]) => before.has(key)).map(([key, top]) => top - before.get(key)!);
      // Rows may be pushed by one that grows on screen: the least moved one stands for the view.
      const off = Math.min(...moves.map((m) => Math.abs(m - scrolled)));
      if (moves.length === 0 || off > 2) jumps.push(`frame ${frame}: ${[...before.keys()][0]} -> ${[...now.keys()][0]}, off by ${off}`);
      const pushed = Math.max(...moves.map((m) => Math.abs(m - scrolled)));
      if (pushed > 2) pushes.push(`frame ${frame}: by ${pushed}`);
      before = now;
      if (frame > frames) return done({ jumps, pushes, held, first: [...now.keys()][0] });
      // Not in this frame: it would be painted before the app hears of it.
      setTimeout(() => {
        scrolled = 0;
        // A fast screen draws more often: those frames are compared too, but not scrolled in.
        if (performance.now() - steppedAt < 15) return nextFrame();
        steppedAt = performance.now();
        frame++;
        const from = el.scrollTop;
        el.scrollTop += step;
        scrolled = from - el.scrollTop;
        if (scrolled === 0) held++;
        nextFrame();
      });
    };
    nextFrame();
  }), [step, frames, scroller] as const);

/** Pictures of 400x300 that take `ms` to load, whatever is asked for. */
async function slowPictures(page: Page, ms: number) {
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__.convertFileSrc = (src: string) => `/__media/${encodeURIComponent(src)}`;
  });
  await page.route("**/__media/**", async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="teal"/></svg>',
    });
  });
}

/** A picture whose sender did not say how large it is, as some bridges and clients do. */
const unsized = (n: number, mime: string) =>
  message(`$m${n}`, ...MAYA, "", {
    timestamp: NOON + n * 1000,
    content: { kind: "image", body: "", media: { src: `mxc://x/${n}`, thumb: null, mime, filename: "a", size: 1, width: null, height: null } },
  });
const link = (n: number, url: string) => message(`$m${n}`, ...MAYA, url, { timestamp: NOON + n * 1000 });

for (const [name, make] of [["one-line", short], ["mixed", varied]] as const) {
  test(`${name} messages: loaded history scrolls by without a jump, up and down`, async ({ app }) => {
    await openApp(app);
    await fake.setTimeline(app, GENERAL, range(0, 400, make));
    await openRoom(app, "Garden Club", "general");
    await expect(app.locator('[data-key="$m399"]')).toBeInViewport();
    const up = await scrollBy(app, -60, 150);
    expect(up.jumps).toEqual([]);
    expect((await scrollBy(app, 60, 150)).jumps).toEqual([]);
  });
}

test("older pages arrive without a jump, and are there before the top is reached", async ({ app }) => {
  await openApp(app);
  await fake.setTimeline(app, GENERAL, [{ type: "dateDivider", id: "divider0", timestamp: NOON }, ...range(400, 440, varied)]);
  await fake.hold(app, "paginate_back");
  await serve(app, "paginate_back", 200, range(1, 11, (p) => range(400 - p * 40, 440 - p * 40, varied)));
  await openRoom(app, "Garden Club", "general");
  await expect(app.locator('[data-key="$m439"]')).toBeInViewport();
  const { jumps, held } = await scrollBy(app, -60, 200);
  expect(jumps).toEqual([]);
  expect(held).toBe(0);
});

test("a page that arrives once the top is reached does not move the messages", async ({ app }) => {
  await openApp(app);
  await fake.setTimeline(app, GENERAL, [{ type: "dateDivider", id: "divider0", timestamp: NOON }, ...range(400, 440, varied)]);
  await fake.hold(app, "paginate_back");
  await serve(app, "paginate_back", 600, range(1, 4, (p) => range(400 - p * 40, 440 - p * 40, varied)));
  await openRoom(app, "Garden Club", "general");
  await expect(app.locator('[data-key="$m439"]')).toBeInViewport();
  const { jumps, held } = await scrollBy(app, -60, 240);
  expect(held).toBeGreaterThan(0);
  expect(jumps).toEqual([]);
});

test("previews that load while scrolling do not move the messages", async ({ app }) => {
  await openApp(app);
  await fake.answer(app, "link_preview", {
    url: "", site: "Site", title: "A title", description: "words ".repeat(30),
    image: "mxc://x/p", image_type: "image/png", image_width: 400, image_height: 250,
  });
  await fake.hold(app, "link_preview");
  await serve(app, "link_preview", 150);
  await fake.setTimeline(app, GENERAL, range(0, 200, (n) => (n % 7 ? short(n) : message(`$m${n}`, ...MAYA, `see https://example.org/${n}`, { timestamp: NOON + n * 1000 }))));
  await openRoom(app, "Garden Club", "general");
  await expect(app.locator('[data-key="$m199"]')).toBeInViewport();
  expect((await scrollBy(app, -25, 150)).jumps).toEqual([]);
});

const LATE: [string, (n: number) => unknown, Record<string, unknown> | null][] = [
  ["pictures without a size", (n) => unsized(n, "image/png"), null],
  ["GIFs without a size", (n) => unsized(n, "image/gif"), null],
  ["link previews", (n) => link(n, `see https://example.org/${n}`), { site: "Site", title: "A title", description: "words ".repeat(30), image_type: "image/png" }],
  ["links to a GIF", (n) => link(n, `https://example.org/${n}.gif`), { site: null, title: null, description: null, image_type: "image/gif" }],
];
for (const [name, make, preview] of LATE) {
  const content = (from: number, to: number) => range(from, to, (n) => (n % 5 ? varied(n) : make(n)));
  /** Everything comes so late that it arrives for messages on screen. */
  const slowly = async (app: Page) => {
    await slowPictures(app, 700);
    await openApp(app);
    if (!preview) return;
    await fake.answer(app, "link_preview", { url: "", image: "mxc://x/p", image_width: null, image_height: null, ...preview });
    await fake.hold(app, "link_preview");
    await serve(app, "link_preview", 900);
  };

  test(`${name} that load late push no message while scrolling, up and down`, async ({ app }) => {
    await slowly(app);
    await fake.setTimeline(app, GENERAL, content(0, 300));
    await openRoom(app, "Garden Club", "general");
    await expect(app.locator('[data-key="$m299"]')).toBeInViewport();
    for (const step of [-50, 50]) {
      const { jumps, pushes } = await scrollBy(app, step, 150);
      expect(jumps).toEqual([]);
      expect(pushes).toEqual([]);
    }
  });

  test(`${name} that load late push no message in the view of older messages`, async ({ app }) => {
    await slowly(app);
    await fake.setTimeline(app, GENERAL, range(500, 540, short));
    await fake.setHistory(app, GENERAL, range(0, 20, (p) => range(480 - p, 481 - p, short)));
    await fake.setContext(app, "$m101", { around: content(60, 140), before: [content(20, 60)], after: [] });
    await fake.answer(app, "pinned_messages", [{ event_id: "$m101", sender: MAYA[0], sender_name: MAYA[1], timestamp: NOON, body: "101" }]);
    await openRoom(app, "Garden Club", "general");
    await app.locator(".timeline-header").getByTitle("Pinned messages").click();
    await app.locator(".pinned-jump").click();
    await expect(app.locator('.focused-scroll [data-key="$m101"]')).toBeInViewport();
    const { jumps, pushes } = await scrollBy(app, -30, 120, ".focused-scroll");
    expect(jumps).toEqual([]);
    expect(pushes).toEqual([]);
  });
}

test("a picture without a size takes its real one once it is out of sight", async ({ app }) => {
  await slowPictures(app, 50);
  await openApp(app);
  await fake.setTimeline(app, GENERAL, range(0, 120, (n) => (n === 104 ? unsized(n, "image/png") : varied(n))));
  await openRoom(app, "Garden Club", "general");
  await expect(app.locator('[data-key="$m119"]')).toBeInViewport();
  const picture = app.locator('[data-key="$m104"] img');
  await expect.poll(() => picture.evaluate((el: HTMLElement) => el.style.width)).toBe("360px");
});

test("rows far from the view are dropped once scrolling stops", async ({ app }) => {
  await openApp(app);
  await fake.setTimeline(app, GENERAL, range(0, 400, varied));
  await openRoom(app, "Garden Club", "general");
  await expect(app.locator('[data-key="$m399"]')).toBeInViewport();
  const { first } = await scrollBy(app, -60, 200);
  await expect.poll(() => app.locator(".timeline-scroll [data-key]").count()).toBeLessThanOrEqual(120);
  await expect(app.locator(`[data-key="${first}"]`)).toBeInViewport();
});

test.describe("when older messages cannot be loaded", () => {
  const calls = async (page: Page) => (await fake.calls(page, "paginate_back")).length;
  /** A room too short to fill the screen, which asks for older messages by itself. */
  const shortRoom = async (page: Page) => {
    await openApp(page);
    await fake.setTimeline(page, GENERAL, range(10, 13, short));
    await fake.setHistory(page, GENERAL, [range(0, 10, short)]);
  };

  test("a short room tries again only now and then, and loads them once it can", async ({ app }) => {
    await shortRoom(app);
    await fake.fail(app, "paginate_back", "server unreachable");
    await openRoom(app, "Garden Club", "general");
    await expect(app.getByText("server unreachable")).toBeVisible();
    await app.waitForTimeout(4000);
    const tried = await calls(app);
    expect(tried).toBeGreaterThan(1);
    expect(tried).toBeLessThan(5);
    await fake.restore(app, "paginate_back");
    await expect(app.locator('[data-key="$m0"]')).toBeVisible();
    await expect(app.getByText("server unreachable")).toHaveCount(0);
  });

  test("they load at once when the device is back online", async ({ app }) => {
    await shortRoom(app);
    await fake.fail(app, "paginate_back", "server unreachable");
    await openRoom(app, "Garden Club", "general");
    // The pause after the third failure is much longer than what is waited for below.
    await expect.poll(() => calls(app), { timeout: 10_000 }).toBe(3);
    await fake.restore(app, "paginate_back");
    await app.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(app.locator('[data-key="$m0"]')).toBeVisible({ timeout: 1500 });
  });

  test("a load that was under way when the device came back online is tried again at once", async ({ app }) => {
    await shortRoom(app);
    await fake.fail(app, "paginate_back", "server unreachable");
    await fake.hold(app, "paginate_back");
    await openRoom(app, "Garden Club", "general");
    await fake.waiting(app, "paginate_back");
    await app.evaluate(() => window.dispatchEvent(new Event("online")));
    await fake.release(app, "paginate_back");
    // Without a pause, which would be 2 seconds.
    await expect.poll(() => calls(app), { timeout: 1000, intervals: [50] }).toBe(2);
    // That was for one failure only: the next one is followed by a pause.
    await fake.release(app, "paginate_back");
    await app.waitForTimeout(1000);
    expect(await calls(app)).toBe(2);
  });

  test("a failure that a given-up jump kept quiet is still said when scrolling back fails", async ({ app }) => {
    await openApp(app);
    await fake.setTimeline(app, GENERAL, range(100, 200, short));
    await fake.answer(app, "pinned_messages", [
      { event_id: "$m10", sender: MAYA[0], sender_name: MAYA[1], timestamp: NOON, body: "line 10." },
    ]);
    await openRoom(app, "Garden Club", "general");
    await app.locator(".timeline-header").getByTitle("Pinned messages").click();
    await fake.fail(app, "paginate_back", "server unreachable");
    await fake.hold(app, "paginate_back");
    await app.locator(".pinned-jump").click();
    await fake.waiting(app, "paginate_back");
    await app.locator(".timeline-scroll").hover();
    await app.mouse.wheel(0, 50);
    await expect(app.getByText("Loading the message…")).toHaveCount(0);
    await fake.unhold(app, "paginate_back");
    await app.waitForTimeout(300);
    await expect(app.getByText("server unreachable")).toHaveCount(0);
    await app.locator(".timeline-scroll").evaluate((el) => (el.scrollTop = -el.scrollHeight));
    await expect(app.getByText("server unreachable")).toBeVisible();
    expect(await calls(app)).toBeGreaterThan(1);
  });

  test("leaving the room ends the tries", async ({ app }) => {
    await shortRoom(app);
    await fake.fail(app, "paginate_back", "server unreachable");
    await fake.hold(app, "paginate_back");
    await openRoom(app, "Garden Club", "general");
    await fake.waiting(app, "paginate_back");
    await pickRoom(app, "photos");
    await expect(app.getByPlaceholder("Message #photos")).toBeVisible();
    await fake.unhold(app, "paginate_back");
    await app.waitForTimeout(3000);
    const rooms = (await fake.calls(app, "paginate_back")).map((c) => c.roomId);
    expect(rooms.filter((r) => r === GENERAL)).toHaveLength(1);
  });
});
