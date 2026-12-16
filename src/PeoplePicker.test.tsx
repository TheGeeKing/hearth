import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomSummary } from "./lib/api";
import { completeUserId, parseUserId, splitUserIds } from "./lib/findPeople";
import { resetPeople, saveUserNote } from "./lib/people";
import { resetToasts, toasts } from "./lib/toast";
import { InviteUserDialog } from "./rooms/InvitePeople";
import { StartChatDialog } from "./rooms/StartChat";
import { backend, callsTo, deferred } from "./test/backend";
import { roomSummary } from "./test/fixtures";
import { $, $$, byText, click, mount, settle, type } from "./test/mount";

const ME = "@me:hs.org";
const MAYA = "@maya:hs.org";
const SAM = "@sam:hs.org";
const person = (user_id: string, display_name: string | null = null) => ({ user_id, display_name, avatar: null });
const dm = (dm_user: string, name: string, last_activity: number) =>
  roomSummary({ room_id: `!dm-${name}:hs.org`, name, is_dm: true, dm_user, last_activity });

const ROOMS = [
  roomSummary({ room_id: "!club:hs.org", name: "Club" }),
  dm(SAM, "Sam", 100),
  dm(MAYA, "Maya Lopez", 200),
];

beforeEach(() => {
  backend({
    known_people: { people: [person(MAYA, "Maya Lopez"), person("@jules:hs.org", "Jules")], ignored: [] },
    search_people: { people: [], limited: false },
    invite_candidates: [],
    set_user_note: ({ userId, alias, note }: Record<string, unknown>) => ({ [userId as string]: { alias, note } }),
  });
});
afterEach(() => {
  resetPeople();
  resetToasts();
});

const names = (host: ParentNode) => $$(host, "[role=option] strong").map((n) => n.textContent);
const chips = (host: ParentNode) => $$(host, ".person-chip-name").map((n) => n.textContent);
const box = (host: ParentNode) => $<HTMLInputElement>(host, "[role=combobox]")!;
const option = (host: ParentNode, name: string) =>
  $$(host, "[role=option]").find((o) => $(o, "strong")!.textContent === name)!;
const active = (host: ParentNode) => {
  const id = box(host).getAttribute("aria-activedescendant");
  return id ? $(document.getElementById(id)!, "strong")!.textContent : null;
};
/** Long enough for the directory to be asked. */
const pause = async () => {
  await new Promise((r) => setTimeout(r, 330));
  await settle();
};
async function press(host: ParentNode, key: string, init: KeyboardEventInit = {}) {
  box(host).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  await settle();
}
async function paste(host: ParentNode, text: string) {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.assign(e, { clipboardData: { getData: () => text } });
  box(host).dispatchEvent(e);
  await settle();
  return e.defaultPrevented;
}

async function invite(room: Partial<RoomSummary> = {}, rooms = ROOMS) {
  const onClose = vi.fn();
  const target = roomSummary({ room_id: "!club:hs.org", name: "Club", ...room });
  const host = mount(() => <InviteUserDialog room={target} rooms={rooms} ownUserId={ME} onClose={onClose} />);
  await settle();
  return { host, onClose };
}

async function startChat() {
  const onOpened = vi.fn();
  const host = mount(() => (
    <StartChatDialog rooms={ROOMS} ownUserId={ME} onClose={() => {}} onOpened={onOpened} />
  ));
  await settle();
  return { host, onOpened };
}

