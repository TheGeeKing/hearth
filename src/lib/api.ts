// Typed wrappers around the Rust commands in src-tauri/src/auth.rs.
import { convertFileSrc, invoke as call } from "@tauri-apps/api/core";
import { isAndroid } from "./platform";

export const SESSION_ENDED = "Your session has ended. Please sign in again.";

/** Whether a command failed because the server no longer accepts this sign-in. */
const sessionEnded = (error: string) =>
  error.includes("M_UNKNOWN_TOKEN") ||
  (error.includes("failed to refresh token") && error.includes("invalid_grant"));

/** Calls a command. An ended session is reported in plain words, whatever the command. */
async function invoke<T>(...args: Parameters<typeof call>): Promise<T> {
  try {
    return await call<T>(...args);
  } catch (e) {
    throw sessionEnded(String(e)) ? SESSION_ENDED : e;
  }
}

/**
 * A file as the body of a command (src-tauri/src/raw_body.rs). Android's webview
 * can't pass raw bytes: Tauri would turn them into a JSON array of numbers, many
 * times the size of the file, so they go as base64 there.
 */
async function fileBody(file: File): Promise<Uint8Array | { base64: string }> {
  if (!isAndroid) return new Uint8Array(await file.arrayBuffer());
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  // Past the longest string it can make, Chromium gives "" and no error. An empty
  // file still has the "data:...;base64," part.
  const comma = url.indexOf(",");
  if (comma < 0) throw "This file is too large to send from this device";
  return { base64: url.slice(comma + 1) };
}

export type HomeserverInfo = {
  homeserver: string;
  login_flows: string[];
  supports_oauth: boolean;
};

export type UserInfo = {
  /** Local ID of the account (not the Matrix user ID). */
  account_id: string;
  user_id: string;
  device_id: string;
  homeserver: string;
  /** The server is known to have ended its session. */
  session_ended: boolean;
};

export const checkHomeserver = (server: string) =>
  invoke<HomeserverInfo>("check_homeserver", { server });

export const loginPassword = (server: string, username: string, password: string) =>
  invoke<UserInfo>("login_password", { server, username, password });

export const loginOAuth = (server: string) => invoke<UserInfo>("login_oauth", { server });

/**
 * Signs an account in again, the one on screen, after its session ended, keeping its data.
 * Null when another account is on screen by then.
 */
export const signInAgainPassword = (accountId: string, password: string) =>
  invoke<UserInfo | null>("sign_in_again_password", { accountId, password });

/** The same, in the browser. */
export const signInAgainOAuth = (accountId: string) =>
  invoke<UserInfo | null>("sign_in_again_oauth", { accountId });

export const restoreSession = () => invoke<UserInfo | null>("restore_session");

/** What the Rust side keeps encrypted for the window, per account (private_data.rs). */
export type PrivateKind = "drafts" | "favourite_gifs";
export const loadPrivateData = (accountId: string, kind: PrivateKind) =>
  invoke<string | null>("load_private_data", { accountId, kind });
export const savePrivateData = (accountId: string, kind: PrivateKind, value: string) =>
  invoke<void>("save_private_data", { accountId, kind, value });

export const logout = () => invoke<void>("logout");

export type AccountInfo = {
  account_id: string;
  user_id: string;
  active: boolean;
};

export const listAccounts = () => invoke<AccountInfo[]>("list_accounts");

/** Makes another signed-in account the active one (stops the current one). */
export const switchAccount = (accountId: string) =>
  invoke<UserInfo>("switch_account", { accountId });

// --- Clicks on desktop notifications (src-tauri/src/notifications.rs) ---

/** Where a click on a pop-up wants to go. `event_id` is null for an invitation. */
export type OpenRequest = { account_id: string; room_id: string; event_id: string | null };
/** The click on a pop-up that nobody took yet (once), or null. */
export const takeOpenRequest = () => invoke<OpenRequest | null>("take_open_request");
/** Is this room in the active account's list (joined, invited or knocked on)? */
export const roomReachable = (roomId: string) => invoke<boolean>("room_reachable", { roomId });
// --- End of clicks on desktop notifications ---

// --- Rooms and timelines (src-tauri/src/rooms.rs) ---

export type RoomSummary = {
  room_id: string;
  /** For a room whose last other member left, the name it had with them. */
  name: string;
  /** Nobody else is in the room, joined or invited. Says nothing about why. */
  is_empty: boolean;
  is_dm: boolean;
  /** For a DM with a single other person: their user ID, also once they left. */
  dm_user: string | null;
  /** For an empty room that isn't marked as a DM: the one person it was with. */
  former_user: string | null;
  is_invite: boolean;
  /** We asked to join and nobody has answered yet. */
  is_knocked: boolean;
  is_space: boolean;
  /** A video room (Element Call): its call is always open. */
  is_video_room: boolean;
  /** End-to-end encrypted (or not known yet: treated as encrypted). */
  encrypted: boolean;
  /** `encrypted` is certain. A lock may only show when both are true. */
  encryption_known: boolean;
  /** The room topic, null when there is none. */
  topic: string | null;
  /** People in the room (joined only). */
  member_count: number;
  unread_messages: number;
  unread_notifications: number;
  unread_mentions: number;
  marked_unread: boolean;
  /** Tagged favourite or low priority (never both). */
  favourite: boolean;
  low_priority: boolean;
  last_activity: number | null;
  /** JSON-encoded MediaSource of the room avatar (see `mediaUrl`). */
  avatar: string | null;
  /** For spaces: IDs of the child rooms (`m.space.child`). */
  children: string[];
  /** The addresses the room goes by (`#name:server`), the main one first. */
  aliases: string[];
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
  | "poll"
  | "location"
  | "live_location"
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
  /** The replied-to event could not be loaded (deleted, or unreachable). */
  unavailable: boolean;
};

