import { describe, expect, it } from "vitest";
import { hrefOf, splitLinks } from "./links";

const urls = (text: string) => splitLinks(text).flatMap((p) => (typeof p === "string" ? [] : [p.url]));

describe("splitLinks", () => {
  it("returns plain text untouched", () => {
    expect(splitLinks("hello there")).toEqual(["hello there"]);
  });

  it("finds scheme, www and bare-domain links and keeps the text around them", () => {
    expect(splitLinks("see https://a.example/x and www.b.example or c.example.org/p ok")).toEqual([
      "see ",
      { url: "https://a.example/x" },
      " and ",
      { url: "www.b.example" },
      " or ",
      { url: "c.example.org/p" },
      " ok",
    ]);
  });

  it("leaves sentence punctuation out of the link", () => {
    expect(urls("Go to https://example.com/page.")).toEqual(["https://example.com/page"]);
    expect(urls("(see https://example.com/page), then")).toEqual(["https://example.com/page"]);
    expect(urls("really? https://example.com!")).toEqual(["https://example.com"]);
  });

  it("keeps a closing bracket that belongs to the link", () => {
    expect(urls("https://en.wikipedia.org/wiki/Foo_(bar)")).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
  });

  it("does not link file names that look like domains", () => {
    expect(urls("edit main.py and README.md, build.sh, lib.rs")).toEqual([]);
  });

  it("still links an excluded TLD when it has a scheme or www", () => {
    expect(urls("https://example.md and www.example.sh")).toEqual(["https://example.md", "www.example.sh"]);
  });

  it("does not link an unknown TLD or an email address", () => {
    expect(urls("something.notatld and bob@example.com")).toEqual([]);
  });

  it("does not link the server of a Matrix ID", () => {
    expect(urls("@user:matrix.org and (@a.b:www.example.org)")).toEqual([]);
    expect(urls("see:example.com")).toEqual(["example.com"]);
  });

  it("links a room address to the room", () => {
    expect(urls("go to #room:chat.example.org, (#été:hs.org).")).toEqual(["#room:chat.example.org", "#été:hs.org"]);
    expect(hrefOf("#room:hs.org")).toBe("https://matrix.to/#/#room:hs.org");
    expect(urls("issue #12: done, a#b:hs.org and #1:30")).toEqual([]);
  });

  it("finds matrix: links, not the word", () => {
    expect(urls("join matrix:r/garden:hs.org?via=hs.org.")).toEqual(["matrix:r/garden:hs.org?via=hs.org"]);
    expect(hrefOf("matrix:r/garden:hs.org")).toBe("matrix:r/garden:hs.org");
    expect(urls("the matrix: a film, matrix:foo/bar")).toEqual([]);
  });

  it("ignores a bare scheme", () => {
    expect(urls("https://")).toEqual([]);
  });
});

describe("hrefOf", () => {
  it("adds https only when there is no scheme", () => {
    expect(hrefOf("www.example.com")).toBe("https://www.example.com");
    expect(hrefOf("http://example.com")).toBe("http://example.com");
    expect(hrefOf("HTTPS://EXAMPLE.COM")).toBe("HTTPS://EXAMPLE.COM");
  });
});
