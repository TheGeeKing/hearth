import type { RoomSummary } from "./lib/api";
import type { View } from "./RoomList";

/** What lives in the chat without being part of its layout: windows and shortcuts. Nothing yet. */
export default function ChatExtras(_props: {
  rooms: readonly RoomSummary[];
  /** The open room. */
  selected: string | null;
  view: View;
  /** IDs of the rooms and spaces muted right now. */
  muted: Set<string>;
  /** The rooms of the sidebar as listed, top to bottom. */
  order: () => string[];
}) {
  return null;
}
