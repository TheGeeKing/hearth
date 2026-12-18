import type { EventItem, RoomMember, RoomSummary } from "../lib/api";

export function eventItem(over: { body?: string } & Partial<Omit<EventItem, "content">> = {}): EventItem {
  const { body = "hello", ...rest } = over;
  return {
    type: "event",
    id: "id1",
    item_ref: "$e1",
    event_id: "$e1",
    sender: "@me:hs.org",
    sender_name: "Me",
    sender_avatar: null,
    is_own: true,
    timestamp: 1_700_000_000_000,
    content: {
      kind: "text",
      body,
      media: null,
      link: null,
      subject: null,
      html: null,
      poll: null,
      location: null,
      live: null,
    },
    edited: false,
    send_state: "sent",
    send_error: null,
    reactions: [],
    in_reply_to: null,
    thread: null,
    can_edit: true,
    can_reply: true,
    mentions: [],
    mentions_me: false,
    read_by: [],
    shield: null,
    ...rest,
  } as EventItem;
}

export const member = (user_id: string, display_name: string | null = null, avatar: string | null = null): RoomMember => ({
  user_id,
  display_name,
  avatar,
  power_level: 0,
  membership: "joined",
});

export function roomSummary(over: Partial<RoomSummary> = {}): RoomSummary {
  return {
    room_id: "!r:hs.org",
    name: "Room",
    is_empty: false,
    is_dm: false,
    dm_user: null,
    former_user: null,
    is_invite: false,
    is_knocked: false,
    is_space: false,
    is_video_room: false,
    encrypted: false,
    encryption_known: true,
    topic: null,
    member_count: 2,
    unread_messages: 0,
    unread_notifications: 0,
    unread_mentions: 0,
    avatar: null,
    children: [],
    aliases: [],
    ...over,
  } as RoomSummary;
}
