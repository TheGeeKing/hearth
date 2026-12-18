// Settings page: theme, text size and density, with sample messages that show
// them. They apply as they are chosen.
import { prefs, setPref, type TextSize, type ThemeChoice } from "../lib/prefs";
import { Toggle } from "../ui";
import ChatPreview from "./ChatPreview";

export default function AppearanceSettings() {
  return (
    <>
      <ChatPreview />
      <label class="settings-field">
        <span>Theme</span>
        <select value={prefs().theme} onChange={(e) => setPref("theme", e.currentTarget.value as ThemeChoice)}>
          <option value="system">Same as the system</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </label>
      <label class="settings-field">
        <span>Text size</span>
        <select value={prefs().textSize} onChange={(e) => setPref("textSize", e.currentTarget.value as TextSize)}>
          <option value="small">Small</option>
          <option value="default">Normal</option>
          <option value="large">Large</option>
          <option value="larger">Larger</option>
        </select>
      </label>
      <Toggle
        title="Compact mode"
        description="Less space between messages and between rooms, so more fits on the screen."
        checked={prefs().compact}
        onChange={(v) => setPref("compact", v)}
      />
    </>
  );
}
