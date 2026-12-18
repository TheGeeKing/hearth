// Settings page: how messages show who read them (with sample messages that show
// it), and the search index.
import { Show } from "solid-js";
import { startSearchIndex } from "../lib/api";
import { credentialStore } from "../lib/platform";
import { prefs, setPref } from "../lib/prefs";
import { showError } from "../lib/toast";
import { Toggle } from "../ui";
import ChatPreview from "./ChatPreview";

export default function MessagesSettings() {
  return (
    <>
      <ChatPreview />
      <label class="settings-field">
        <span>Seen by</span>
        <select
          value={prefs().readByStyle}
          onChange={(e) => setPref("readByStyle", e.currentTarget.value as "avatars" | "text")}
        >
          <option value="avatars">Profile pictures</option>
          <option value="text">Text</option>
        </select>
        <span class="muted small">
          Who has read a message. Hover or click the pictures to see every name.
        </span>
      </label>
      <Show when={prefs().readByStyle === "avatars"}>
        <label class="settings-field">
          <span>Picture size: {prefs().readByAvatarSize}px</span>
          <input
            type="range"
            min="14"
            max="20"
            step="1"
            value={prefs().readByAvatarSize}
            onInput={(e) => setPref("readByAvatarSize", Number(e.currentTarget.value))}
          />
        </label>
      </Show>
      <Toggle
        title="Search your messages"
        description={`Keeps an index of your messages on this computer so you can search them, typos and all. The index is encrypted on disk, with a key in ${credentialStore()}. While Hearth runs, it is read in memory, including messages from encrypted rooms. Turning this off deletes the index.`}
        checked={prefs().searchIndex}
        onChange={(v) => {
          setPref("searchIndex", v);
          startSearchIndex(v, prefs().searchHistory).catch((e) => void showError("Could not change the message search", e));
        }}
      />
      <Toggle
        title="Index older messages in the background"
        description="Reads the last 3 months of each room, slowly, so older messages can be found too. It uses some network and your homeserver sees the requests."
        checked={prefs().searchHistory}
        onChange={(v) => {
          setPref("searchHistory", v);
          if (v) startSearchIndex(prefs().searchIndex, true).catch((e) => void showError("Could not index older messages", e));
        }}
      />
    </>
  );
}
