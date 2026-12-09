import { describe, expect, it, vi } from "vitest";
import RoomUpgradeSection, { ReplacedBanner } from "./RoomUpgrade";
import type { RoomUpgradeInfo } from "./lib/api";
import { backend, callsTo, deferred } from "./test/backend";
import { $, $$, byText, click, mount, settle } from "./test/mount";

const info = (over: Partial<RoomUpgradeInfo> = {}): RoomUpgradeInfo => ({
  version: "10",
  default_version: "11",
  available: [
    { version: "10", stable: true },
    { version: "11", stable: true },
    { version: "12", stable: false },
  ],
  can_upgrade: true,
  successor: null,
  predecessor: null,
  ...over,
});

describe("ReplacedBanner", () => {
  it("is absent for a room that was not replaced", async () => {
    backend({ room_upgrade_info: info() });
    const host = mount(() => <ReplacedBanner roomId="!old:hs.org" onOpen={() => {}} />);
    await settle();
    expect(host.textContent).toBe("");
  });

  it("links to the successor", async () => {
    backend({ room_upgrade_info: info({ successor: "!new:hs.org" }) });
    const onOpen = vi.fn();
    const host = mount(() => <ReplacedBanner roomId="!old:hs.org" onOpen={onOpen} />);
    await settle();
    expect(host.textContent).toContain("This room was replaced by a new one.");
    await click(byText(host, "Go to the new room", "button"));
    expect(onOpen).toHaveBeenCalledWith("!new:hs.org");
  });
});

describe("RoomUpgradeSection", () => {
  it("shows Loading, then the version, noting when the server's default is newer", async () => {
    const d = deferred<RoomUpgradeInfo>();
    backend({ room_upgrade_info: () => d.promise });
    const host = mount(() => <RoomUpgradeSection roomId="!r:hs.org" onUpgraded={() => {}} />);
    await settle();
    expect(host.textContent).toContain("Loading…");
    d.resolve(info());
    await settle();
    expect(host.textContent).toContain("10");
    expect(host.textContent).toContain("(your server now uses 11)");
    expect(host.textContent).not.toContain("Loading…");
  });

  it("does not mention a newer default when the room is already on it", async () => {
    backend({ room_upgrade_info: info({ version: "11" }) });
    const host = mount(() => <RoomUpgradeSection roomId="!r:hs.org" onUpgraded={() => {}} />);
    await settle();
    expect(host.textContent).not.toContain("your server now uses");
  });

  it("explains instead of offering the button without permission, or after a replacement", async () => {
    backend({ room_upgrade_info: info({ can_upgrade: false }) });
    const a = mount(() => <RoomUpgradeSection roomId="!a:hs.org" onUpgraded={() => {}} />);
    await settle();
    expect(a.textContent).toContain("You don't have permission to upgrade this room.");
    expect(byText(a, "Upgrade this room…", "button")).toBeUndefined();

    backend({ room_upgrade_info: info({ successor: "!n:hs.org" }) });
    const b = mount(() => <RoomUpgradeSection roomId="!b:hs.org" onUpgraded={() => {}} />);
    await settle();
    expect(b.textContent).toContain("already replaced");
    expect(byText(b, "Upgrade this room…", "button")).toBeUndefined();
  });

  it("asks for confirmation, with the versions and the recommended one pre-selected; Cancel backs out", async () => {
    backend({ room_upgrade_info: info() });
    const host = mount(() => <RoomUpgradeSection roomId="!r:hs.org" onUpgraded={() => {}} />);
    await settle();
    await click(byText(host, "Upgrade this room…", "button"));
    const options = $$<HTMLOptionElement>(host, "option");
    expect(options.map((o) => o.textContent)).toEqual(["10", "11 (recommended)", "12 (unstable)"]);
    expect(options.find((o) => o.selected)!.value).toBe("11");
    await click(byText(host, "Cancel", "button"));
    expect($(host, ".session-confirm")).toBeNull();
    expect(byText(host, "Upgrade this room…", "button")).toBeDefined();
  });

  it("upgrades to the chosen version and reports the new room", async () => {
    backend({ room_upgrade_info: info(), upgrade_room: "!new:hs.org" });
    const onUpgraded = vi.fn();
    const host = mount(() => <RoomUpgradeSection roomId="!r:hs.org" onUpgraded={onUpgraded} />);
    await settle();
    await click(byText(host, "Upgrade this room…", "button"));
    const select = $<HTMLSelectElement>(host, "select")!;
    select.value = "12";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    await click(byText(host, "Upgrade", "button"));
    expect(callsTo("upgrade_room")).toEqual([{ roomId: "!r:hs.org", version: "12" }]);
    expect(onUpgraded).toHaveBeenCalledWith("!new:hs.org");
  });

  it("without touching the selector, the server picks its default (version null)", async () => {
    backend({ room_upgrade_info: info(), upgrade_room: "!new:hs.org" });
    const host = mount(() => <RoomUpgradeSection roomId="!r:hs.org" onUpgraded={() => {}} />);
    await settle();
    await click(byText(host, "Upgrade this room…", "button"));
    await click(byText(host, "Upgrade", "button"));
    expect(callsTo("upgrade_room")).toEqual([{ roomId: "!r:hs.org", version: null }]);
  });

  it("a failed upgrade shows the error and does not report success", async () => {
    backend({
      room_upgrade_info: info(),
      upgrade_room: () => {
        throw "M_FORBIDDEN";
      },
    });
    const onUpgraded = vi.fn();
    const host = mount(() => <RoomUpgradeSection roomId="!r:hs.org" onUpgraded={onUpgraded} />);
    await settle();
    await click(byText(host, "Upgrade this room…", "button"));
    await click(byText(host, "Upgrade", "button"));
    expect($(host, ".error")!.textContent).toContain("M_FORBIDDEN");
    expect(onUpgraded).not.toHaveBeenCalled();
  });
});
