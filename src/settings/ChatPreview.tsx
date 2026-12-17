// Sample messages for the settings that change how messages look: the real
// message component and styles, on made-up messages.
import { For, onSettled } from "solid-js";
import type { EventItem } from "../lib/api";
import { formatDay } from "../lib/format";
import { PREVIEW_ROOM, rememberNames } from "../lib/people";
import Message, { type MessageActions } from "../Message";
import "../styles/messages.css";

const ME = "@you:hearth.invalid";
const SAM = "@sam:hearth.invalid";
const MAYA = "@maya:hearth.invalid";

/** A made-up message. Without an event or item ID, nothing can reach the backend. */
function sample(
  id: string,
  sender: string,
  name: string,
  timestamp: number,
  body: string,
  over: Partial<EventItem> = {},
): EventItem {
  return {
    type: "event",
    id,
    item_ref: null,
    event_id: null,
    sender,
    sender_name: name,
    sender_avatar: null,
    is_own: sender === ME,
    timestamp,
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
    can_edit: false,
    can_reply: false,
    mentions: [],
    mentions_me: false,
    read_by: [],
    shield: null,
    ...over,
  };
}

const ACTIONS: MessageActions = {
  permissions: () => ({ can_redact_others: false, can_pin: false, can_send: false, can_react: false, can_invite: false }),
  roomId: PREVIEW_ROOM,
  pinned: () => [],
  readOnly: true,
  onTogglePin() {},
  onEdit() {},
  onReact() {},
  onOpenImage() {},
  onPickReaction() {},
  onOpenProfile() {},
  onJumpToEvent() {},
};

export default function ChatPreview() {
  const now = Date.now();
  const ago = (minutes: number) => now - minutes * 60_000;
  const samples = [
    sample("preview-1", SAM, "Sam", ago(9), "Is everyone coming to the seed swap?", {
      reactions: [{ key: "🌱", count: 2, mine: true, senders: [] }],
    }),
    sample("preview-2", SAM, "Sam", ago(8), "I'm bringing tomato seedlings."),
    sample("preview-3", MAYA, "Maya", ago(5), "Count me in!", { mentions_me: true }),
    sample("preview-4", ME, "You", ago(1), "See you there.", { read_by: [SAM, MAYA] }),
  ];
  // "Seen by" names people from what rooms taught us.
  onSettled(() => rememberNames({ [SAM]: "Sam", [MAYA]: "Maya", [ME]: "You" }));

  return (
    <figure class="chat-preview">
      <figcaption class="muted small">Preview</figcaption>
      {/* `inert`: nothing in here can be done. */}
      <div class="chat-preview-messages timeline-items" inert aria-hidden="true">
        <div class="timeline-row">
          <div class="date-divider">{formatDay(now)}</div>
        </div>
        <For each={samples}>
          {(ev, i) => (
            <div class="timeline-row">
              <Message
                event={ev}
                showSender={i() === 0 || samples[i() - 1].sender !== ev.sender}
                actions={ACTIONS}
                linkPreviews={false}
              />
            </div>
          )}
        </For>
      </div>
    </figure>
  );
}
