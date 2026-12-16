// Settings page: how rooms and spaces are listed.
import { prefs, setPref, type SpaceSort } from "../lib/prefs";
import { Toggle } from "../ui";

export default function RoomsSettings() {
  return (
    <>
      <label class="settings-field">
        <span>Order of spaces</span>
        <select
          value={prefs().spaceSort}
          onChange={(e) => setPref("spaceSort", e.currentTarget.value as SpaceSort)}
        >
          <option value="manual">My order (drag them on the left)</option>
          <option value="recent">Most recent message first</option>
        </select>
        <span class="muted small">
          With "My order", drag a space icon up or down to move it. New spaces go last.
        </span>
      </label>
      <Toggle
        title="Hide rooms that belong to a space"
        description="The Rooms view (#) then only lists rooms outside your spaces, and its unread badge ignores them. Space rooms stay under their space icon."
        checked={prefs().hideSpaceRooms}
        onChange={(v) => setPref("hideSpaceRooms", v)}
      />
    </>
  );
}