/** The thread a message starts. */
export type ThreadSummary = {
  reply_count: number;
  latest_sender: string | null;
  latest_sender_name: string | null;
  latest_body: string | null;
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
      /** JSON-encoded MediaSource of the sender's avatar (see `mediaUrl`). */
      sender_avatar: string | null;
      is_own: boolean;
      timestamp: number;
      /** For media, `body` is the caption (often empty). */
      content: {
        kind: ContentKind;
        body: string;
        media: Media | null;
        /** State events: the phrase of `body` that links to a message. */
        link: { text: string; event_id: string } | null;
        /** State events: the user named at the start of `body`. */
        subject: { text: string; user_id: string } | null;
        /** Sanitized HTML of the sender's formatted body, when it has one. */
        html: string | null;
        /** Set for polls (`body` is the question). */
        poll: Poll | null;
        /** Set for locations (`body` describes the place). */
        location: GeoPoint | null;
        /** For live locations: `location` is the latest position. */
        live: { live: boolean; ends_at: number; updated_at: number | null } | null;
      };
      edited: boolean;
      send_state: "sending" | "failed" | "sent" | null;
      /** Why it could not be sent, when `send_state` is "failed". */
      send_error: string | null;
      reactions: Reaction[];
      in_reply_to: ReplyPreview | null;
      /** Set when this message is the root of a thread. */
      thread: ThreadSummary | null;
      can_edit: boolean;
      can_reply: boolean;
      /** User links of the formatted body: `text` is what the link says. */
      mentions: { user_id: string; text: string }[];
      /** Pings us, by user ID or `@room`. */
      mentions_me: boolean;
      /** Other people whose latest read message is this one. */
      read_by: string[];
      /** Set when the sender's authenticity is in doubt. */
      shield: { level: "warning" | "unverified"; text: string } | null;
    }
  | { type: "dateDivider"; id: string; timestamp: number }
  | { type: "readMarker"; id: string }
  | { type: "timelineStart"; id: string };

export type EventItem = Extract<TimelineItem, { type: "event" }>;

export const startSync = () => invoke<void>("start_sync");

export const openRoom = (roomId: string) => invoke<void>("open_room", { roomId });

/** Resolves to true once the start of the room has been reached. */
export const paginateBack = (roomId: string) => invoke<boolean>("paginate_back", { roomId });

/** A tagged person: `text` ("@Name") appears in `body` and becomes a matrix.to link. */
export type MentionInput = { user_id: string; text: string };

export const sendMessage = (
  roomId: string,
  body: string,
  replyTo: string | null = null,
  mentions: MentionInput[] = [],
  roomMention = false,
  threadId: string | null = null,
) => invoke<void>("send_message", { roomId, body, replyTo, mentions, roomMention, threadId });

/** Same, but resolves once the server has the message: what is sent next comes after it. */
export const sendMessageNow = (
  roomId: string,
  body: string,
  replyTo: string | null,
  mentions: MentionInput[],
  roomMention: boolean,
  threadId: string | null,
) => invoke<void>("send_message", { roomId, body, replyTo, mentions, roomMention, threadId, now: true });

/** Show a thread (a message with no replies yet starts one) as `thread-timeline` events. */
export const openThread = (roomId: string, threadId: string) =>
  invoke<void>("open_thread", { roomId, threadId });

export const closeThread = () => invoke<void>("close_thread");

// --- Old messages, over the live ones (src-tauri/src/focused.rs) ---

/**
 * Show a message with what surrounds it, as `focused-timeline` events marked
 * with `view`, a number of the caller's. Its messages are read-only.
 */
export const openFocused = (roomId: string, eventId: string, view: number) =>
  invoke<void>("open_focused", { roomId, eventId, view });
/** Load more of them. Resolves to true at the end. */
export const paginateFocused = (view: number, forwards: boolean) =>
  invoke<boolean>("paginate_focused", { view, forwards });
export const closeFocused = (view: number) => invoke<void>("close_focused", { view });

// --- Message search (src-tauri/src/search_index.rs) ---

export type SearchHit = {
  event_id: string;
  room_id: string;
  room_name: string;
  /** Who the conversation is with, when it is with one person. */
  dm_user: string | null;
  sender: string;
  sender_name: string | null;
  timestamp: number;
  body: string;
  /** `[start, end)` ranges of `body` (UTF-16, as JS counts) that matched. */
  highlights: [number, number][];
};

/** Turn the search index on (or off, deleting it); optionally read recent history. */
export const startSearchIndex = (enabled: boolean, history: boolean) =>
  invoke<void>("start_search_index", { enabled, history });

export const searchMessages = (query: string, roomId: string | null) =>
  invoke<SearchHit[]>("search_messages", { query, roomId });

export const searchStatus = () => invoke<{ enabled: boolean; indexed: number }>("search_status");

/** Progress of the background pass over room history (the "search-index" event). */
export type SearchIndexProgress = {
  indexed: number;
  running: boolean;
  rooms_done: number;
  rooms_total: number;
};

// --- Locations (src-tauri/src/locations.rs) ---

export type GeoPoint = { lat: number; lon: number; accuracy: number | null };

/** The point in typed or pasted coordinates, a geo: URI or a map link; null if there is none. */
export const readCoordinates = (text: string) => invoke<GeoPoint | null>("read_coordinates", { text });

export const sendLocation = (
  roomId: string,
  point: GeoPoint,
  label: string | null = null,
  threadId: string | null = null,
) =>
  invoke<void>("send_location", {
    roomId,
    lat: point.lat,
    lon: point.lon,
    accuracy: point.accuracy,
    label,
    threadId,
  });

// --- Polls (src-tauri/src/polls.rs) ---

export type Poll = {
  question: string;
  /** Results can be seen before the poll ends. */
  disclosed: boolean;
  /** Results are hidden until the poll ends: counts read 0. */
  hidden: boolean;
  max_selections: number;
  ended: boolean;
  answers: { id: string; text: string; votes: number; mine: boolean }[];
  voters: number;
};

export const createPoll = (
  roomId: string,
  question: string,
  answers: string[],
  maxSelections: number,
  disclosed: boolean,
  threadId: string | null = null,
) => invoke<void>("create_poll", { roomId, question, answers, maxSelections, disclosed, threadId });

/** Choose these answers (ids), replacing our earlier choice; none takes the vote back. */
export const votePoll = (
  roomId: string,
  pollEventId: string,
  answers: string[],
  threadId: string | null = null,
) => invoke<void>("vote_poll", { roomId, pollEventId, answers, threadId });

export const endPoll = (roomId: string, pollEventId: string, threadId: string | null = null) =>
  invoke<void>("end_poll", { roomId, pollEventId, threadId });

/** Tell the room whether we are typing. Cheap to call on every keystroke. */
export const typingNotice = (roomId: string, typing: boolean) =>
  invoke<void>("typing_notice", { roomId, typing });

