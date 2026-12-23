import { openUrl } from "@tauri-apps/plugin-opener";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LinkPreviewCard, clearPreviewCache } from "./LinkPreview";
import type { LinkPreview, Media } from "./lib/api";
import { setPref } from "./lib/prefs";
import { backend, callsTo, deferred } from "./test/backend";
import { $, click, mount, settle } from "./test/mount";

const preview = (over: Partial<LinkPreview> = {}): LinkPreview => ({
  title: "A page",
  description: "About a page",
  site: "example.com",
  image: null,
  image_type: null,
  image_width: null,
  image_height: null,
  ...over,
});

let n = 0;
/** Dismissals live in module state for the whole session: every test uses its own message key. */
const key = () => `$ev${n++}`;

beforeEach(() => clearPreviewCache());

describe("LinkPreviewCard", () => {
  it("renders the site, title, description", async () => {
    backend({ link_preview: preview() });
    const host = mount(() => <LinkPreviewCard url="https://example.com/a" eventKey={key()} />);
    await settle();
    expect($(host, ".link-preview-site")!.textContent).toBe("example.com");
    expect($(host, ".link-preview-title")!.textContent).toBe("A page");
    expect($(host, ".link-preview-desc")!.textContent).toBe("About a page");
    expect($(host, ".link-preview-image")).toBeNull();
    expect(callsTo("link_preview")).toEqual([{ url: "https://example.com/a" }]);
  });

  it("leaves out the parts the page does not have, and shows the image through the media proxy", async () => {
    backend({ link_preview: preview({ site: null, description: null, image: '{"url":"mxc://x/y"}' }) });
    const host = mount(() => <LinkPreviewCard url="https://example.com/a" eventKey={key()} />);
    await settle();
    expect($(host, ".link-preview-site")).toBeNull();
    expect($(host, ".link-preview-desc")).toBeNull();
    expect($(host, ".link-preview-image")).not.toBeNull();
  });

  describe("a GIF", () => {
    const direct = { site: null, title: null, description: null, image: '{"url":"mxc://x/y"}' };
    const show = async (url: string, over: Partial<LinkPreview>, onOpenImage?: (m: Media) => void) => {
      backend({ link_preview: preview({ ...direct, ...over }) });
      const host = mount(() => <LinkPreviewCard url={url} eventKey={key()} onOpenImage={onOpenImage} />);
      await settle();
      return host;
    };
    const src = (host: HTMLElement) => $(host, "img")!.getAttribute("src")!;
    afterEach(() => setPref("animatedImages", "hover"));

    it("plays from the original file, not a thumbnail", async () => {
      setPref("animatedImages", "always");
      const host = await show("https://media.example/a/giphy.gif", { image_type: "image/gif" });
      expect(src(host)).toContain("mime=image%2Fgif");
      expect(src(host)).not.toMatch(/thumb=|still=/);
      expect($(host, ".link-preview.bare")).not.toBeNull();
    });

    it("follows the animated images setting: still until played", async () => {
      setPref("animatedImages", "click");
      const host = await show("https://media.example/a.gif", { image_type: "image/gif" });
      expect(src(host)).toContain("still=1");
      click($(host, ".gif-badge")!);
      await settle();
      expect(src(host)).not.toContain("still=1");
    });

    it("is known by its link when the homeserver gives no type, or converted it to WebP", async () => {
      for (const image_type of [null, "image/webp"]) {
        clearPreviewCache();
        const host = await show("https://media.example/a.GIF?cid=1", { image_type });
        expect($(host, ".gif-badge")).not.toBeNull();
      }
    });

    it("keeps the card around a page whose image is a GIF", async () => {
      const host = await show("https://example.com/page", { title: "A page", image_type: "image/gif" });
      expect($(host, ".gif-badge")).not.toBeNull();
      expect($(host, ".link-preview.bare")).toBeNull();
    });

    it("leaves other images as they were", async () => {
      for (const image_type of ["image/webp", "image/png", null]) {
        clearPreviewCache();
        const host = await show("https://example.com/page", { image_type });
        expect($(host, ".link-preview-image")).not.toBeNull();
        expect($(host, ".gif-badge")).toBeNull();
      }
    });

    it("opens in the image viewer", async () => {
      const opened: Media[] = [];
      const host = await show("https://media.example/a/giphy.gif", { image_type: "image/gif" }, (m) => opened.push(m));
      click($(host, ".image-button")!);
      expect(opened).toMatchObject([{ filename: "giphy.gif", mime: "image/gif" }]);
    });
  });

  it("shows no card while loading, and none when the lookup fails", async () => {
    const d = deferred<LinkPreview>();
    backend({ link_preview: () => d.promise });
    const host = mount(() => <LinkPreviewCard url="https://slow.example/" eventKey={key()} />);
    await settle();
    expect($(host, ".link-preview")).toBeNull();
    d.reject("no preview");
    await settle();
    expect($(host, ".link-preview")).toBeNull();
  });

  it("looks a URL up once for the whole session, however many messages show it", async () => {
    backend({ link_preview: preview() });
    const host = mount(() => (
      <>
        <LinkPreviewCard url="https://same.example/" eventKey={key()} />
        <LinkPreviewCard url="https://same.example/" eventKey={key()} />
      </>
    ));
    await settle();
    expect(host.querySelectorAll(".link-preview")).toHaveLength(2);
    expect(callsTo("link_preview")).toHaveLength(1);
  });

  it("remembers a failed lookup as 'no preview' instead of asking again", async () => {
    backend({
      link_preview: () => {
        throw "nope";
      },
    });
    mount(() => <LinkPreviewCard url="https://bad.example/" eventKey={key()} />);
    mount(() => <LinkPreviewCard url="https://bad.example/" eventKey={key()} />);
    await settle();
    expect(callsTo("link_preview")).toHaveLength(1);
  });

  it("the cross hides the card, persists across restarts, and only for that message", async () => {
    backend({ link_preview: preview() });
    const k = key();
    const other = key();
    const host = mount(() => (
      <>
        <div id="one">
          <LinkPreviewCard url="https://example.com/a" eventKey={k} />
        </div>
        <div id="two">
          <LinkPreviewCard url="https://example.com/a" eventKey={other} />
        </div>
      </>
    ));
    await settle();
    await click($(host, "#one .link-preview-close"));
    expect($(host, "#one .link-preview")).toBeNull();
    expect($(host, "#two .link-preview")).not.toBeNull();
    expect(JSON.parse(localStorage.getItem("dismissedLinkPreviews")!)).toEqual([`${k}\nhttps://example.com/a`]);
  });

  it("a dismissed preview is not even looked up", async () => {
    backend({ link_preview: preview() });
    const k = key();
    localStorage.setItem("dismissedLinkPreviews", JSON.stringify([`${k}\nhttps://dismissed.example/`]));
    // Module state read the storage at import time: dismiss through the UI instead.
    const host = mount(() => <LinkPreviewCard url="https://dismissed.example/" eventKey={k} />);
    await settle();
    await click($(host, ".link-preview-close"));
    const before = callsTo("link_preview").length;
    mount(() => <LinkPreviewCard url="https://dismissed.example/" eventKey={k} />);
    await settle();
    expect(callsTo("link_preview").length).toBe(before);
  });

  it("opens the link in the system browser instead of navigating the app", async () => {
    backend({ link_preview: preview() });
    const host = mount(() => <LinkPreviewCard url="https://example.com/open" eventKey={key()} />);
    await settle();
    const a = $<HTMLAnchorElement>(host, ".link-preview-title")!;
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    a.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(openUrl).toHaveBeenCalledWith("https://example.com/open");
  });

  it("follows the url prop", async () => {
    backend({
      link_preview: (a: Record<string, unknown>) => preview({ title: a.url === "https://one.example/" ? "One" : "Two" }),
    });
    const [url, setUrl] = createSignal("https://one.example/");
    const k = key();
    const host = mount(() => <LinkPreviewCard url={url()} eventKey={k} />);
    await settle();
    expect($(host, ".link-preview-title")!.textContent).toBe("One");
    setUrl("https://two.example/");
    await settle();
    expect($(host, ".link-preview-title")!.textContent).toBe("Two");
  });
});
