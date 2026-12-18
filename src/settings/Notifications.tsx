// Settings page: desktop pop-ups, the tray, and the account's notification rules.
import { createSignal, Show } from "solid-js";
import { getSettings, updateDesktopSettings, type NotificationText, type Settings } from "../lib/api";
import { isMobile } from "../lib/platform";
import PushSettingsPanel from "../PushSettings";
import BackgroundDelivery from "./BackgroundDelivery";
import { Async, Toggle, useAction } from "../ui";

function Desktop() {
  const [settings, setSettings] = createSignal(getSettings);
  const { error, run } = useAction();

  function change(patch: Partial<Pick<Settings, "notifications" | "close_to_tray" | "notification_text">>) {
    const s = { ...settings(), ...patch };
    run(async () =>
      setSettings(
        await updateDesktopSettings({
          notifications: s.notifications,
          closeToTray: s.close_to_tray,
          notificationText: s.notification_text,
        }),
      ),
    );
  }

  return (
    <Async loading={<p class="muted">Loading…</p>} failed="Could not load the settings">
    <Show when={settings()}>
      {(s) => (
        <>
          <Toggle
            title={isMobile ? "Notifications" : "Desktop notifications"}
            description="A pop-up for new messages and invites, following your account's notification rules (muted rooms stay silent). Nothing shows for the room you are looking at."
            checked={s().notifications}
            onChange={(v) => change({ notifications: v })}
          />
          <Show when={isMobile}>
            <BackgroundDelivery />
          </Show>
          <label class="settings-field">
            <span>Show message text</span>
            <select
              value={s().notification_text}
              onChange={(e) => {
                // The list shows what is saved: a refused change leaves it where it was.
                const el = e.currentTarget;
                const next = el.value as NotificationText;
                el.value = s().notification_text;
                change({ notification_text: next });
              }}
            >
              <option value="always">Always</option>
              <option value="not_encrypted">Not for encrypted rooms</option>
              <option value="never">Never</option>
            </select>
          </label>
          <p class="muted small">
            When the text is hidden, a pop-up only says who wrote and shows "New message": no poll question, emoji or file name.
          </p>
          <Toggle
            title={isMobile ? "Stay connected in the background" : "Keep running in the system tray when closed"}
            description={
              isMobile
                ? "Another way to get messages while Hearth is closed, for phones without a push app: Hearth stays connected, and Android shows a quiet \"Connected to receive messages\" notification while this is on. It uses more battery."
                : "Closing the window hides Hearth in the tray so notifications keep arriving. Reopen it from the tray icon (its menu has Open Hearth and Quit). Some Linux desktops show no tray icon without an extension, so this is off by default there."
            }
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