describe("reading Matrix IDs", () => {
  it("knows an ID and the links to a person, and nothing half typed", () => {
    for (const text of [
      MAYA,
      ` ${MAYA} `,
      `https://matrix.to/#/${MAYA}`,
      "https://matrix.to/#/%40maya%3Ahs.org?via=hs.org",
      "matrix.to/#/@maya:hs.org",
      "matrix:u/maya:hs.org?action=chat",
    ]) {
      expect(parseUserId(text), text).toBe(MAYA);
    }
    expect(parseUserId("@a:localhost:8448")).toBe("@a:localhost:8448");
    for (const text of ["maya", "@maya", "@maya:", "maya:hs.org", "#club:hs.org", "https://matrix.to/#/%", "@a:b c"]) {
      expect(parseUserId(text), text).toBeNull();
    }
    expect(completeUserId("@maya", ME)).toBe(MAYA);
    expect(completeUserId("maya", ME)).toBeNull();
  });

  it("takes the IDs out of a list, whatever is around them", () => {
    expect(splitUserIds(`Maya <${MAYA}>, Sam <${SAM}>; ${MAYA}\n@oops`)).toEqual({ ids: [MAYA, SAM], rest: "@oops" });
  });
});

describe("the people picker", () => {
  it("opens on the box, with the latest conversations first and without us or the ignored", async () => {
    backend({ known_people: { people: [person("@jules:hs.org", "Jules")], ignored: ["@troll:hs.org"] } });
    const { host } = await invite({}, [...ROOMS, dm("@troll:hs.org", "Troll", 300), dm(ME, "Notes", 400)]);
    expect(document.activeElement).toBe(box(host));
    expect($$(host, ".people-section").map((s) => s.textContent)).toEqual(["Recent", "People you share rooms with"]);
    expect(names(host)).toEqual(["Maya Lopez", "Sam", "Jules"]);
    expect(callsTo("search_people")).toEqual([]);
  });

  it("finds someone by alias, which never leaves in a request", async () => {
    await saveUserNote(MAYA, "Sister Ann", "");
    const { host } = await invite();
    await type(box(host), "sist");
    expect(names(host)).toEqual(["Sister Ann"]);
    expect(option(host, "Sister Ann").textContent).toContain("Maya Lopez · @maya:hs.org");
    await pause();
    // Only what was typed, not what it matched.
    expect(callsTo("search_people")).toEqual([{ query: "sist" }]);
    backend({ invite_users: [{ user_id: MAYA, error: null }] });
    await press(host, "Enter");
    await press(host, "Enter", { ctrlKey: true });
    expect(JSON.stringify(callsTo("invite_users"))).not.toContain("Ann");
  });

  it("finds by name without accents, and by ID", async () => {
    const { host } = await invite({}, [dm("@z1:hs.org", "Zoë", 1)]);
    await type(box(host), "zoe");
    expect(names(host)).toEqual(["Zoë"]);
    await type(box(host), "z1");
    expect(names(host)).toEqual(["Zoë"]);
    // The server they are all on isn't a name.
    await type(box(host), "hs.org");
    expect(names(host)).toEqual([]);
  });

  it("asks the directory once typing stops, and leaves out who is shown already", async () => {
    backend({ search_people: { people: [person(MAYA, "Maya Lopez"), person("@may:x.org", "May")], limited: true } });
    const { host } = await invite();
    await type(box(host), "m");
    await pause();
    expect(callsTo("search_people")).toEqual([]);
    await type(box(host), "ma");
    await type(box(host), "may");
    await pause();
    expect(callsTo("search_people")).toEqual([{ query: "may" }]);
    expect(names(host)).toEqual(["Maya Lopez", "May"]);
    expect(host.textContent).toContain("There are more people.");
  });

  it("a slow old answer doesn't replace a newer one", async () => {
    const slow = deferred<unknown>();
    backend({
      search_people: ({ query }: Record<string, unknown>) =>
        query === "old" ? slow.promise : { people: [person("@new:x.org", "New")], limited: false },
    });
    const { host } = await invite();
    await type(box(host), "old");
    await pause();
    await type(box(host), "new");
    await pause();
    slow.resolve({ people: [person("@old:x.org", "Old")], limited: false });
    await settle();
    expect(names(host)).toEqual(["New"]);
  });

  it("says when the directory can't be searched, and still finds who we know", async () => {
    backend({
      search_people: () => {
        throw "it is turned off";
      },
    });
    const { host } = await invite();
    await type(box(host), "maya");
    await pause();
    expect(names(host)).toEqual(["Maya Lopez"]);
    expect(host.textContent).toContain("Couldn't search your server's directory");
    expect(host.textContent).toContain("it is turned off");
  });

  it("takes a full ID or a link, even of someone nobody knows", async () => {
    const { host } = await invite();
    await type(box(host), "https://matrix.to/#/@far:away.org");
    expect($(host, "[role=option]")!.textContent).toContain("@far:away.org");
    await pause();
    expect(callsTo("search_people")).toEqual([{ query: "@far:away.org" }]);
    await press(host, "Enter");
    expect(chips(host)).toEqual(["far"]);
    expect(box(host).value).toBe("");
  });

  it("works with the keyboard alone", async () => {
    const { host } = await invite();
    expect(active(host)).toBeNull();
    await press(host, "ArrowDown");
    await press(host, "ArrowDown");
    expect(active(host)).toBe("Sam");
    await press(host, "Enter");
    expect(chips(host)).toEqual(["Sam"]);
    expect(option(host, "Sam").getAttribute("aria-selected")).toBe("true");
    await press(host, "ArrowUp");
    await press(host, "Enter");
    expect(chips(host)).toEqual(["Sam", "Maya Lopez"]);
    await press(host, "Backspace");
    expect(chips(host)).toEqual(["Sam"]);
    // What is typed has its best match ready for Enter.
    await type(box(host), "jul");
    expect(active(host)).toBe("Jules");
    await press(host, "Enter");
    // Typed again, they stay.
    await type(box(host), "jul");
    await press(host, "Enter");
    expect(chips(host)).toEqual(["Sam", "Jules"]);
  });

  it("removes someone with their button, and gives the keyboard back to the box", async () => {
    const { host } = await invite();
    await click(option(host, "Sam"));
    await click($(host, "[aria-label='Remove Sam']"));
    expect(chips(host)).toEqual([]);
    expect(document.activeElement).toBe(box(host));
  });

  it("makes several people of a pasted list, and says who was left out", async () => {
    backend({ invite_candidates: [{ user_id: SAM, membership: "joined" }] });
    const { host } = await invite();
    expect(await paste(host, MAYA)).toBe(false);
    expect(await paste(host, `${MAYA}, ${SAM}\n@far:away.org`)).toBe(true);
    expect(chips(host)).toEqual(["Maya Lopez", "far"]);
    expect(host.textContent).toContain("Not added. Sam: Already in this room");
  });
});

