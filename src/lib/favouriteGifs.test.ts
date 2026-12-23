import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FavouriteGif } from "./favouriteGifs";

const ANN = "@ann:hs.org";
const BOB = "@bob:hs.org";
const link = (url: string): FavouriteGif => ({ kind: "link", url });
const file = (src: object): FavouriteGif => ({
  kind: "media",
  media: { src: JSON.stringify(src), thumb: null, mime: "image/gif", filename: "a.gif", size: 1, width: 1, height: 1 },
});
const picked = (url: string): FavouriteGif => {
  const r = { url, width: 1, height: 1, size: 1 };
  return { kind: "provider", provider: "giphy", gif: { id: "1", title: "Wave", preview: { ...r, url: `${url}?small` }, full: r } };
};

/** The module as it is after starting the app. */
async function start(userId = ANN) {
  vi.resetModules();
  const m = await import("./favouriteGifs");
  m.setFavouriteGifsOwner(userId);
  return m;
}

beforeEach(() => localStorage.clear());

describe("favourite GIFs", () => {
  it("are kept across restarts, the latest first", async () => {
    let m = await start();
    m.toggleFavouriteGif(link("https://x.org/1.gif"));
    m.toggleFavouriteGif(link("https://x.org/2.gif"));
    m = await start();
    expect(m.favouriteGifs().map(m.favouriteId)).toEqual(["https://x.org/2.gif", "https://x.org/1.gif"]);
  });

  it("are taken out by a second click, also when found another way", async () => {
    const m = await start();
    m.toggleFavouriteGif(picked("https://x.org/1.gif"));
    expect(m.isFavouriteGif(link("https://x.org/1.gif"))).toBe(true);
    m.toggleFavouriteGif(link("https://x.org/1.gif"));
    expect(m.favouriteGifs()).toEqual([]);
  });

  it("know a file by its address, encrypted or not", async () => {
    const m = await start();
    expect(m.favouriteId(file({ url: "mxc://x/plain" }))).toBe("mxc://x/plain");
    expect(m.favouriteId(file({ file: { url: "mxc://x/secret" } }))).toBe("mxc://x/secret");
  });

  it("belong to one account, and signing it out deletes only its own", async () => {
    const m = await start();
    m.toggleFavouriteGif(link("https://x.org/ann.gif"));
    m.setFavouriteGifsOwner(BOB);
    expect(m.favouriteGifs()).toEqual([]);
    m.toggleFavouriteGif(link("https://x.org/bob.gif"));
    m.clearFavouriteGifs(ANN);
    expect(m.favouriteGifs()).toHaveLength(1);
    m.setFavouriteGifsOwner(ANN);
    expect(m.favouriteGifs()).toEqual([]);
    expect(Object.values({ ...localStorage }).join()).not.toContain("ann.gif");
  });

  it("start empty when what was saved can't be read", async () => {
    localStorage.setItem(`hearth.favourite-gifs.${ANN}`, "{oops");
    expect((await start()).favouriteGifs()).toEqual([]);
  });
});
