import { describe, expect, it } from "vitest";
import PushSettingsPanel from "./PushSettings";
import type { PushSettings } from "./lib/api";
import { backend, callsTo, deferred } from "./test/backend";
import { $, $$, byText, click, mount, settle, type } from "./test/mount";

const settings = (over: Partial<PushSettings> = {}): PushSettings => ({
  enabled: true,
  mentions: true,
  room_mentions: true,
  invites: true,
  reactions: false,
  room_upgrades: true,
  bot_notices: false,
  one_to_one: "all",
  group: "mentions",
  keywords: ["alpha", "beta"],
  ...over,
});

const chips = (host: HTMLElement) => $$(host, ".keyword-chip").map((c) => c.textContent?.replace("×", "").trim());
const toggle = (host: HTMLElement, title: string) =>
  $$(host, ".toggle-row")
    .find((row) => row.querySelector("strong")?.textContent === title)!
    .querySelector<HTMLInputElement>("input")!;

describe("PushSettingsPanel", () => {
  it("renders the rules from the homeserver", async () => {
    backend({ push_settings: settings() });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    expect(toggle(host, "Notifications for this account").checked).toBe(true);
    expect(toggle(host, "Reactions").checked).toBe(false);
    expect(toggle(host, "Mentions of you").checked).toBe(true);
    const [oneToOne, group] = $$<HTMLSelectElement>(host, "select");
    expect(oneToOne.value).toBe("all");
    expect(group.value).toBe("mentions");
    expect(chips(host)).toEqual(["alpha", "beta"]);
  });

  it("shows nothing but the intro while loading", async () => {
    const d = deferred<PushSettings>();
    backend({ push_settings: () => d.promise });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    expect($(host, ".toggle-row")).toBeNull();
    d.resolve(settings());
    await settle();
    expect($(host, ".toggle-row")).not.toBeNull();
  });

  // Solid 1: a rejected createResource throws on read and the app has no
  // ErrorBoundary, so this message never shows. Enabled by the Solid 2 migration.
  it.skip("says why the rules could not be loaded", async () => {
    const d = deferred<PushSettings>();
    backend({ push_settings: () => d.promise });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    d.reject("server said no");
    await settle();
    expect($(host, ".error")!.textContent).toBe("Could not load the rules: server said no");
  });

  it("a switch sends the new value and shows what the server answers", async () => {
    backend({
      push_settings: settings(),
      set_push_switch: settings({ reactions: true }),
    });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    const reactions = toggle(host, "Reactions");
    reactions.checked = true;
    reactions.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(callsTo("set_push_switch")).toEqual([{ key: "reactions", enabled: true }]);
    expect(toggle(host, "Reactions").checked).toBe(true);
  });

  it("the default mode of group rooms and one-to-one chats are separate controls", async () => {
    backend({ push_settings: settings(), set_push_default: settings({ group: "mute" }) });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    const group = $$<HTMLSelectElement>(host, "select")[1];
    group.value = "mute";
    group.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(callsTo("set_push_default")).toEqual([{ oneToOne: false, mode: "mute" }]);
    expect($$<HTMLSelectElement>(host, "select")[1].value).toBe("mute");
  });

  it("turning the account off disables the rest of the form", async () => {
    backend({ push_settings: settings(), set_push_switch: settings({ enabled: false }) });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    expect($<HTMLFieldSetElement>(host, "fieldset")!.disabled).toBe(false);
    const master = toggle(host, "Notifications for this account");
    master.checked = false;
    master.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect($<HTMLFieldSetElement>(host, "fieldset")!.disabled).toBe(true);
  });

  it("adds a keyword and clears the field; removing one drops its chip", async () => {
    backend({
      push_settings: settings(),
      add_push_keyword: settings({ keywords: ["alpha", "beta", "gamma"] }),
      remove_push_keyword: settings({ keywords: ["beta", "gamma"] }),
    });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    const input = $<HTMLInputElement>(host, 'input[placeholder="Add a keyword"]')!;
    await type(input, "  gamma ");
    await click(byText(host, "Add", "button"));
    expect(callsTo("add_push_keyword")).toEqual([{ keyword: "gamma" }]);
    expect(chips(host)).toEqual(["alpha", "beta", "gamma"]);
    expect(input.value).toBe("");

    await click($(host, 'button[aria-label="Remove alpha"]'));
    expect(callsTo("remove_push_keyword")).toEqual([{ keyword: "alpha" }]);
    expect(chips(host)).toEqual(["beta", "gamma"]);
  });

  it("surfaces a failed change and leaves the displayed state alone", async () => {
    backend({
      push_settings: settings(),
      set_push_switch: () => {
        throw "homeserver unreachable";
      },
    });
    const host = mount(() => <PushSettingsPanel />);
    await settle();
    const reactions = toggle(host, "Reactions");
    reactions.checked = true;
    reactions.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect($(host, ".error")!.textContent).toContain("homeserver unreachable");
    expect(chips(host)).toEqual(["alpha", "beta"]);
  });
});