/** Who is typing in a room (the "typing" event). */
export type TypingUpdate = {
  room_id: string;
  users: { user_id: string; name: string | null }[];
};

export const markRead = (roomId: string) => invoke<void>("mark_read", { roomId });

/** Mark any room read (the room-level "unread" is done from a message). */
/** Put a room under Favourites or Low priority, or neither with null. */
export const setRoomTag = (roomId: string, tag: "favourite" | "low_priority" | null) =>
  invoke<void>("set_room_tag", { roomId, tag });
export const setRoomUnread = (roomId: string, unread: boolean) =>
  invoke<void>("set_room_unread", { roomId, unread });

/** Mark the message after `beforeEventId`, and all below it, as unread. */
export const markUnreadFrom = (roomId: string, beforeEventId: string) =>
  invoke<void>("mark_unread_from", { roomId, beforeEventId });

export const editMessage = (
  roomId: string,
  itemRef: string,
  body: string,
  threadId: string | null = null,
) => invoke<void>("edit_message", { roomId, itemRef, body, threadId });

export const deleteMessage = (roomId: string, itemRef: string, threadId: string | null = null) =>
  invoke<void>("delete_message", { roomId, itemRef, threadId });

/** Event IDs of the room's pinned messages. */
export const pinnedEvents = (roomId: string) => invoke<string[]>("pinned_events", { roomId });

export type PinnedMessage = {
  event_id: string;
  sender: string | null;
  sender_name: string | null;
  timestamp: number | null;
  /** Null when the message can't be loaded or read. */
  body: string | null;
};

/** The room's pinned messages with their text, in pin order. */
export const pinnedMessages = (roomId: string) =>
  invoke<PinnedMessage[]>("pinned_messages", { roomId });

/** Pin or unpin a message. Resolves to the new list of pinned event IDs. */
export const setPinned = (roomId: string, eventId: string, pinned: boolean) =>
  invoke<string[]>("set_pinned", { roomId, eventId, pinned });

/** Send a message, as it is, to another room. */
export const forwardMessage = (
  roomId: string,
  eventId: string,
  threadId: string | null,
  targetRoomId: string,
) => invoke<void>("forward_message", { roomId, eventId, threadId, targetRoomId });

/** Try again to send a message marked as failed. It can't go out twice. */
export const retrySend = (roomId: string, itemRef: string, threadId: string | null = null) =>
  invoke<void>("retry_send", { roomId, itemRef, threadId });

/** Report a message to the homeserver's administrators. */
export const reportMessage = (roomId: string, eventId: string, reason: string | null = null) =>
  invoke<void>("report_message", { roomId, eventId, reason });

// --- Links to rooms (src-tauri/src/room_preview.rs) ---

/** What a room we may not be in looks like. */
export type RoomPreviewInfo = {
  room_id: string;
  name: string | null;
  topic: string | null;
  /** JSON-encoded MediaSource (see `mediaUrl`). */
  avatar: string | null;
  members: number;
  is_space: boolean;
  /** Rooms with "knock" are asked to, not joined. */
  join_rule: "public" | "knock" | "other";
  /** Null for a room we are not in. */
  membership: "joined" | "invited" | "knocked" | "banned" | null;
};

/** Asks the homeserver about a room, by ID or address. */
export const roomPreview = (target: string, via: string[]) =>
  invoke<RoomPreviewInfo>("room_preview", { target, via });

/** What we may do in a room (from its power levels). */
export type RoomPermissions = {
  /** Delete other people's messages. */
  can_redact_others: boolean;
  /** Pin and unpin messages. */
  can_pin: boolean;
  /** Write messages. */
  can_send: boolean;
  can_react: boolean;
  can_invite: boolean;
};

export const roomPermissions = (roomId: string) =>
  invoke<RoomPermissions>("room_permissions", { roomId });

/** A room's name, topic and picture, and which of them we may change. */
export type RoomSettings = {
  name: string;
  topic: string;
  /** JSON-encoded MediaSource (see `mediaUrl`). */
  avatar: string | null;
  can_edit_name: boolean;
  can_edit_topic: boolean;
  can_edit_avatar: boolean;
};

export const roomSettings = (roomId: string) => invoke<RoomSettings>("room_settings", { roomId });

export type RoomText = "name" | "topic";
/** What became of each field sent: one can be refused while the other is saved. */
export type SaveReport = { saved: RoomText[]; failed: { field: RoomText; error: string }[] };

/** Fields left out stay as they are. */
export const updateRoomSettings = (roomId: string, change: Partial<Record<RoomText, string>>) =>
  invoke<SaveReport>("update_room_settings", { roomId, change });

/** Returns the new picture, for `mediaUrl`. */
export async function setRoomAvatar(roomId: string, file: File) {
  const headers = {
    "x-room-id": encodeURIComponent(roomId),
    "x-mime": encodeURIComponent(file.type),
  };
  return invoke<string | null>("set_room_avatar", await fileBody(file), { headers });
}

export const removeRoomAvatar = (roomId: string) => invoke<void>("remove_room_avatar", { roomId });

// --- Who can join and read a room (src-tauri/src/room_settings.rs) ---

export type JoinRule = "invite" | "knock" | "restricted" | "knock_restricted" | "public";

export type JoinAccess = {
  /** `other`: a rule we don't know, named in `other_name`. */
  rule: JoinRule | "other";
  other_name: string | null;
  /** Being in one of these lets people join, for the two restricted rules. */
  spaces: string[];
  /** How many more ways in there are that we can't describe. */
  other_conditions: number;
  /** The rules this version of the room understands. */
  options: JoinRule[];
  /** Goes back with a change, which is refused if the rule isn't this one any more. */
  seen: string;
};

export type RoomHistory = "shared" | "invited" | "joined" | "world_readable";

export type RoomAccess = {
  join: JoinAccess;
  history: RoomHistory | "other";
  encryption: "on" | "off" | "unknown";
  can_edit_join_rule: boolean;
  can_edit_history: boolean;
  can_encrypt: boolean;
};

export const roomAccess = (roomId: string) => invoke<RoomAccess>("room_access", { roomId });
/** `spaces` only counts for the two restricted rules. */
export const setRoomJoinRule = (roomId: string, rule: JoinRule, spaces: string[], seen: string) =>
  invoke<JoinAccess>("set_room_join_rule", { roomId, rule, spaces, seen });
