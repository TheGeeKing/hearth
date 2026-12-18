import { createSignal, Show } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import JoinRequests from "./JoinRequests";
import type { KnockList } from "./lib/api";
import { loadUserNotes, resetPeople } from "./lib/people";
import { backend, callsTo, fire, listenerCount } from "./test/backend";
import { listenKnocks } from "./lib/knocks";
import { $, $$, byText, click, mount, settle } from "./test/mount";

const list = (names: string[], can_answer = true): KnockList => ({
  can_answer,
  requests: names.map((n) => ({ user_id: `@${n}:hs.org`, display_name: n === "nameless" ? null : n.toUpperCase(), reason: null })),
});

afterEach(() => {
  vi.useRealTimers();
  resetPeople();
});

describe("JoinRequests", () => {
  it("shows nothing when nobody is asking", async () => {
    backend({ knock_requests: list([]) });
    const host = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    expect(host.textContent).toBe("");
  });

  it("names people by the private alias", async () => {
    backend({ knock_requests: list(["amy"]), get_user_notes: { "@amy:hs.org": { alias: "Sis" } } });
    await loadUserNotes();
    const host = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    await click(byText(host, "Review", "button"));
    expect($(host, ".join-request-who strong")!.textContent).toBe("Sis");
  });

  it("shows nothing to someone who may not answer", async () => {
    backend({ knock_requests: list(["amy"], false) });
    const host = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    expect(host.textContent).toBe("");
  });

  it("shows nothing when the lookup fails (not an error banner)", async () => {
    backend({
      knock_requests: () => {
        throw "nope";
      },
    });
    const host = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    expect(host.textContent).toBe("");
  });

  it("counts the requests, with singular and plural wording", async () => {
    backend({ knock_requests: list(["amy"]) });
    const one = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    expect(one.textContent).toContain("1 person asks to join this room.");

    backend({ knock_requests: list(["amy", "bob"]) });
    const two = mount(() => <JoinRequests roomId="!r2:hs.org" />);
    await settle();
    expect(two.textContent).toContain("2 people ask to join this room.");
  });

  it("Review reveals the people; a person without a display name shows their localpart", async () => {
    backend({ knock_requests: list(["amy", "nameless"]) });
    const host = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    expect($(host, ".join-request-list")).toBeNull();
    await click(byText(host, "Review", "button"));
    expect($$(host, ".join-request-who strong").map((s) => s.textContent)).toEqual(["AMY", "nameless"]);
    await click(byText(host, "Hide", "button"));
    expect($(host, ".join-request-list")).toBeNull();
  });

  it("Let in, Decline and Ban send the right answer, then the list is reloaded", async () => {
    let remaining = ["amy", "bob", "cy"];
    backend({
      knock_requests: () => list(remaining),
      answer_knock: (a: Record<string, unknown>) => {
        remaining = remaining.filter((n) => `@${n}:hs.org` !== a.userId);
      },
    });
    const host = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    await click(byText(host, "Review", "button"));

    const row = (n: number) => $$(host, ".join-request-list li")[n];
    await click(byText(row(0), "Let in", "button"));
    await click(byText(row(0), "Decline", "button"));
    await click(byText(row(0), "Ban", "button"));

    expect(callsTo("answer_knock")).toEqual([
      { roomId: "!r:hs.org", userId: "@amy:hs.org", accept: true, ban: false },
      { roomId: "!r:hs.org", userId: "@bob:hs.org", accept: false, ban: false },
      { roomId: "!r:hs.org", userId: "@cy:hs.org", accept: false, ban: true },
    ]);
    // Everyone answered: the banner is gone.
    expect(host.textContent).toBe("");
  });

  it("an answer that fails shows its error and keeps the request", async () => {
    backend({
      knock_requests: list(["amy"]),
      answer_knock: () => {
        throw "not allowed";
      },
    });
    const host = mount(() => <JoinRequests roomId="!r:hs.org" />);
    await settle();
    await click(byText(host, "Review", "button"));
    await click(byText(host, "Let in", "button"));
    expect($(host, ".error")!.textContent).toContain("not allowed");
    expect($$(host, ".join-request-list li")).toHaveLength(1);
  });

  it("reloads when the backend says its room changed, not on a timer, and stops once the room view is gone", async () => {
    vi.useFakeTimers();
    backend({ knock_requests: list([]) });
    const unlisten = await listenKnocks();
    const [show, setShow] = createSignal(true);
    mount(() => (
      <Show when={show()}>
        <JoinRequests roomId="!r:hs.org" />
      </Show>
    ));
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo("knock_requests")).toHaveLength(1);
    // No timer any more.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(callsTo("knock_requests")).toHaveLength(1);

    // Another room is not ours.
    fire("knocks-changed", "!other:hs.org");
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo("knock_requests")).toHaveLength(1);
    fire("knocks-changed", "!r:hs.org");
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo("knock_requests")).toHaveLength(2);

    setShow(false);
    await vi.advanceTimersByTimeAsync(0);
    fire("knocks-changed", "!r:hs.org");
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo("knock_requests")).toHaveLength(2);
    unlisten();
    expect(listenerCount("knocks-changed")).toBe(0);
  });

  it("looks once when the window becomes visible again, not while it is hidden", async () => {
    vi.useFakeTimers();
    backend({ knock_requests: list([]) });
    mount(() => <JoinRequests roomId="!r:hs.org" />);
    await vi.advanceTimersByTimeAsync(0);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo("knock_requests")).toHaveLength(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo("knock_requests")).toHaveLength(2);
  });

  it("loads the new room's requests when the room changes", async () => {
    backend({
      knock_requests: (a: Record<string, unknown>) => (a.roomId === "!a:hs.org" ? list(["amy"]) : list(["bob", "cy"])),
    });
    const [id, setId] = createSignal("!a:hs.org");
    const host = mount(() => <JoinRequests roomId={id()} />);
    await settle();
    expect(host.textContent).toContain("1 person asks");
    setId("!b:hs.org");
    await settle();
    expect(host.textContent).toContain("2 people ask");
  });
});
