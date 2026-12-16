// Settings page: desktop pop-ups, the tray, and the account's notification rules.
import { createSignal, Show } from "solid-js";
import { getSettings, updateDesktopSettings, type Settings } from "../lib/api";
import PushSettingsPanel from "../PushSettings";
import { Async, Toggle, useAction } from "../ui";

function Desktop() {
  const [settings, setSettings] = createSignal(getSettings);
  const { error, run } = useAction();

  function change(patch: Partial<Pick<Settings, "notifications" | "close_to_tray">>) {
    const s = { ...settings(), ...patch };
    run(async () =>
      setSettings(
        await updateDesktopSettings({ notifications: s.notifications, closeToTray: s.close_to_tray }),
      ),
    );
  }

  return (
    <Async loading={<p class="muted">Loading…</p>} failed="Could not load the settings">
    <Show when={settings()}>
      {(s) => (
        <>
          <Toggle
            title="Desktop notifications"
            description="A pop-up for new messages and invites, following your account's notification rules (muted rooms stay silent). Nothing shows for the room you are looking at. Message text appears in the pop-up, including from encrypted rooms."
            checked={s().notifications}
            onChange={(v) => change({ notifications: v })}
          />
          <Toggle
            title="Keep running in the system tray when closed"
            description="Closing the window hides Hearth in the tray so notifications keep arriving. Reopen it from the tray icon (its menu has Open Hearth and Quit). Some Linux desktops show no tray icon without an extension, so this is off by default there."
            checked={s().close_to_tray}
            onChange={(v) => change({ close_to_tray: v })}
          />
          <Show when={error()}>
            <p class="error small">{error()}</p>
          </Show>
        </>
      )}
    </Show>
    </Async>
  );
}

export default function NotificationSettings() {
  return (
    <>
      <Desktop />
      <PushSettingsPanel />
    </>
  );
}
