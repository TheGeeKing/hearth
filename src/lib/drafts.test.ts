import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend, callsTo, deferred } from "../test/backend";

const ANA = { account_id: "a1", user_id: "@ana:hs.org" };
const BOB = { account_id: "b1", user_id: "@bob:hs.org" };

type Args = { accountId: string; kind: string; value: string };
/** What the Rust side has on disk, by account and kind. */
const files = new Map<string, string>();
const written = () => new Promise((done) => setTimeout(done, 0));

/** The module as it is after starting the app, with an account open. */
async function start(...accounts: (typeof ANA)[]) {
  vi.resetModules();
  const m = await import("./drafts");
  for (const account of accounts) await m.openDrafts(account);
  m.setDraftOwner(accounts[0].user_id);
  return m;
}

beforeEach(() => {
  localStorage.clear();
  files.clear();
  backend({
    load_private_data: ({ accountId, kind }: Args) => files.get(`${accountId} ${kind}`) ?? null,
    save_private_data: ({ accountId, kind, value }: Args) => void files.set(`${accountId} ${kind}`, value as string),
  });
});
afterEach(() => vi.restoreAllMocks());

describe("drafts of several accounts", () => {
  it("come back after a restart, saved by the Rust side only", async () => {
    let m = await start(ANA);
    m.saveDraft("!a:hs.org", null, "room");
    m.saveDraft("!a:hs.org", "$thread", "thread");
    await written();
    expect(localStorage.length).toBe(0);
    m = await start(ANA);
    expect(m.loadDraft("!a:hs.org")).toBe("room");
    expect(m.loadDraft("!a:hs.org", "$thread")).toBe("thread");
  });

  it("are kept apart", async () => {
    const m = await start(ANA, BOB);
    m.saveDraft("!a:hs.org", null, "from ana");
    m.setDraftOwner(BOB.user_id);
    expect(m.loadDraft("!a:hs.org")).toBe("");
  });

  it("are deleted for the account that signs out only", async () => {
    const m = await start(ANA, BOB);
    m.saveDraft("!a:hs.org", null, "room");
    m.setDraftOwner(BOB.user_id);
    m.saveDraft("!a:hs.org", null, "from bob");
    await written();
    m.clearDrafts(ANA.user_id);
    expect(m.loadDraft("!a:hs.org")).toBe("from bob");
    m.setDraftOwner(ANA.user_id);
    expect(m.loadDraft("!a:hs.org")).toBe("");
    // Nothing is written for it any more.
    const before = callsTo("save_private_data").length;
    m.saveDraft("!a:hs.org", null, "too late");
    await written();
    expect(callsTo("save_private_data")).toHaveLength(before);
  });
});

describe("saving drafts", () => {
  it("writes the newest text once when typing is faster than the disk", async () => {
    const m = await start(ANA);
    const slow = deferred<void>();
    backend({ save_private_data: () => slow.promise });
    for (const text of ["h", "he", "hel", "hell", "hello"]) m.saveDraft("!a:hs.org", null, text);
    slow.resolve();
    await written();
    const values = callsTo("save_private_data").map((c) => JSON.parse(c.value as string)["!a:hs.org"]);
    expect(values.length).toBeLessThanOrEqual(2);
    expect(values[values.length - 1]).toBe("hello");
  });

  it("never writes over a file that could not be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    backend({
      load_private_data: () => {
        throw "keyring locked";
      },
    });
    const m = await start(ANA);
    m.saveDraft("!a:hs.org", null, "for this run");
    await written();
    expect(m.loadDraft("!a:hs.org")).toBe("for this run");
    expect(callsTo("save_private_data")).toHaveLength(0);
  });

  it("merges what was written while the file could not be read, once it can", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = ({ accountId, kind }: Args) => files.get(`${accountId} ${kind}`) ?? null;
    files.set("a1 drafts", JSON.stringify({ "!a:hs.org": "older", "!b:hs.org": "untouched", "!c:hs.org": "sent since" }));
    const locked = () => {
      throw "keyring locked";
    };
    backend({ load_private_data: locked });
    const m = await start(ANA);
    m.saveDraft("!a:hs.org", null, "newer");
    m.saveDraft("!c:hs.org", null, "x");
    m.saveDraft("!c:hs.org", null, "");
    // Still locked: nothing is lost.
    await m.openDrafts(ANA);
    expect(m.loadDraft("!a:hs.org")).toBe("newer");

    backend({ load_private_data: read });
    await m.openDrafts(ANA);
    expect(m.loadDraft("!a:hs.org")).toBe("newer");
    expect(m.loadDraft("!b:hs.org")).toBe("untouched");
    expect(m.loadDraft("!c:hs.org")).toBe("");
    expect(JSON.parse(files.get("a1 drafts")!)).toEqual({ "!a:hs.org": "newer", "!b:hs.org": "untouched" });
  });

  it("starts empty when what was saved is corrupt", async () => {
    files.set("a1 drafts", "{oops");
    expect((await start(ANA)).loadDraft("!a:hs.org")).toBe("");
  });
});

describe("plain drafts of older versions", () => {
  const plain = () => {
    localStorage.setItem("hearth.draft.@ana:hs.org/!a:hs.org", "mine");
    localStorage.setItem("hearth.draft.@ana:hs.org/!a:hs.org|$t", "in a thread");
    localStorage.setItem("hearth.draft.!a:hs.org", "of unknown owner");
    localStorage.setItem("hearth.draft.!b:hs.org", "older");
    localStorage.setItem("hearth.draft.@bob:hs.org/!a:hs.org", "bob's");
  };

  it("move to the encrypted file, and leave nothing readable", async () => {
    plain();
    const m = await start(ANA);
    expect(m.loadDraft("!a:hs.org")).toBe("mine");
    expect(m.loadDraft("!a:hs.org", "$t")).toBe("in a thread");
    expect(m.loadDraft("!b:hs.org")).toBe("older");
    expect(JSON.parse(files.get("a1 drafts")!)).toEqual({ "!a:hs.org": "mine", "!a:hs.org|$t": "in a thread", "!b:hs.org": "older" });
    // Bob's wait for his account to open.
    expect(Object.keys(localStorage)).toEqual(["hearth.draft.@bob:hs.org/!a:hs.org"]);
  });

  it("stay until the encrypted file is written", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    plain();
    backend({
      save_private_data: () => {
        throw "disk full";
      },
    });
    const m = await start(ANA);
    expect(m.loadDraft("!a:hs.org")).toBe("mine");
    expect(localStorage.length).toBe(5);
  });

  it("go when their account signs out, and those of unknown owner with them", async () => {
    const m = await start(ANA);
    plain();
    m.clearDrafts(ANA.user_id);
    expect(Object.keys(localStorage)).toEqual(["hearth.draft.@bob:hs.org/!a:hs.org"]);
  });
});