export const setRoomHistory = (roomId: string, history: RoomHistory) =>
  invoke<void>("set_room_history", { roomId, history });
/** There is no way to turn it off again. */
export const encryptRoom = (roomId: string) => invoke<void>("encrypt_room", { roomId });

/** Whether the homeserver's public list shows the room. Says nothing about who can join. */
export type RoomListing = { listed: boolean; can_edit: boolean };
export const roomListing = (roomId: string) => invoke<RoomListing>("room_listing", { roomId });
export const setRoomListing = (roomId: string, listed: boolean) =>
  invoke<void>("set_room_listing", { roomId, listed });

/** Someone whose rank isn't the one everybody has. */
export type RankedMember = {
  user_id: string;
  display_name: string | null;
  avatar: string | null;
  /** Their power level; null for a creator of the room. */
  rank: number | null;
  /** What we may give them instead; empty when their rank isn't ours to change. */
  assignable_ranks: number[];
  /** They have a rank but are not in the room any more. */
  is_gone: boolean;
};
export const rankedMembers = (roomId: string) => invoke<RankedMember[]>("ranked_members", { roomId });
export const setMemberRank = (roomId: string, userId: string, rank: number) =>
  invoke<RankedMember[]>("set_member_rank", { roomId, userId, rank });

export const toggleReaction = (
  roomId: string,
  itemRef: string,
  key: string,
  threadId: string | null = null,
) => invoke<void>("toggle_reaction", { roomId, itemRef, key, threadId });

// --- Media (src-tauri/src/media.rs) ---

/** Thumbnail size for sticker grid cells (`.sticker-grid`, about 4.5rem). */
export const STICKER_CELL_SIZE = 80;

/**
 * Server thumbnails are still images: formats that may be animated (GIF, WebP,
 * APNG) are loaded in full so they keep playing.
 */
export function canThumbnail(mime: string | null | undefined): boolean {
  return !/^image\/(gif|webp|apng)$/i.test(mime ?? "");
}

/** The picture may be animated: a thumbnail would flatten it to one frame. */
export const isAnimatable = (mime: string | null | undefined) => !canThumbnail(mime);

/**
 * URL for <img>/<video>/<audio>. `thumb` asks the server for a smaller image:
 * `true` for the timeline size, or the CSS pixel size of the box it is shown
 * in (avatars, icons), so the webview decodes a small bitmap.
 */
export function mediaUrl(
  src: string,
  opts: { thumb?: boolean | number; mime?: string | null; still?: boolean } = {},
) {
  const query = new URLSearchParams();
  if (typeof opts.thumb === "number") {
    query.set("thumb", String(Math.ceil(opts.thumb * (window.devicePixelRatio || 1))));
  } else if (opts.thumb) {
    query.set("thumb", "1");
  }
  if (opts.still) query.set("still", "1");
  if (opts.mime) query.set("mime", opts.mime);
  const qs = query.toString();
  return convertFileSrc(src, "media") + (qs ? `?${qs}` : "");
}

/** Downloads to a temporary file and opens it with the system's default app. */
export const openMedia = (src: string, filename: string) =>
  invoke<void>("open_media", { src, filename });

/** Same, in the default browser rather than the default app for pictures. Not on Android. */
export const openMediaInBrowser = (src: string, filename: string) =>
  invoke<void>("open_media", { src, filename, browser: true });

/** Saves into Downloads and reveals the file (Android shows a toast). Resolves to the saved path. */
export const saveMedia = (src: string, filename: string) =>
  invoke<string>("save_media", { src, filename });

/** Send files from disk. The caption, if any, goes on the first file. */
export const sendFiles = (
  roomId: string,
  paths: string[],
  replyTo: string | null = null,
  caption: string | null = null,
) => invoke<void>("send_files", { roomId, paths, replyTo, caption });

/** Send in-memory data (a pasted image, a picked file) as the IPC body. */
export async function sendFileBytes(
  roomId: string,
  file: File,
  replyTo: string | null = null,
  caption: string | null = null,
  threadId: string | null = null,
) {
  const headers: Record<string, string> = {
    "x-room-id": encodeURIComponent(roomId),
    "x-filename": encodeURIComponent(file.name || "pasted-image.png"),
    "x-mime": encodeURIComponent(file.type || "application/octet-stream"),
  };
  if (replyTo) headers["x-reply-to"] = encodeURIComponent(replyTo);
  if (threadId) headers["x-thread-id"] = encodeURIComponent(threadId);
  if (caption?.trim()) headers["x-caption"] = encodeURIComponent(caption);
  return invoke<void>("send_file_bytes", await fileBody(file), { headers });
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
  /** Verifying one of our own devices, not another person. */
  is_self: boolean;
  other_device: string | null;
  we_started: boolean;
  stage: "requested" | "ready" | "starting" | "emojis" | "confirmed" | "done" | "cancelled";
  emojis: { symbol: string; description: string }[];
  decimals: [number, number, number] | null;
  reason: string | null;
};

export const startEncryption = () => invoke<EncryptionStatus>("start_encryption");
export const verifyThisDevice = () => invoke<void>("verify_this_device");
export const verifyUser = (userId: string) => invoke<void>("verify_user", { userId });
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
  /** A request to join is already waiting for an answer. */
  requested: boolean;
  /** Rooms with "knock" are asked to, not joined. */
  join_rule: "public" | "knock" | "other";
};

export type DirectoryPage = { rooms: PublicRoom[]; next_batch: string | null };

export const inviteDetails = (roomId: string) => invoke<InviteInfo>("invite_details", { roomId });
export const acceptInvite = (roomId: string) => invoke<void>("accept_invite", { roomId });
export const declineInvite = (roomId: string) => invoke<void>("decline_invite", { roomId });
export const leaveRoom = (roomId: string) => invoke<void>("leave_room", { roomId });
/** matrix.to links to share, with the servers that know the room. */
export const roomLink = (roomId: string) => invoke<string>("room_link", { roomId });
export const messageLink = (roomId: string, eventId: string) => invoke<string>("message_link", { roomId, eventId });
/** Accepts #alias:server, !id:server or a matrix.to link. Resolves to the room ID. */
export const joinRoom = (target: string) => invoke<string>("join_room", { target });
export const searchPublicRooms = (query: string, server: string | null, since: string | null) =>
  invoke<DirectoryPage>("search_public_rooms", { query, server, since });
