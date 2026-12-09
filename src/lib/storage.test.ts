// Drafts and prefs: what survives a restart (localStorage), and what a corrupt
// or unavailable storage does.
import { describe, expect, it, vi } from "vitest";
import { loadDraft, saveDraft } from "./drafts";

describe("drafts", () => {
  it("keeps a draft per room and per thread", () => {
    saveDraft("!a:x", null, "room a");
    saveDraft("!a:x", "$t1", "thread 1");
    saveDraft("!b:x", undefined, "room b");
    expect(loadDraft("!a:x")).toBe("room a");
    expect(loadDraft("!a:x", "$t1")).toBe("thread 1");
    expect(loadDraft("!a:x", "$t2")).toBe("");
    expect(loadDraft("!b:x")).toBe("room b");
  });

  it("forgets the draft once it is blank", () => {
    saveDraft("!a:x", null, "hello");
    saveDraft("!a:x", null, "   \n ");
    expect(loadDraft("!a:x")).toBe("");
    expect(localStorage.length).toBe(0);
  });

  it("survives storage that throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(() => saveDraft("!a:x", null, "x")).not.toThrow();
    expect(loadDraft("!a:x")).toBe("");
  });
});

describe("prefs", () => {
  async function fresh() {
    vi.resetModules();
    return import("./prefs");
  }

  it("starts from defaults and persists a change across a reload", async () => {
    let p = await fresh();
    expect(p.prefs().roomSort).toBe("recent");
    p.setPref("roomSort", "az");
    p.setPref("readByAvatarSize", 24);
    expect(p.prefs().roomSort).toBe("az");

    p = await fresh();
    expect(p.prefs().roomSort).toBe("az");
    expect(p.prefs().readByAvatarSize).toBe(24);
  });

  it("fills in settings added after the user's stored ones", async () => {
    localStorage.setItem("prefs", JSON.stringify({ roomSort: "unread" }));
    const p = await fresh();
    expect(p.prefs().roomSort).toBe("unread");
    expect(p.prefs().linkPreviews).toBe(true);
  });

  it("falls back to defaults on corrupt storage", async () => {
    localStorage.setItem("prefs", "{not json");
    const p = await fresh();
    expect(p.prefs().roomSort).toBe("recent");
  });

  it("a change is a new object, so readers update", async () => {
    const p = await fresh();
    const before = p.prefs();
    p.setPref("sendTyping", false);
    expect(p.prefs()).not.toBe(before);
    expect(before.sendTyping).toBe(true);
  });
});
