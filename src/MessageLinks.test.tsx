import { describe, expect, it } from "vitest";
import Message, { type MessageActions } from "./Message";
import { eventItem } from "./test/fixtures";
import { $, mount, settle } from "./test/mount";

const actions = {
  roomId: "!r:hs.org",
  permissions: () => ({ can_pin: false, can_redact_others: false, can_send: true, can_react: true, can_invite: false }),
  pinned: () => [],
} as unknown as MessageActions;

describe("links in formatted messages", () => {
  it("show where they really go on hover, whatever their text says", async () => {
    const event = eventItem({ body: "https://bank.example" });
    event.content.html = '<a href="https://elsewhere.example/login">https://bank.example</a>';
    const host = mount(() => (
      <Message event={event} showSender={false} actions={actions} linkPreviews={false} />
    ));
    await settle();
    expect($<HTMLAnchorElement>(host, ".formatted a")?.title).toBe("https://elsewhere.example/login");
  });
});

describe("people and rooms in messages", () => {
  const show = async (body: string, html?: string) => {
    const event = eventItem({ body });
    if (html) event.content.html = html;
    const host = mount(() => (
      <Message event={event} showSender={false} actions={actions} linkPreviews={false} />
    ));
    await settle();
    return host;
  };

  it("names a person whose mention only carries their ID", async () => {
    const host = await show(
      "@maya:hs.org",
      '<a href="https://matrix.to/#/@maya:hs.org">@maya:hs.org</a>',
    );
    expect($(host, ".formatted a")?.textContent).toBe("@maya");
  });

  it("makes a typed room address a link to the room", async () => {
    const host = await show("come to #garden:hs.org");
    expect($(host, "a.mention-pill")?.textContent).toBe("#garden:hs.org");
  });
});
