import { beforeEach, describe, expect, it, vi } from "vitest";
import { backend } from "../test/backend";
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

type Args = { accountId: string; kind: string; value: string };
/** What the Rust side has on disk, by account and kind. */
const files = new Map<string, string>();
const account = (user_id: string) => ({ account_id: `acc-${user_id}`, user_id });
const written = () => new Promise((done) => setTimeout(done, 0));

/** The module as it is after starting the app. */
async function start(userId = ANN) {
  vi.resetModules();
  const m = await import("./favouriteGifs");
  await m.openFavouriteGifs(account(userId));
  m.setFavouriteGifsOwner(userId);
  return m;
}

beforeEach(() => {
  localStorage.clear();
  files.clear();
  backend({
    load_private_data: ({ accountId, kind }: Args) => files.get(`${accountId} ${kind}`) ?? null,
    save_private_data: ({ accountId, kind, value }: Args) => void files.set(`${accountId} ${kind}`, value as string),
  });
});

describe("favourite GIFs", () => {
  it("are kept across restarts, the latest first", async () => {
    let m = await start();
    m.toggleFavouriteGif(link("https://x.org/1.gif"));
    m.toggleFavouriteGif(link("https://x.org/2.gif"));
    await written();
    expect(localStorage.length).toBe(0);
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
    await m.openFavouriteGifs(account(BOB));
    m.setFavouriteGifsOwner(BOB);
    expect(m.favouriteGifs()).toEqual([]);
    m.toggleFavouriteGif(link("https://x.org/bob.gif"));
    m.clearFavouriteGifs(ANN);
    expect(m.favouriteGifs()).toHaveLength(1);
    m.setFavouriteGifsOwner(ANN);
    expect(m.favouriteGifs()).toEqual([]);
  });

  it("start empty when what was saved can't be read", async () => {
    files.set(`acc-${ANN} favourite_gifs`, "{oops");
    expect((await start()).favouriteGifs()).toEqual([]);
  });

  it("saved in the clear by older versions move to the encrypted file", async () => {
    const old = [link("https://x.org/old.gif")];
    localStorage.setItem(`hearth.favourite-gifs.${ANN}`, JSON.stringify(old));
    const m = await start();
    expect(m.favouriteGifs()).toEqual(old);
    expect(JSON.parse(files.get(`acc-${ANN} favourite_gifs`)!)).toEqual(old);
    expect(localStorage.length).toBe(0);
  });

  it("changed while the file could not be read are merged once it can", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const [one, two, three] = [1, 2, 3].map((n) => link(`https://x.org/${n}.gif`));
    const read = ({ accountId, kind }: Args) => files.get(`${accountId} ${kind}`) ?? null;
    files.set(`acc-${ANN} favourite_gifs`, JSON.stringify([one]));
    backend({
      load_private_data: () => {
        throw "keyring locked";
      },
    });
    const m = await start();
    for (const f of [two, three]) m.toggleFavouriteGif(f);
    backend({ load_private_data: read });
    await m.openFavouriteGifs(account(ANN));
    expect(m.favouriteGifs()).toEqual([three, two, one]);
    expect(JSON.parse(files.get(`acc-${ANN} favourite_gifs`)!)).toEqual([three, two, one]);
    warn.mockRestore();
  });

  it("are read even when this webview's storage is not available", async () => {
    const kept = [link("https://x.org/1.gif")];
    files.set(`acc-${ANN} favourite_gifs`, JSON.stringify(kept));
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const m = await start();
    get.mockRestore();
    expect(m.favouriteGifs()).toEqual(kept);
  });

  it("stay where they were when the encrypted file can't be written", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    backend({
      save_private_data: () => {
        throw "disk full";
      },
    });
    localStorage.setItem(`hearth.favourite-gifs.${ANN}`, JSON.stringify([link("https://x.org/old.gif")]));
    expect((await start()).favouriteGifs()).toHaveLength(1);
    expect(localStorage.length).toBe(1);
    warn.mockRestore();
  });
});
