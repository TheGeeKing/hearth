import { expect, fake, openApp, test } from "./fixtures";

// The fake backend holds every call to what the Rust source says (see fixtures.ts).
// These cases call it directly; each ends by clearing the problems it was meant to cause.
const invoke = (page: import("@playwright/test").Page, cmd: string, args?: unknown) =>
  page.evaluate(
    ([c, a]) => (window as any).__TAURI_INTERNALS__.invoke(c, a).then((v: unknown) => ({ ok: v }), (e: unknown) => ({ failed: String(e) })),
    [cmd, args] as const,
  );

test.describe("the fake backend and the Rust commands", () => {
  test("refuses a command that does not exist, and says so on the console", async ({ app, problems }) => {
    await openApp(app);
    expect(await invoke(app, "no_such_command", {})).toEqual({ failed: expect.stringContaining("not a command of the Rust side") });
    await expect.poll(() => problems.length).toBe(1);
    expect(problems[0]).toContain("backend contract broken");
    problems.length = 0;
  });

  test("refuses an unknown argument, a missing one, and null where there is no Option", async ({ app, problems }) => {
    await openApp(app);
    expect(await invoke(app, "pinned_events", { room: "!a:b" })).toEqual({
      failed: expect.stringMatching(/no argument "room".*needs "roomId"/),
    });
    expect(await invoke(app, "pinned_events", {})).toEqual({ failed: expect.stringContaining('needs "roomId"') });
    expect(await invoke(app, "pinned_events", { roomId: null })).toEqual({ failed: expect.stringContaining("not null") });
    expect(await invoke(app, "pinned_events", { roomId: "!a:b" })).toEqual({ ok: [] });
    expect(await invoke(app, "knock_room", { target: "#a:b", reason: null })).toEqual({ ok: "#a:b" });
    await expect.poll(() => problems.length).toBe(3);
    problems.length = 0;
  });

  test("refuses an answer, a failure or a hold for a command that does not exist", async ({ app }) => {
    await openApp(app);
    await expect(fake.answer(app, "no_such_command", 1)).rejects.toThrow(/not a command of the Rust side/);
    await expect(fake.fail(app, "no_such_command", "x")).rejects.toThrow(/not a command of the Rust side/);
    await expect(fake.hold(app, "no_such_command")).rejects.toThrow(/not a command of the Rust side/);
  });

  test("keeps the headers of a raw body, decoded, apart from the arguments", async ({ app }) => {
    await openApp(app);
    await app.evaluate(() =>
      (window as any).__TAURI_INTERNALS__.invoke("set_room_avatar", new Uint8Array([1, 2, 3]), {
        headers: { "x-room-id": "%21general%3Ax", "x-mime": "image%2Fpng" },
      }),
    );
    expect(await fake.callHeaders(app, "set_room_avatar")).toEqual([{ "x-room-id": "!general:x", "x-mime": "image/png" }]);
    expect(await fake.calls(app, "set_room_avatar")).toEqual([{ bytes: 3 }]);
  });

  test("pins and unpins per room, as set_pinned says", async ({ app }) => {
    await openApp(app);
    await app.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke("set_pinned", { roomId: "!general:x", eventId: "$a", pinned: true }));
    expect(await invoke(app, "set_pinned", { roomId: "!general:x", eventId: "$b", pinned: true })).toEqual({ ok: ["$a", "$b"] });
    expect(await invoke(app, "set_pinned", { roomId: "!general:x", eventId: "$a", pinned: false })).toEqual({ ok: ["$b"] });
    expect(await invoke(app, "pinned_events", { roomId: "!photos:x" })).toEqual({ ok: [] });
  });
});
