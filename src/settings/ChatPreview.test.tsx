import { afterEach, describe, expect, it } from "vitest";
import { resetPeople } from "../lib/people";
import { setPref } from "../lib/prefs";
import { callsTo } from "../test/backend";
import { $, $$, mount, settle } from "../test/mount";
import ChatPreview from "./ChatPreview";

afterEach(() => {
  localStorage.clear();
  setPref("readByStyle", "avatars");
  setPref("readByAvatarSize", 16);
  resetPeople();
});

describe("the chat preview", () => {
  it("shows sample messages with the real message component, and asks the backend nothing", async () => {
    const host = mount(() => <ChatPreview />);
    await settle();
    expect($$(host, ".message").length).toBe(4);
    expect($$(host, ".date-divider").length).toBe(1);
    expect($$(host, ".message.mentions-me").length).toBe(1);
    expect($(host, ".chat-preview-messages")!.hasAttribute("inert")).toBe(true);
    expect(callsTo("list_room_members")).toEqual([]);
  });

  it("follows the 'seen by' settings", async () => {
    const host = mount(() => <ChatPreview />);
    setPref("readByStyle", "text");
    await settle();
    expect($(host, ".read-by")!.textContent).toContain("Seen by Sam and Maya");
    setPref("readByStyle", "avatars");
    setPref("readByAvatarSize", 20);
    await settle();
    expect($(host, ".read-by-avatar")!.getAttribute("style")).toContain("--avatar-size: 20px");
  });
});
