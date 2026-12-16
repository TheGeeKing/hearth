import { afterEach, describe, expect, it, vi } from "vitest";
import ContextMenu from "./ContextMenu";
import Message, { type MessageActions } from "./Message";
import { eventItem } from "./test/fixtures";
import { $, $$, byText, click, mount, settle } from "./test/mount";

const actions = {
  roomId: "!r:hs.org",
  permissions: () => ({ can_pin: false, can_redact_others: false, can_send: true, can_react: true, can_invite: false }),
  pinned: () => [],
} as unknown as MessageActions;

const writeText = vi.fn(() => Promise.resolve());
Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

afterEach(async () => {
  // The menu is shared by the whole app: close it before the next test.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  writeText.mockClear();
});

async function rightClick(event: ReturnType<typeof eventItem>, selector: string) {
  const host = mount(() => (
    <>
      <ContextMenu />
      <Message event={event} showSender={false} actions={actions} linkPreviews={false} />
    </>
  ));
  await settle();
  $(host, selector)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await settle();
}

const labels = () => $$(document.body, ".context-menu-label").map((el) => el.textContent);
const item = (label: string) => byText(document.body, label, ".context-menu-label")?.closest("button");

describe("right-clicking a message", () => {
  it("copies its text", async () => {
    await rightClick(eventItem({ body: "see https://example.org/a now" }), ".message-body");
    expect(labels()).not.toContain("Copy link");
    await click(item("Copy message"));
    expect(writeText).toHaveBeenCalledWith("see https://example.org/a now");
  });

  it("copies the link under the pointer", async () => {
    await rightClick(eventItem({ body: "see https://example.org/a now" }), ".message-body a");
    expect(labels()).toContain("Copy message");
    await click(item("Copy link"));
    expect(writeText).toHaveBeenCalledWith("https://example.org/a");
  });

  it("offers no text to copy when there is none", async () => {
    const event = eventItem({ body: "Message deleted" });
    event.content.kind = "redacted";
    await rightClick(event, ".message-body");
    expect(labels()).not.toContain("Copy message");
  });
});
