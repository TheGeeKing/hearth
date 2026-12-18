import { flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { backend, deferred } from "../test/backend";

const fresh = async () => {
  vi.resetModules();
  return import("./ownProfile");
};
const answer = (display_name: string, avatar: string | null = null) => ({ user_id: "", display_name, avatar, verified: false });

describe("own profile", () => {
  it("is kept per account", async () => {
    const p = await fresh();
    backend({ get_user_profile: (a: Record<string, unknown>) => answer(a.userId === "@a:x" ? "Ann" : "Bob") });
    await p.loadOwnProfile("@a:x");
    flush();
    expect(p.ownProfile("@a:x")?.name).toBe("Ann");
    expect(p.ownProfile("@b:x")).toBeUndefined();
  });

  it("an answer from before a change does not undo it, nor lose the rest", async () => {
    const p = await fresh();
    const old = deferred<unknown>();
    let asked = 0;
    backend({ get_user_profile: () => (asked++ ? answer("New", "pic") : old.promise) });
    const loading = p.loadOwnProfile("@a:x");
    p.ownProfileChanged("@a:x", { name: "New" });
    old.resolve(answer("Old", "pic"));
    await loading;
    flush();
    expect(p.ownProfile("@a:x")).toEqual({ name: "New", avatar: "pic" });
  });
});
