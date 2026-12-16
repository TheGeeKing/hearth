import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RoomAvatar, UserAvatar } from "./Avatar";
import { InviteUserDialog } from "./rooms/InvitePeople";
import { LeaveRoomDialog } from "./rooms/Leave";
import MembersPanel from "./MembersPanel";
import Message, { type MessageActions } from "./Message";
import ProfileCard from "./ProfileCard";
import RoomList from "./RoomList";
import SearchPanel from "./SearchPanel";
import { resetPeople, saveUserNote } from "./lib/people";
import { resetPresence } from "./lib/presence";
import { backend } from "./test/backend";
import { eventItem, member, roomSummary } from "./test/fixtures";
import { $, $$, mount, settle, type } from "./test/mount";

const MAYA = "@maya:hs.org";
const dm = roomSummary({ room_id: "!dm:hs.org", name: "Maya Lopez", is_dm: true, dm_user: MAYA });
const anchor = { left: 0, right: 0, top: 0, bottom: 0 } as DOMRect;
const actions = {
  roomId: "!r:hs.org",
  permissions: () => ({ can_pin: false, can_redact_others: false }),
  pinned: () => [],
} as unknown as MessageActions;

beforeEach(() => {
  backend({
    user_presence: {},
    list_room_members: { members: [member(MAYA, "Maya Lopez")], can_mention_room: false },
    list_room_people: [member(MAYA, "Maya Lopez")],
    get_user_profile: { user_id: MAYA, display_name: "Maya Lopez", avatar: null },
    set_user_note: ({ alias }: Record<string, unknown>) => ({ [MAYA]: { alias } }),
  });
});
afterEach(() => {
  resetPeople();
  resetPresence();
});

/** What an avatar shows: its letters and its colour. */
const look = (el: HTMLElement) => `${el.textContent} ${el.style.background}`;

/** Everywhere the same person shows, side by side. */
async function everywhere() {
  const host = mount(() => (
    <>
      <RoomList rooms={[dm]} muted={new Set()} view="home" selected={null} onSelect={() => {}} />
      <Message
        event={eventItem({ sender: MAYA, sender_name: "Maya Lopez", is_own: false, read_by: [MAYA] })}
        showSender
        actions={actions}
        linkPreviews={false}
      />
      <MembersPanel roomId="!r:hs.org" onOpenProfile={() => {}} onClose={() => {}} />
      <ProfileCard target={{ userId: MAYA, roomId: null, anchor }} ownUserId="@me:hs.org" onOpenRoom={() => {}} />
    </>
  ));
  await settle();
  return () => {
    const avatars = $$(host, ".avatar");
    return { count: avatars.length, looks: [...new Set(avatars.map(look))] };
  };
}

describe("one identity per person", () => {
  it("has the same letters and colour in the list, messages, members and profile", async () => {
    const seen = await everywhere();
    // The list, the sender, "seen by", the member and the card.
    expect(seen().count).toBe(5);
    expect(seen().looks).toHaveLength(1);
    expect(seen().looks[0]).toMatch(/^ML /);
  });

  it("follows a new alias everywhere, without a reload", async () => {
    const seen = await everywhere();
    const [before] = seen().looks;
    await saveUserNote(MAYA, "Big Sister", "");
    await settle();
    expect(seen().count).toBe(5);
    expect(seen().looks).toEqual([before.replace("ML", "BS")]);
  });

  it("shows the picture when there is one", () => {
    const host = mount(() => (
      <>
        <UserAvatar userId={MAYA} src="mxc://hs.org/maya" size={32} />
        <RoomAvatar room={{ ...dm, avatar: "mxc://hs.org/maya" }} size={32} />
        <RoomAvatar room={{ ...dm, avatar: "mxc://hs.org/maya" }} src={null} size={32} />
      </>
    ));
    expect($$(host, ".avatar").map((a) => !!$(a, "img"))).toEqual([true, true, false]);
  });
});

describe("a conversation nobody else is in", () => {
  const list = (room: Parameters<typeof roomSummary>[0]) =>
    mount(() => (
      <RoomList rooms={[roomSummary(room)]} muted={new Set()} view="home" selected={null} onSelect={() => {}} />
    ));

  it("keeps the letters and colour of who was there, dimmed, with a hint", () => {
    const host = list({ ...dm, is_empty: true });
    const before = mount(() => <UserAvatar userId={MAYA} name="Maya Lopez" size={32} />);
    expect(look($(host, ".avatar")!)).toBe(look($(before, ".avatar")!));
    expect($(host, ".avatar")!.className).toContain("avatar-empty");
    expect($(host, ".room-name")!.textContent).toBe("Maya Lopez");
    // Not "left": that may not be why it is empty.
    expect($(host, ".room-empty")!.textContent!.trim()).toBe("empty");
  });

  it("uses the former member of a room that isn't marked as a DM", async () => {
    await saveUserNote(MAYA, "Big Sister", "");
    const room = roomSummary({ name: "Maya Lopez", is_empty: true, former_user: MAYA });
    const host = mount(() => (
      <>
        <RoomAvatar room={room} size={32} />
        <UserAvatar userId={MAYA} size={32} />
      </>
    ));
    const [a, b] = $$(host, ".avatar").map(look);
    expect(a).toBe(b);
    expect(a).toMatch(/^BS /);
  });

  it("never takes letters from a name that only says it has none", () => {
    const host = list({ name: "Empty room", is_dm: true, is_empty: true });
    expect($(host, ".avatar")!.textContent).toBe("?");
    expect($(host, ".room-empty")).toBeNull();
  });
});

describe("names follow the alias", () => {
  it("in the titles of the invite and leave windows", async () => {
    await saveUserNote(MAYA, "Sis", "");
    const host = mount(() => (
      <>
        <InviteUserDialog room={dm} rooms={[]} ownUserId="@me:hs.org" onClose={() => {}} />
        <LeaveRoomDialog room={dm} onClose={() => {}} onLeft={() => {}} />
      </>
    ));
    expect($$(host, "h2").map((h) => h.textContent)).toEqual(["Invite to Sis", "Leave Sis?"]);
  });

  it("in the room of a search result", async () => {
    const hit = { event_id: "$1", room_id: "!dm:hs.org", room_name: "Maya Lopez", dm_user: MAYA, sender: MAYA };
    backend({
      search_status: { enabled: true, indexed: 1 },
      search_messages: [{ ...hit, sender_name: "Maya Lopez", timestamp: 0, body: "tea", highlights: [] }],
    });
    await saveUserNote(MAYA, "Sis", "");
    const host = mount(() => <SearchPanel roomId="!r:hs.org" roomName="Room" onOpen={() => {}} onClose={() => {}} />);
    await settle();
    $<HTMLInputElement>(host, 'input[type="checkbox"]')!.click();
    await type($(host, 'input[type="search"]'), "tea");
    await new Promise((r) => setTimeout(r, 200));
    await settle();
    expect($(host, ".pinned-meta .muted")!.textContent).toBe("in Sis");
  });
});
