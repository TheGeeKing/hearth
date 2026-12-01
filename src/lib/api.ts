// Typed wrappers around the Rust commands in src-tauri/src/auth.rs.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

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

export type Media = {
  /** JSON-encoded MediaSource, passed back as-is to `media://` and saveMedia. */
  src: string;
  thumb: string | null;
  mime: string | null;
  filename: string;
  size: number | null;
  width: number | null;
  height: number | null;
};

export type Reaction = { key: string; count: number; senders: string[]; mine: boolean };

export type ReplyPreview = {
  event_id: string;
  sender: string | null;
  sender_name: string | null;
  body: string | null;
};

export type TimelineItem =
  | {
      type: "event";
      id: string;
      /** What edit/delete/react take: event ID, or transaction ID while sending. */
      item_ref: string | null;
      event_id: string | null;
      sender: string;
      sender_name: string | null;
      is_own: boolean;
      timestamp: number;
      /** For media, `body` is the caption (often empty). */
      content: { kind: ContentKind; body: string; media: Media | null };
      edited: boolean;
      send_state: "sending" | "failed" | "sent" | null;
      reactions: Reaction[];
      in_reply_to: ReplyPreview | null;
      can_edit: boolean;
      can_reply: boolean;
    }
  | { type: "dateDivider"; id: string; timestamp: number }
  | { type: "readMarker"; id: string }
  | { type: "timelineStart"; id: string };

export type EventItem = Extract<TimelineItem, { type: "event" }>;

export const startSync = () => invoke<void>("start_sync");

export const openRoom = (roomId: string) => invoke<void>("open_room", { roomId });

/** Resolves to true once the start of the room has been reached. */
export const paginateBack = (roomId: string) => invoke<boolean>("paginate_back", { roomId });

export const sendMessage = (roomId: string, body: string, replyTo: string | null = null) =>
  invoke<void>("send_message", { roomId, body, replyTo });

export const markRead = (roomId: string) => invoke<void>("mark_read", { roomId });

export const editMessage = (roomId: string, itemRef: string, body: string) =>
  invoke<void>("edit_message", { roomId, itemRef, body });

export const deleteMessage = (roomId: string, itemRef: string) =>
  invoke<void>("delete_message", { roomId, itemRef });

export const toggleReaction = (roomId: string, itemRef: string, key: string) =>
  invoke<void>("toggle_reaction", { roomId, itemRef, key });

// --- Media (src-tauri/src/media.rs) ---

/** URL for <img>/<video>/<audio>; `thumb` asks the server for a smaller image. */
export function mediaUrl(src: string, opts: { thumb?: boolean; mime?: string | null } = {}) {
  const query = new URLSearchParams();
  if (opts.thumb) query.set("thumb", "1");
  if (opts.mime) query.set("mime", opts.mime);
  const qs = query.toString();
  return convertFileSrc(src, "media") + (qs ? `?${qs}` : "");
}

/** Saves into Downloads and reveals the file. Resolves to the saved path. */
export const saveMedia = (src: string, filename: string) =>
  invoke<string>("save_media", { src, filename });

export const sendFiles = (roomId: string, paths: string[], replyTo: string | null = null) =>
  invoke<void>("send_files", { roomId, paths, replyTo });

export const pickAndSendFiles = (roomId: string, replyTo: string | null = null) =>
  invoke<void>("pick_and_send_files", { roomId, replyTo });

/** Send in-memory data (e.g. a pasted image) as a raw IPC body. */
export async function sendFileBytes(roomId: string, file: File, replyTo: string | null = null) {
  const headers: Record<string, string> = {
    "x-room-id": encodeURIComponent(roomId),
    "x-filename": encodeURIComponent(file.name || "pasted-image.png"),
    "x-mime": encodeURIComponent(file.type || "application/octet-stream"),
  };
  if (replyTo) headers["x-reply-to"] = encodeURIComponent(replyTo);
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invoke<void>("send_file_bytes", bytes, { headers });
}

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
