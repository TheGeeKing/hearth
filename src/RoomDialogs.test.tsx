import { createStore } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RoomDialogs from "./RoomDialogs";
import type { RoomSummary } from "./lib/api";
import { closeDialog, openDialog } from "./lib/dialogs";
import { backend, callsTo } from "./test/backend";
import { roomSummary } from "./test/fixtures";
import { $, byText, click, mount, settle, type } from "./test/mount";

afterEach(() => closeDialog());

const general = roomSummary({ room_id: "!general:x", name: "general" });
const garden = roomSummary({ room_id: "!garden:x", name: "Garden Club", is_space: true });

function setup() {
  const [rooms, setRooms] = createStore<RoomSummary[]>([general, garden]);
  const onLeft = vi.fn();
  const host = mount(() => (
    <RoomDialogs rooms={rooms} ownUserId="@me:x" onOpenRoom={() => {}} onOpenSpace={() => {}} onLeft={onLeft} />
  ));
  return { host, setRooms, onLeft };
}

beforeEach(() => backend({ known_people: { people: [], ignored: [] }, invite_candidates: [] }));

describe("windows about a room", () => {
  it("invites to the room it was opened for, a space included", async () => {
    backend({ invite_users: [{ user_id: "@amy:x", error: null }] });
    const { host } = setup();
    openDialog({ kind: "invite", roomId: "!garden:x" });
    await settle();
    expect($(host, "h2")!.textContent).toBe("Invite to Garden Club");
    await type($(host, "input"), "@amy:x");
    await click(byText(host, "Invite", "button"));
    expect(callsTo("invite_users")).toEqual([{ roomId: "!garden:x", userIds: ["@amy:x"] }]);
  });

  it("leaves that room, says which one, and closes", async () => {
    backend({ leave_room: undefined });
    const { host, onLeft } = setup();
    openDialog({ kind: "leave", roomId: "!general:x" });
    await settle();
    await click(byText(host, "Leave", "button"));
    expect(callsTo("leave_room")).toEqual([{ roomId: "!general:x" }]);
    expect(onLeft).toHaveBeenCalledWith("!general:x");
    expect($(host, "[role=dialog]")).toBeNull();
  });

  it("opening another replaces the first, with nothing left of what was typed", async () => {
    const { host } = setup();
    openDialog({ kind: "invite", roomId: "!general:x" });
    await settle();
    await type($(host, "input"), "@amy:x");
    openDialog({ kind: "invite", roomId: "!garden:x" });
    await settle();
    expect($(host, "h2")!.textContent).toBe("Invite to Garden Club");
    expect($<HTMLInputElement>(host, "input")!.value).toBe("");
  });

  it("closes when the room goes away, and stays closed when it comes back", async () => {
    const { host, setRooms } = setup();
    openDialog({ kind: "invite", roomId: "!general:x" });
    await settle();
    setRooms((all) => {
      all.splice(0, 1);
    });
    await settle();
    expect($(host, "[role=dialog]")).toBeNull();
    setRooms((all) => {
      all.push(general);
    });
    await settle();
    expect($(host, "[role=dialog]")).toBeNull();
  });
});