/** Resolves to the room ID of the (new or existing) DM. */
export const startDm = (userId: string) => invoke<string>("start_dm", { userId });

// --- People picker (src-tauri/src/people.rs) ---

/** `avatar`: JSON-encoded MediaSource (see `mediaUrl`). */
export type FoundPerson = { user_id: string; display_name: string | null; avatar: string | null };
/** Asks the homeserver's user directory. `limited`: it knows more people than it sent. */
export const searchPeople = (query: string) =>
  invoke<{ people: FoundPerson[]; limited: boolean }>("search_people", { query });
/** People who share rooms with us, the closest first, and the IDs of those we ignore (not in `people`). */
export const knownPeople = () => invoke<{ people: FoundPerson[]; ignored: string[] }>("known_people");
export type InviteCandidate = { user_id: string; membership: "joined" | "invited" | "banned" };
/** The people who can't be invited to a room or a space, and why. Everybody else can. */
export const inviteCandidates = (roomId: string) => invoke<InviteCandidate[]>("invite_candidates", { roomId });
/** One result per person, in order; `error` is null for those who were invited. */
export const inviteUsers = (roomId: string, userIds: string[]) =>
  invoke<{ user_id: string; error: string | null }[]>("invite_users", { roomId, userIds });
// --- End of the people picker ---

/** What we may do about a person in a room. */
export type UserPermissions = {
  /** Their power level; null for a room creator. */
  rank: number | null;
  can_kick: boolean;
  can_ban: boolean;
  /** They are banned and we may lift it (needs the ban and the kick level). */
  can_unban: boolean;
  /** We may remove other people's messages here. */
  can_remove_messages: boolean;
  /** Power levels we may give them (empty: their rank is not ours to change). */
  assignable_ranks: number[];
  /** We ignore them: their messages are hidden from us. */
  ignored: boolean;
  /** Where they stand in the room as we know it; null when we know nothing about them. */
  membership: "joined" | "invited" | "banned" | "knocked" | "left" | null;
};

export const userPermissions = (roomId: string, userId: string) =>
  invoke<UserPermissions>("user_permissions", { roomId, userId });
export const setUserRank = (roomId: string, userId: string, rank: number) =>
  invoke<void>("set_user_rank", { roomId, userId, rank });
export const kickUser = (roomId: string, userId: string, reason: string | null = null) =>
  invoke<void>("kick_user", { roomId, userId, reason });
export const banUser = (roomId: string, userId: string, reason: string | null = null) =>
  invoke<void>("ban_user", { roomId, userId, reason });
// --- Moderation (members) ---
export const unbanUser = (roomId: string, userId: string) => invoke<void>("unban_user", { roomId, userId });
/** Refused unless the server says the person is invited right now. */
export const cancelInvitation = (roomId: string, userId: string) =>
  invoke<void>("cancel_invitation", { roomId, userId });
export type BannedPerson = {
  user_id: string;
  display_name: string | null;
  avatar: string | null;
  reason: string | null;
  banned_by: string | null;
  /** The name that person has in the room, when known. */
  banned_by_name: string | null;
};
export const listBanned = (roomId: string) => invoke<BannedPerson[]>("list_banned", { roomId });
/** Removes that person's latest messages among those loaded in the open room (at most `limit`, never more than 100). */
export const removeRecentMessages = (roomId: string, userId: string, limit: number) =>
  invoke<{ removed: number; failed: number }>("remove_recent_messages", { roomId, userId, limit });
// --- End of moderation ---
export const setUserIgnored = (userId: string, ignored: boolean) =>
  invoke<void>("set_user_ignored", { userId, ignored });
/** Who may join a new room: members of its space, invited people, or anyone. */
export type NewRoomAccess = "space" | "invite" | "public";
export type CreatedRoom = {
  room_id: string;
  /** It was created, but adding it to its space failed. */
  warning: string | null;
};
export const createRoom = (opts: {
  name: string;
  topic: string | null;
  public: boolean;
  encrypted: boolean;
  /** Without it: public decides, and the room is in no space. */
  placement?: { space_id: string | null; access: NewRoomAccess; address: string | null; ask_to_join: boolean };
  /** A video room, as Element makes them. */
  video?: boolean;
}) => invoke<CreatedRoom>("create_room", opts);

// --- Room menu (src-tauri/src/room_menu.rs) ---

export type RoomMenuInfo = {
  can_invite: boolean;
  /** For a space: we may add rooms to it and take them out. */
  can_edit_space: boolean;
  /** One other person is in it, and it isn't marked as a direct message. */
  can_be_dm: boolean;
  /** The spaces whose rooms we may change. Empty for a space or a conversation. */
  spaces: { room_id: string; contains: boolean }[];
  /** For a conversation with one person: their identity is verified. */
  verified: boolean;
  /** For a conversation with one person: we ignore them. */
  ignored: boolean;
};

/** What a room's menu needs beyond the room list. Read from this device: no request is made. */
export const roomMenuInfo = (roomId: string) => invoke<RoomMenuInfo>("room_menu_info", { roomId });

/** List a room with the direct messages, or with the rooms. Nobody else sees the difference. */
export const setRoomDirect = (roomId: string, direct: boolean) =>
  invoke<void>("set_room_direct", { roomId, direct });

/** Put a room in a space, or take it out. */
export const setSpaceChild = (spaceId: string, roomId: string, inside: boolean) =>
  invoke<void>("set_space_child", { spaceId, roomId, inside });

/** `last_admin`: nobody who stays could give ranks any more. May ask the server for the members. */
export const leaveInfo = (roomId: string) => invoke<{ last_admin: boolean }>("leave_info", { roomId });

// --- Spaces (src-tauri/src/spaces.rs) ---

export type SpaceChild = {
  room_id: string;
  /** What another server says: show as text only. */
  name: string;
  topic: string | null;
  /** JSON-encoded MediaSource (see `mediaUrl`). */
  avatar: string | null;
  members: number;
  is_space: boolean;
  children_count: number;
  suggested: boolean;
  state: "joined" | "invited" | "knocked" | null;
  /** Come in at once, ask first, or only with an invitation. */
  access: "open" | "ask" | "closed";
};
export type SpaceHome = { rooms: SpaceChild[]; end_reached: boolean };

