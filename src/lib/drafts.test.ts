import { afterEach, describe, expect, it } from "vitest";
import { clearDrafts, loadDraft, saveDraft, setDraftOwner } from "./drafts";

afterEach(() => setDraftOwner(""));

describe("drafts of several accounts", () => {
  it("keeps each account's draft of a room apart", () => {
    setDraftOwner("@ana:hs.org");
    saveDraft("!a:hs.org", null, "from ana");
    setDraftOwner("@bob:hs.org");
    expect(loadDraft("!a:hs.org")).toBe("");
  });

  it("signing out deletes that account's drafts only", () => {
    setDraftOwner("@ana:hs.org");
    saveDraft("!a:hs.org", null, "room");
    saveDraft("!a:hs.org", "$thread", "thread");
    setDraftOwner("@bob:hs.org");
    saveDraft("!a:hs.org", null, "from bob");

    clearDrafts("@ana:hs.org");

    expect(loadDraft("!a:hs.org")).toBe("from bob");
    setDraftOwner("@ana:hs.org");
    expect(loadDraft("!a:hs.org")).toBe("");
    expect(loadDraft("!a:hs.org", "$thread")).toBe("");
  });

  it("takes over a draft saved by an older version", () => {
    localStorage.setItem("hearth.draft.!a:hs.org", "old");
    setDraftOwner("@ana:hs.org");
    expect(loadDraft("!a:hs.org")).toBe("old");
    expect(localStorage.getItem("hearth.draft.!a:hs.org")).toBeNull();
    expect(loadDraft("!a:hs.org")).toBe("old");
  });

  it("signing out deletes old drafts whose account is unknown", () => {
    localStorage.setItem("hearth.draft.!a:hs.org", "old");
    clearDrafts("@ana:hs.org");
    expect(localStorage.getItem("hearth.draft.!a:hs.org")).toBeNull();
  });
});
