import { flush } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { roomSummary } from "../test/fixtures";
import { takeJump, resetJump } from "./jump";
import { closeRoomPreview, configureRoomLinks, openRoomLink, previewed } from "./roomLinks";
import type { RoomLink } from "./matrixLink";

const link = (target: string, eventId: string | null = null): RoomLink => ({ kind: "room", target, eventId, via: [] });
const open = vi.fn();

function know(...rooms: Parameters<typeof roomSummary>[0][]) {
  configureRoomLinks({ rooms: () => rooms.map((r) => roomSummary(r)), open });
}

beforeEach(() => {
  open.mockClear();
  resetJump();
  closeRoomPreview();
});

describe("opening a link to a room", () => {
  it("shows a room we are in at once, at the message named", () => {
    know({ room_id: "!a:hs.org", aliases: ["#a:hs.org"] });
    openRoomLink(link("#a:hs.org", "$e"));
    expect(open).toHaveBeenCalledWith("!a:hs.org", false);
    expect(takeJump("!a:hs.org")).toBe("$e");
    expect(previewed()).toBeNull();
  });

  it.each([
    ["an invitation", { is_invite: true }],
    ["a request to join", { is_knocked: true }],
  ])("opens %s without a jump", (_, state) => {
    know({ room_id: "!a:hs.org", ...state });
    openRoomLink(link("!a:hs.org", "$e"));
    expect(open).toHaveBeenCalledWith("!a:hs.org", false);
    expect(takeJump("!a:hs.org")).toBeNull();
  });

  it("only previews a room that is not in the list", () => {
    know({ room_id: "!a:hs.org" });
    openRoomLink(link("!other:hs.org", "$e"));
    expect(open).not.toHaveBeenCalled();
    flush();
    expect(previewed()?.target).toBe("!other:hs.org");
    expect(takeJump("!other:hs.org")).toBeNull();
  });
});