/** `more: false` loads the first page again; `more: true` the next. Holds all rooms loaded so far. */
export const spaceHome = (spaceId: string, more: boolean) => invoke<SpaceHome>("space_home", { spaceId, more });
export const joinSpaceChild = (spaceId: string, roomId: string) =>
  invoke<string>("join_space_child", { spaceId, roomId });
export const knockSpaceChild = (spaceId: string, roomId: string, reason: string | null) =>
  invoke<string>("knock_space_child", { spaceId, roomId, reason });
/** Take a room off the space's list; the room itself stays. */
export const removeSpaceChild = (spaceId: string, roomId: string) =>
  invoke<void>("remove_space_child", { spaceId, roomId });
/** With `parentId`, the new space is also listed in that space. */
export const createSpace = (opts: { name: string; topic: string | null; public: boolean; parentId?: string | null }) =>
  invoke<CreatedRoom>("create_space", opts);

export type LeaveSpaceRoom = {
  room_id: string;
  name: string;
  avatar: string | null;
  is_space: boolean;
  is_dm: boolean;
  last_owner: boolean;
};
export const leaveSpacePreview = (spaceId: string) =>
  invoke<{ rooms: LeaveSpaceRoom[]; space_last_owner: boolean }>("leave_space_preview", { spaceId });
/** The rooms that could not be left; the space itself too, if it is the one that failed. */
export const leaveSpace = (spaceId: string, roomIds: string[]) =>
  invoke<{ room_id: string; error: string }[]>("leave_space", { spaceId, roomIds });

// --- Settings, GIFs and stickers (settings.rs, gifs.rs, stickers.rs) ---

export type GifProvider = "giphy" | "klipy";
export type GifSendMode = "upload" | "link";
export type GifRating = "g" | "pg" | "pg-13" | "r";

export type NotificationText = "always" | "not_encrypted" | "never";

export type Settings = {
  gif_provider: GifProvider;
  gif_send_mode: GifSendMode;
  gif_rating: GifRating;
  has_giphy_key: boolean;
  has_klipy_key: boolean;
  notifications: boolean;
  /** Whether pop-ups show what a message says. */
  notification_text: NotificationText;
  close_to_tray: boolean;
  /** Read receipts go to the homeserver only. */
  private_receipts: boolean;
};

export const getSettings = () => invoke<Settings>("get_settings");
export const updateSettings = (s: {
  gifProvider: GifProvider;
  gifSendMode: GifSendMode;
  gifRating: GifRating;
}) => invoke<Settings>("update_settings", s);
/** Android: receiving messages while the app is closed, through a UnifiedPush app. */
export type PushStatus = {
  supported: boolean;
  distributors: string[];
  distributor: string | null;
  /** Hearth has an address and told the homeservers about it. */
  ready: boolean;
  error: string | null;
};
export const pushStatus = () => invoke<PushStatus>("push_status");
export const enablePush = (distributor?: string) => invoke<void>("enable_push", { distributor: distributor ?? null });
export const disablePush = () => invoke<void>("disable_push");
export const updateDesktopSettings = (s: {
  notifications: boolean;
  closeToTray: boolean;
  notificationText: NotificationText;
}) =>
  invoke<Settings>("update_desktop_settings", s);
/** Rejects when the homeserver doesn't support private receipts. */
export const setPrivateReceipts = (enabled: boolean) =>
  invoke<Settings>("set_private_receipts", { private: enabled });
/** Muted rooms and spaces -> end of the mute (ms since the epoch). */
export const getMutedRooms = () => invoke<Record<string, number>>("get_muted_rooms");
/** People whose messages raise no desktop notification. */
export const getMutedUsers = () => invoke<string[]>("get_muted_users");
export const setUserMuted = (userId: string, muted: boolean) =>
  invoke<string[]>("set_user_muted", { userId, muted });
/** Mute until `until` (ms since the epoch), or unmute with null. */
export const setRoomMute = (roomId: string, until: number | null) =>
  invoke<Record<string, number>>("set_room_mute", { roomId, until });
/**
 * Unread rooms (tray icon dot and tooltip) and unread pings: mentions and DMs
 * (number badge on the taskbar icon).
 */
export const setTrayUnread = (count: number, pings: number) =>
  invoke<void>("set_tray_unread", { count, pings });
/** Checks the key with the provider before saving it; null removes it. */
export const setGifKey = (provider: GifProvider, key: string | null) =>
  invoke<Settings>("set_gif_key", { provider, key });

export type GifRendition = {
  url: string;
  width: number | null;
  height: number | null;
  size: number | null;
};
export type Gif = { id: string; title: string; preview: GifRendition; full: GifRendition };
export type GifPage = { provider: GifProvider; gifs: Gif[]; next: number | null };

/** Empty query: trending GIFs. `provider` null: the default one. */
export const searchGifs = (provider: GifProvider | null, query: string, cursor: number | null) =>
  invoke<GifPage>("search_gifs", { provider, query, cursor });

/** `query` is what to search for to get its GIFs. */
export type GifCategory = { name: string; query: string; preview_url: string | null };
export const gifCategories = (provider: GifProvider) => invoke<GifCategory[]>("gif_categories", { provider });

export const sendGif = (
  roomId: string,
  provider: GifProvider,
  gif: Gif,
  replyTo: string | null,
  threadId: string | null = null,
) =>
  invoke<void>("send_gif", {
    roomId,
    provider,
    id: gif.id,
    title: gif.title,
    url: gif.full.url,
    replyTo,
    threadId,
  });

/** Send a GIF someone posted as a file again. `src` is its JSON-encoded MediaSource. */
export const sendSavedGif = (
  roomId: string,
  src: string,
  filename: string,
  replyTo: string | null,
  threadId: string | null = null,
) => invoke<void>("send_saved_gif", { roomId, src, filename, replyTo, threadId });

export type Sticker = {
  shortcode: string;
  body: string;
  src: string;
  mime: string | null;
  width: number | null;
  height: number | null;
};
export type StickerPack = { id: string; name: string; avatar: string | null; stickers: Sticker[] };

export const stickerPacks = (roomId: string) => invoke<StickerPack[]>("sticker_packs", { roomId });
export const sendSticker = (
  roomId: string,
  packId: string,
  shortcode: string,
  threadId: string | null = null,
) => invoke<void>("send_sticker", { roomId, sticker: { pack_id: packId, shortcode }, threadId });

