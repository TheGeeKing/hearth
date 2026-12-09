import { describe, expect, it } from "vitest";
import EncryptionSettings from "./EncryptionSettings";
import type { KeyBackupStatus } from "./lib/api";
import { backend, callsTo, deferred } from "./test/backend";
import { $, $$, byText, click, mount, settle } from "./test/mount";

const status = (over: Partial<KeyBackupStatus> = {}): KeyBackupStatus => ({
  recovery: "enabled",
  backup_active: true,
  backup_on_server: true,
  busy: false,
  ...over,
});

const buttons = (host: HTMLElement) => $$(host, ".row button").map((b) => b.textContent);
const details = (host: HTMLElement) => $$(host, "dd").map((d) => d.textContent);

describe("EncryptionSettings", () => {
  it("describes the state and offers only what applies to it", async () => {
    backend({ key_backup_status: status() });
    const on = mount(() => <EncryptionSettings />);
    await settle();
    expect(details(on)).toEqual(["On", "Active: this session backs up its keys"]);
    expect(buttons(on)).toEqual(["Change recovery key", "Turn off recovery"]);

    backend({ key_backup_status: status({ recovery: "disabled", backup_active: false, backup_on_server: false }) });
    const off = mount(() => <EncryptionSettings />);
    await settle();
    expect(details(off)).toEqual(["Off", "None"]);
    expect(buttons(off)).toEqual(["Set up recovery"]);

    backend({ key_backup_status: status({ recovery: "incomplete", backup_active: false }) });
    const inc = mount(() => <EncryptionSettings />);
    await settle();
    expect(details(inc)).toEqual(["On, but not unlocked on this session", "Exists on the server, not active on this session"]);
    expect(buttons(inc)).toEqual(["Enter recovery key"]);
  });

  it("shows nothing about the account until the state is known", async () => {
    const d = deferred<KeyBackupStatus>();
    backend({ key_backup_status: () => d.promise });
    const host = mount(() => <EncryptionSettings />);
    await settle();
    expect($(host, "dl")).toBeNull();
    d.resolve(status());
    await settle();
    expect($(host, "dl")).not.toBeNull();
  });

  it("starts the key backup and then re-reads the state", async () => {
    let active = false;
    backend({
      key_backup_status: () => status({ backup_active: active }),
      enable_key_backup: () => {
        active = true;
        return status();
      },
    });
    const host = mount(() => <EncryptionSettings />);
    await settle();
    expect(details(host)[1]).toBe("Exists on the server, not active on this session");
    await click(byText(host, "Start backing up keys", "button"));
    expect(callsTo("enable_key_backup")).toHaveLength(1);
    expect(callsTo("key_backup_status")).toHaveLength(2);
    expect(details(host)[1]).toBe("Active: this session backs up its keys");
    expect(byText(host, "Start backing up keys", "button")).toBeUndefined();
  });

  it("Change recovery key: confirms, shows the new key once, and closing re-reads the state", async () => {
    backend({ key_backup_status: status(), reset_recovery_key: "EsTx NEW1 KEY2" });
    const host = mount(() => <EncryptionSettings />);
    await settle();
    await click(byText(host, "Change recovery key", "button"));
    expect($(document.body, '[aria-label="Change recovery key"]')).not.toBeNull();
    await click(byText(document.body, "Make a new key", "button"));
    expect($(document.body, ".recovery-key")!.textContent).toBe("EsTx NEW1 KEY2");
    await click(byText(document.body, "I saved it", "button"));
    expect($(document.body, '[aria-label="Change recovery key"]')).toBeNull();
    expect(callsTo("key_backup_status")).toHaveLength(2);
  });

  it("Cancel in the change dialog does not touch the key", async () => {
    backend({ key_backup_status: status(), reset_recovery_key: "KEY" });
    const host = mount(() => <EncryptionSettings />);
    await settle();
    await click(byText(host, "Change recovery key", "button"));
    await click(byText(document.body, "Cancel", "button"));
    expect(callsTo("reset_recovery_key")).toEqual([]);
  });

  it("Turn off recovery: needs the confirmation, then closes and refreshes", async () => {
    let state = status();
    backend({
      key_backup_status: () => state,
      turn_off_recovery: () => {
        state = status({ recovery: "disabled", backup_active: false, backup_on_server: false });
        return state;
      },
    });
    const host = mount(() => <EncryptionSettings />);
    await settle();
    await click(byText(host, "Turn off recovery", "button"));
    expect(callsTo("turn_off_recovery")).toEqual([]);
    await click(byText(document.body, "Turn off", "button"));
    expect(callsTo("turn_off_recovery")).toHaveLength(1);
    expect($(document.body, '[aria-label="Turn off recovery"]')).toBeNull();
    expect(buttons(host)).toEqual(["Set up recovery"]);
  });

  it("a failure inside the dialog is shown there", async () => {
    backend({
      key_backup_status: status(),
      turn_off_recovery: () => {
        throw "server refused";
      },
    });
    const host = mount(() => <EncryptionSettings />);
    await settle();
    await click(byText(host, "Turn off recovery", "button"));
    await click(byText(document.body, "Turn off", "button"));
    expect($(document.body, '[aria-label="Turn off recovery"] .error')!.textContent).toContain("server refused");
  });
});