describe("inviting", () => {
  it("doesn't offer who is there, invited or banned, and says why", async () => {
    backend({
      invite_candidates: [
        { user_id: MAYA, membership: "joined" },
        { user_id: SAM, membership: "invited" },
        { user_id: "@jules:hs.org", membership: "banned" },
      ],
    });
    const { host } = await invite({ is_space: true });
    expect(option(host, "Maya Lopez").textContent).toContain("Already in this space");
    expect(option(host, "Sam").textContent).toContain("Already invited");
    await click(option(host, "Maya Lopez"));
    expect(chips(host)).toEqual([]);
    await type(box(host), "jules");
    expect(option(host, "Jules").textContent).toContain("Banned from this space");
    await press(host, "Enter");
    expect(chips(host)).toEqual([]);
    await type(box(host), ME);
    expect($(host, "[role=option]")!.textContent).toContain("That's you");
    expect(byText(host, "Invite", "button").hasAttribute("disabled")).toBe(true);
  });

  it("keeps those who could not be invited, with the reason, to try again", async () => {
    backend({
      invite_users: [
        { user_id: MAYA, error: null },
        { user_id: SAM, error: "They left the server" },
      ],
    });
    const { host, onClose } = await invite();
    await click(option(host, "Maya Lopez"));
    await click(option(host, "Sam"));
    await click(byText(host, "Invite 2 people", "button"));
    expect(callsTo("invite_users")).toEqual([{ roomId: "!club:hs.org", userIds: [MAYA, SAM] }]);
    expect($(host, ".invite-problems")!.textContent).toContain("Sam: They left the server");
    expect(chips(host)).toEqual(["Sam"]);
    expect(option(host, "Maya Lopez").textContent).toContain("Already invited");
    expect(toasts().map((t) => t.text)).toEqual(["Invited Maya Lopez"]);
    expect(onClose).not.toHaveBeenCalled();

    backend({ invite_users: [{ user_id: SAM, error: null }] });
    await click(byText(host, "Try again", "button"));
    expect(callsTo("invite_users")[1]).toEqual({ roomId: "!club:hs.org", userIds: [SAM] });
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps everybody when nothing could be sent", async () => {
    backend({
      invite_users: () => {
        throw "Not signed in";
      },
    });
    const { host } = await invite();
    await click(option(host, "Sam"));
    await click(byText(host, "Invite", "button"));
    expect(host.textContent).toContain("Not signed in");
    expect(chips(host)).toEqual(["Sam"]);
  });

  it("closed while sending, it says what failed and closes nothing else", async () => {
    const answer = deferred<unknown>();
    backend({ invite_users: () => answer.promise });
    const onClose = vi.fn();
    const { createSignal, Show } = await import("solid-js");
    const [open, setOpen] = createSignal(true);
    const host = mount(() => (
      <Show when={open()}>
        <InviteUserDialog room={ROOMS[0]} rooms={ROOMS} ownUserId={ME} onClose={onClose} />
      </Show>
    ));
    await settle();
    await click(option(host, "Sam"));
    await click(byText(host, "Invite", "button"));
    setOpen(false);
    await settle();
    answer.resolve([{ user_id: SAM, error: "No" }]);
    await settle();
    expect(toasts().map((t) => t.text)).toEqual(["Could not invite Sam: No"]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("copies a link to the room", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    backend({ room_link: "https://matrix.to/#/!club:hs.org?via=hs.org" });
    const { host } = await invite();
    await click(byText(host, "Copy invite link", "button"));
    expect(writeText).toHaveBeenCalledWith("https://matrix.to/#/!club:hs.org?via=hs.org");
    expect(toasts().map((t) => t.text)).toEqual(["Link copied"]);
    vi.unstubAllGlobals();
  });
});

describe("starting a chat", () => {
  it("with one person opens the conversation with them", async () => {
    backend({ start_dm: "!dm-Sam:hs.org" });
    const { host, onOpened } = await startChat();
    await click(option(host, "Sam"));
    await press(host, "Enter", { ctrlKey: true });
    expect(callsTo("start_dm")).toEqual([{ userId: SAM }]);
    expect(callsTo("create_room")).toEqual([]);
    expect(onOpened).toHaveBeenCalledWith("!dm-Sam:hs.org");
  });

  it("with several makes one private encrypted group, however often inviting fails", async () => {
    backend({
      create_room: { room_id: "!new:hs.org", warning: null },
      invite_users: () => {
        throw "offline";
      },
    });
    const { host, onOpened } = await startChat();
    await click(option(host, "Maya Lopez"));
    expect($(host, "[aria-label='Group name (optional)']")).toBeNull();
    await click(option(host, "Sam"));
    await type($(host, "[aria-label='Group name (optional)']"), " Trip ");
    await click(byText(host, "Create group", "button"));
    expect(callsTo("create_room")).toEqual([{ name: "Trip", topic: null, public: false, encrypted: true }]);
    expect(host.textContent).toContain("offline");

    backend({
      invite_users: ({ userIds }: Record<string, unknown>) =>
        (userIds as string[]).map((id) => ({ user_id: id, error: id === SAM ? "No" : null })),
    });
    await click(byText(host, "Invite", "button"));
    expect($(host, ".invite-problems")!.textContent).toContain("Sam: No");
    // One person left to invite is still the group, not a chat with them.
    await click(byText(host, "Try again", "button"));
    expect(callsTo("create_room")).toHaveLength(1);
    expect(callsTo("start_dm")).toEqual([]);
    expect(onOpened).not.toHaveBeenCalled();
    await click(byText(host, "Open the group", "button"));
    expect(onOpened).toHaveBeenCalledWith("!new:hs.org");
  });
});