// --- Pack store (pack_store.rs) ---

export type StorePack = {
  room_id: string;
  alias: string | null;
  name: string;
  topic: string | null;
  avatar: string | null;
  members: number;
  world_readable: boolean;
  via: string[];
  /** A space of packs found in the directory: it can become a source. */
  is_space: boolean;
  joined: boolean;
  enabled: boolean;
};
export type StoreSection = {
  space: string;
  name: string;
  error: string | null;
  needs_join: boolean;
  packs: StorePack[];
};
export type PackPreview = {
  packs: string[];
  total: number;
  images: { src: string; body: string; mime: string | null }[];
};

export const browsePackStore = () => invoke<StoreSection[]>("browse_pack_store");
/** Empty query: search for the usual words (sticker, emote, emoji). */
export const searchPackDirectory = (query: string) =>
  invoke<StoreSection>("search_pack_directory", { query });
export const joinPackSpace = (space: string) => invoke<void>("join_pack_space", { space });
export const getPackSpaces = () => invoke<string[]>("get_pack_spaces");
export const setPackSpaces = (spaces: string[]) => invoke<string[]>("set_pack_spaces", { spaces });
export const previewPack = (roomId: string) => invoke<PackPreview>("preview_pack", { roomId });
export const addPack = (roomId: string, via: string[]) => invoke<void>("add_pack", { roomId, via });
export const removePack = (roomId: string, leave: boolean) =>
  invoke<void>("remove_pack", { roomId, leave });

// --- Profiles, aliases and notes (profile.rs) ---

export type Profile = {
  user_id: string;
  display_name: string | null;
  /** JSON-encoded MediaSource (see `mediaUrl`). */
  avatar: string | null;
  /** We have verified this person's identity. */
  verified: boolean;
};
export type UserNote = { alias?: string; note?: string };

/** With a room: the user's profile as a member of it, when known. */
export const getUserProfile = (userId: string, roomId: string | null) =>
  invoke<Profile>("get_user_profile", { userId, roomId });
/** Display names of room members; unknown users are left out. */
export const memberNames = (roomId: string, userIds: string[]) =>
  invoke<Record<string, string>>("member_names", { roomId, userIds });
export const getUserNotes = () => invoke<Record<string, UserNote>>("get_user_notes");
/** Empty strings clear the alias or note. Resolves to all notes. */
export const setUserNote = (userId: string, alias: string, note: string) =>
  invoke<Record<string, UserNote>>("set_user_note", { userId, alias, note });

export type RoomMember = {
  user_id: string;
  display_name: string | null;
  avatar: string | null;
  /** The room's power level of this person. null is above everyone (the creator of a room of version 12). */
  power_level: number | null;
  membership: "joined" | "invited";
};
/** Joined members, and whether we may ping the room with `@room`. */
export const listRoomMembers = (roomId: string) =>
  invoke<{ members: RoomMember[]; can_mention_room: boolean }>("list_room_members", { roomId });
/** Joined and invited people of a room. */
export const listRoomPeople = (roomId: string) => invoke<RoomMember[]>("list_room_people", { roomId });

export type LinkPreview = {
  title: string | null;
  description: string | null;
  site: string | null;
  /** JSON-encoded MediaSource of the preview image (see `mediaUrl`). */
  image: string | null;
  /** MIME type of the preview image, when the homeserver gives it. */
  image_type: string | null;
  image_width: number | null;
  image_height: number | null;
};

/** Open Graph preview of `url`, fetched by the homeserver; null when it has none. */
export const linkPreview = (url: string) =>
  invoke<LinkPreview | null>("link_preview", { url });

// --- Own account (src-tauri/src/account.rs) ---

/** What the homeserver lets us change about our account. */
export type OwnAccount = {
  can_change_name: boolean;
  can_change_avatar: boolean;
  can_change_password: boolean;
  /** Signed in with OAuth: the password is managed on the provider's page. */
  provider_managed: boolean;
  management_url: string | null;
};

export const ownAccount = () => invoke<OwnAccount>("own_account");
/** A blank name removes it. Resolves to the name as saved. */
export const setOwnName = (name: string) => invoke<string | null>("set_own_name", { name });
/** Resolves to the new picture, for `mediaUrl`. */
export async function setOwnAvatar(file: File) {
  const headers = { "x-mime": encodeURIComponent(file.type) };
  return invoke<string>("set_own_avatar", await fileBody(file), { headers });
}
export const removeOwnAvatar = () => invoke<void>("remove_own_avatar");
export const changePassword = (currentPassword: string, newPassword: string, signOutOthers: boolean) =>
  invoke<void>("change_password", { currentPassword, newPassword, signOutOthers });
/** User IDs of everyone this account ignores. */
export const ignoredUsers = () => invoke<string[]>("ignored_users");
/** Resolves to who is still ignored. */
export const stopIgnoring = (userId: string) => invoke<string[]>("stop_ignoring", { userId });

export type DeviceView = {
  device_id: string;
  name: string | null;
  last_seen_ip: string | null;
  /** Milliseconds since the epoch. */
  last_seen: number | null;
  current: boolean;
  verified: boolean;
};

export type DeviceList = {
  devices: DeviceView[];
  /** Accounts managed by OAuth sign sessions out on the provider's page. */
  oauth: boolean;
  management_url: string | null;
};

export const listDevices = () => invoke<DeviceList>("list_devices");
export const renameDevice = (deviceId: string, name: string) =>
  invoke<void>("rename_device", { deviceId, name });
/** Rejects with "password required" when the server wants the account password. */
export const signOutDevices = (deviceIds: string[], password?: string) =>
  invoke<void>("sign_out_devices", { deviceIds, password: password ?? null });
export const verifyDevice = (deviceId: string) => invoke<void>("verify_device", { deviceId });

export type KeyBackupStatus = {
  recovery: "enabled" | "disabled" | "incomplete" | "unknown";
  /** This session is uploading its room keys to the backup. */
  backup_active: boolean;
  backup_on_server: boolean;
  /** Keys are being uploaded or downloaded right now. */
  busy: boolean;
};

