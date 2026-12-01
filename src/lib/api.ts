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

// --- Encryption (src-tauri/src/crypto.rs) ---

export type EncryptionStatus = {
  /** null while still unknown */
  verified: boolean | null;
  recovery: "unknown" | "enabled" | "disabled" | "incomplete";
};

export type Verification = {
  flow_id: string;
  other_user: string;
  other_device: string | null;
  we_started: boolean;
  stage: "requested" | "ready" | "starting" | "emojis" | "confirmed" | "done" | "cancelled";
  emojis: { symbol: string; description: string }[];
  decimals: [number, number, number] | null;
  reason: string | null;
};

export const startEncryption = () => invoke<EncryptionStatus>("start_encryption");
export const verifyThisDevice = () => invoke<void>("verify_this_device");
export const acceptVerification = () => invoke<void>("accept_verification");
export const startEmojiVerification = () => invoke<void>("start_emoji_verification");
export const confirmVerification = () => invoke<void>("confirm_verification");
export const rejectVerification = () => invoke<void>("reject_verification");
export const cancelVerification = () => invoke<void>("cancel_verification");
export const recoverWithKey = (key: string) => invoke<EncryptionStatus>("recover_with_key", { key });
/** Resolves to the new recovery key. */
export const setupRecovery = () => invoke<string>("setup_recovery");

// --- Membership (src-tauri/src/membership.rs) ---

export type InviteInfo = {
  inviter_id: string | null;
  inviter_name: string | null;
  is_dm: boolean;
};

export type PublicRoom = {
  room_id: string;
  alias: string | null;
  name: string | null;
  topic: string | null;
  members: number;
  joined: boolean;
};

export type DirectoryPage = { rooms: PublicRoom[]; next_batch: string | null };

export const inviteDetails = (roomId: string) => invoke<InviteInfo>("invite_details", { roomId });
export const acceptInvite = (roomId: string) => invoke<void>("accept_invite", { roomId });
export const declineInvite = (roomId: string) => invoke<void>("decline_invite", { roomId });
export const inviteUser = (roomId: string, userId: string) =>
  invoke<void>("invite_user", { roomId, userId });
export const leaveRoom = (roomId: string) => invoke<void>("leave_room", { roomId });
/** Accepts #alias:server, !id:server or a matrix.to link. Resolves to the room ID. */
export const joinRoom = (target: string) => invoke<string>("join_room", { target });
export const searchPublicRooms = (query: string, server: string | null, since: string | null) =>
  invoke<DirectoryPage>("search_public_rooms", { query, server, since });
/** Resolves to the room ID of the (new or existing) DM. */
export const startDm = (userId: string) => invoke<string>("start_dm", { userId });
export const createRoom = (opts: {
  name: string;
  topic: string | null;
  public: boolean;
  encrypted: boolean;
}) => invoke<string>("create_room", opts);
