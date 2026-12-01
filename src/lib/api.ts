// Typed wrappers around the Rust commands in src-tauri/src/auth.rs.
import { invoke } from "@tauri-apps/api/core";

export type HomeserverInfo = {
  homeserver: string;
  login_flows: string[];
  supports_oauth: boolean;
};

export type UserInfo = {
  user_id: string;
  device_id: string;
  homeserver: string;
};

export const checkHomeserver = (server: string) =>
  invoke<HomeserverInfo>("check_homeserver", { server });

export const loginPassword = (server: string, username: string, password: string) =>
  invoke<UserInfo>("login_password", { server, username, password });

export const loginOAuth = (server: string) => invoke<UserInfo>("login_oauth", { server });

export const restoreSession = () => invoke<UserInfo | null>("restore_session");

export const logout = () => invoke<void>("logout");

// --- Rooms and timelines (src-tauri/src/rooms.rs) ---

export type RoomSummary = {
  room_id: string;
  name: string;
  is_dm: boolean;
  is_invite: boolean;
  unread_messages: number;
  unread_notifications: number;
  unread_mentions: number;
  marked_unread: boolean;
  last_activity: number | null;
};

export type ContentKind =
  | "text"
  | "notice"
  | "emote"
  | "image"
  | "video"
  | "audio"
  | "file"
  | "sticker"
  | "redacted"
  | "utd"
  | "state"
  | "other";

export type TimelineItem =
  | {
      type: "event";
      id: string;
      event_id: string | null;
      sender: string;
      sender_name: string | null;
      is_own: boolean;
      timestamp: number;
      content: { kind: ContentKind; body: string };
      edited: boolean;
      send_state: "sending" | "failed" | "sent" | null;
    }
  | { type: "dateDivider"; id: string; timestamp: number }
  | { type: "readMarker"; id: string }
  | { type: "timelineStart"; id: string };

export type EventItem = Extract<TimelineItem, { type: "event" }>;

export const startSync = () => invoke<void>("start_sync");

export const openRoom = (roomId: string) => invoke<void>("open_room", { roomId });

/** Resolves to true once the start of the room has been reached. */
export const paginateBack = (roomId: string) => invoke<boolean>("paginate_back", { roomId });

export const sendMessage = (roomId: string, body: string) =>
  invoke<void>("send_message", { roomId, body });

export const markRead = (roomId: string) => invoke<void>("mark_read", { roomId });