export const keyBackupStatus = () => invoke<KeyBackupStatus>("key_backup_status");
export const enableKeyBackup = () => invoke<KeyBackupStatus>("enable_key_backup");
/** Returns the new recovery key; the old one stops working. */
export const resetRecoveryKey = () => invoke<string>("reset_recovery_key");
export const turnOffRecovery = () => invoke<KeyBackupStatus>("turn_off_recovery");

export type PushMode = "all" | "mentions" | "mute";
export type PushSwitch =
  | "enabled"
  | "mentions"
  | "room_mentions"
  | "invites"
  | "bot_notices"
  | "room_upgrades"
  | "reactions";

export type PushSettings = Record<PushSwitch, boolean> & {
  one_to_one: PushMode;
  group: PushMode;
  keywords: string[];
};

export const pushSettings = () => invoke<PushSettings>("push_settings");
export const setPushSwitch = (key: PushSwitch, enabled: boolean) =>
  invoke<PushSettings>("set_push_switch", { key, enabled });
export const setPushDefault = (oneToOne: boolean, mode: PushMode) =>
  invoke<PushSettings>("set_push_default", { oneToOne, mode });
export const addPushKeyword = (keyword: string) =>
  invoke<PushSettings>("add_push_keyword", { keyword });
export const removePushKeyword = (keyword: string) =>
  invoke<PushSettings>("remove_push_keyword", { keyword });

export type RoomAliases = {
  main: string | null;
  /** Addresses published on this account's homeserver. */
  local: string[];
  /** Other addresses listed on the room, hosted elsewhere. */
  other: string[];
  server: string;
  can_set_main: boolean;
};

export const roomAliases = (roomId: string) => invoke<RoomAliases>("room_aliases", { roomId });
export const addRoomAlias = (roomId: string, name: string) =>
  invoke<RoomAliases>("add_room_alias", { roomId, name });
export const setMainAlias = (roomId: string, alias: string | null) =>
  invoke<RoomAliases>("set_main_alias", { roomId, alias });
export const removeRoomAlias = (roomId: string, alias: string) =>
  invoke<RoomAliases>("remove_room_alias", { roomId, alias });

/** The rank (power level) a room asks for before someone may do each thing. */
export type RoomRequirements = {
  send_messages: number | null;
  invite: number | null;
  kick: number | null;
  ban: number | null;
  delete_messages: number | null;
  room_name: number | null;
  room_avatar: number | null;
  room_topic: number | null;
  other_settings: number | null;
  /** In a space: add and remove its rooms. */
  space_rooms: number | null;
};

export type RoomPermissionsView = RoomRequirements & {
  can_edit: boolean;
  /** Highest rank we may ask for; null for a room creator. */
  my_level: number | null;
};

export const roomRequirements = (roomId: string) =>
  invoke<RoomPermissionsView>("room_requirements", { roomId });
export const updateRoomPermissions = (roomId: string, change: Partial<RoomRequirements>) =>
  invoke<RoomPermissionsView>("update_room_permissions", { roomId, change });

export type RoomUpgradeInfo = {
  version: string | null;
  default_version: string;
  available: { version: string; stable: boolean }[];
  can_upgrade: boolean;
  /** Room id this room was replaced by, once it was upgraded. */
  successor: string | null;
  predecessor: string | null;
};

export const roomUpgradeInfo = (roomId: string) =>
  invoke<RoomUpgradeInfo>("room_upgrade_info", { roomId });
/** Returns the id of the new room. */
export const upgradeRoom = (roomId: string, version: string | null) =>
  invoke<string>("upgrade_room", { roomId, version });

export type RoomPushMode = {
  /** Set for this room only; null when it follows the account defaults. */
  custom: PushMode | null;
  /** What applies to the room right now. */
  effective: PushMode;
};

export const roomPushMode = (roomId: string) => invoke<RoomPushMode>("room_push_mode", { roomId });
/** `null` goes back to the account defaults. */
export const setRoomPushMode = (roomId: string, mode: PushMode | null) =>
  invoke<RoomPushMode>("set_room_push_mode", { roomId, mode });

/** Try again to read the open room's undecryptable messages; returns how many are still unreadable. */
export const retryDecryption = (roomId: string) => invoke<number>("retry_decryption", { roomId });

export type EventSource = {
  /** The event as the server delivered it (decrypted), pretty-printed JSON. */
  original: string;
  /** The latest edit, when there is one. */
  edit: string | null;
};

export const eventSource = (roomId: string, eventId: string, threadId: string | null) =>
  invoke<EventSource>("event_source", { roomId, eventId, threadId });

export type Presence = {
  state: "online" | "away" | "offline";
  /** Milliseconds since the person last did something. */
  last_active_ago: number | null;
  status: string | null;
};

/** Presence of the people the server answers for; the others are left out. */
export const userPresence = (userIds: string[]) =>
  invoke<Record<string, Presence>>("user_presence", { userIds });

export type KnockView = { user_id: string; display_name: string | null; reason: string | null };
export type KnockList = { requests: KnockView[]; can_answer: boolean };

/** Ask to join a room that isn't open to everyone; returns its room ID. */
export const knockRoom = (target: string, reason: string | null) =>
  invoke<string>("knock_room", { target, reason });
export const knockRequests = (roomId: string) => invoke<KnockList>("knock_requests", { roomId });
/** Accept invites them; otherwise they are removed, and banned when `ban` is set. */
export const answerKnock = (roomId: string, userId: string, accept: boolean, ban = false) =>
  invoke<void>("answer_knock", { roomId, userId, accept, ban });
export const cancelKnock = (roomId: string) => invoke<void>("cancel_knock", { roomId });

export const liveShareStatus = (roomId: string) =>
  invoke<{ ends_at: number } | null>("live_share_status", { roomId });
export const startLiveShare = (roomId: string, minutes: number, description: string | null) =>
  invoke<{ ends_at: number }>("start_live_share", { roomId, minutes, description });
export const sendLivePosition = (roomId: string, p: GeoPoint) =>
  invoke<void>("send_live_position", { roomId, lat: p.lat, lon: p.lon, accuracy: p.accuracy });
export const stopLiveShare = (roomId: string) => invoke<void>("stop_live_share", { roomId });

export const startCall = (roomId: string, intent: "start" | "join", dark: boolean) =>
  invoke<{ url: string; origin: string }>("start_call", { roomId, intent, dark });
export const callFromWidget = (message: string) => invoke<void>("call_from_widget", { message });
export const stopCall = () => invoke<void>("stop_call");
