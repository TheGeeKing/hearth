import { describe, expect, it } from "vitest";
import { joinTarget, parseMatrixLink, type RoomLink } from "./matrixLink";

const to = (rest: string) => parseMatrixLink(`https://matrix.to/#/${rest}`);
const room = (target: string, eventId: string | null = null, via: string[] = []) => ({ kind: "room", target, eventId, via });

describe("parseMatrixLink", () => {
  it("reads matrix.to links to people, rooms and messages", () => {
    expect(to("@maya:hs.org")).toEqual({ kind: "user", userId: "@maya:hs.org" });
    expect(to("#garden:hs.org")).toEqual(room("#garden:hs.org"));
    expect(to("!abc:hs.org")).toEqual(room("!abc:hs.org"));
    expect(to("!abc:hs.org/$ev:hs.org")).toEqual(room("!abc:hs.org", "$ev:hs.org"));
    expect(to("#garden:hs.org/$ev")).toEqual(room("#garden:hs.org", "$ev"));
  });

  it("reads encoded links, ports, IPv6 servers and room IDs without a server", () => {
    expect(to("%40maya%3Ahs.org")).toEqual({ kind: "user", userId: "@maya:hs.org" });
    expect(to("%23caf%C3%A9%3Ahs.org%3A8448")).toEqual(room("#café:hs.org:8448"));
    expect(to("#a:[::1]:8448")).toEqual(room("#a:[::1]:8448"));
    expect(to("!n8f893n9nASDLKJasdlk")).toEqual(room("!n8f893n9nASDLKJasdlk"));
    expect(to("!abc:hs.org/$a%2Fb+c")).toEqual(room("!abc:hs.org", "$a/b+c"));
  });

  it("keeps a few valid servers to join through", () => {
    expect(to("!abc?via=a.org&via=b.org:8448&via=a.org&via=ev il&via=x/y&other=1")).toEqual(
      room("!abc", null, ["a.org", "b.org:8448"]),
    );
    const many = Array.from({ length: 20 }, (_, i) => `via=s${i}.org`).join("&");
    expect((to(`!abc?${many}`) as RoomLink).via).toHaveLength(5);
  });

  it("reads matrix: links, whatever action they ask for", () => {
    expect(parseMatrixLink("matrix:u/maya:hs.org?action=chat")).toEqual({ kind: "user", userId: "@maya:hs.org" });
    expect(parseMatrixLink("matrix:r/garden:hs.org?action=join&via=a.org")).toEqual(room("#garden:hs.org", null, ["a.org"]));
    expect(parseMatrixLink("MATRIX:roomid/abc:hs.org/e/ev?via=a.org")).toEqual(room("!abc:hs.org", "$ev", ["a.org"]));
    expect(parseMatrixLink("matrix:room/garden:hs.org/event/ev")).toEqual(room("#garden:hs.org", "$ev"));
  });

  it("leaves everything else alone", () => {
    for (const href of [
      "https://example.org/#/@maya:hs.org",
      "https://matrix.to.evil.org/#/#garden:hs.org",
      "https://evil.org/https://matrix.to/#/#garden:hs.org",
      "http://matrix.to/#/#garden:hs.org",
      "https://user@matrix.to/#/#garden:hs.org",
      "https://matrix.to/",
      "https://matrix.to/#/",
      "https://matrix.to/#/garden:hs.org",
      "https://matrix.to/#/@maya",
      "https://matrix.to/#/@maya:hs.org/$ev",
      "https://matrix.to/#/#garden",
      "https://matrix.to/#/#garden:hs.org/notanevent",
      "https://matrix.to/#/#garden:hs org",
      "https://matrix.to/#/#gar%0Aden:hs.org",
      "https://matrix.to/#/#gar%E2%80%AEden:hs.org",
      "https://matrix.to/#/#gar%2523den:hs.org",
      "https://matrix.to/#/!abc%3Fvia=evil.org",
      "https://matrix.to/#/%E0%A4%A",
      `https://matrix.to/#/#${"a".repeat(300)}:hs.org`,
      "matrix://hs.org/r/garden:hs.org",
      "matrix:constructor/garden:hs.org",
      "matrix:r/garden:hs.org/x/ev",
      "matrix:r/garden:hs.org/e",
      "matrix:r/",
      "javascript:alert(1)",
      "",
    ]) {
      expect(parseMatrixLink(href), href).toBeNull();
    }
  });
});

describe("joinTarget", () => {
  it("names the room and the servers that know it", () => {
    expect(joinTarget(to("!abc?via=a.org&via=b.org") as RoomLink)).toBe("!abc?via=a.org&via=b.org");
    expect(joinTarget(to("#garden:hs.org") as RoomLink)).toBe("#garden:hs.org");
  });
});
