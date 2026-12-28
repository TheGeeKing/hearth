import { createEffect, createSignal, flush, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { isMobile } from "./lib/platform";
import { BackCloses } from "./ui";
import {
  editMessage,
  listRoomMembers,
  sendFileBytes,
  sendMessage,
  sendMessageNow,
  typingNotice,
  type EventItem,
  type RoomMember,
} from "./lib/api";
import { prefs } from "./lib/prefs";
import { loadDraft, returned, returnToDraft, saveDraft } from "./lib/drafts";
import { UserAvatar } from "./Avatar";
import {
  finalizeMentions,
  matchMembers,
  mentionRequest,
  relabel,
  stillIn,
  tokenAt,
  type Candidate,
  type Chosen,
  type Token,
} from "./lib/mentions";
import {
  emojiByShortcode,
  emojiTokenAt,
  loadEmoji,
  matchEmoji,
  rememberEmoji,
  skinTone,
  withTone,
  type Emoji,
} from "./lib/emoji";
import { displayName } from "./Message";
import { ExpressionPanel } from "./Pickers";
import { CloseIcon, MapPinIcon, PaperclipIcon, PlusCircleIcon, PlusIcon, PollIcon, SendIcon, SmileIcon } from "./icons";
import PollDialog from "./PollDialog";
import LocationDialog from "./LocationDialog";
import "./styles/messages.css";

/** A file waiting in the tray above the composer. */
type Staged = {
  id: number;
  file: File;
  /** Object URL for the thumbnail, for images only. */
  preview: string | null;
};

let nextStagedId = 0;

/** In place of the message box, in a room where we may only read. */
export function ReadOnlyNotice() {
  return (
    <p class="read-only-notice muted" role="note">
      You can't send messages in this room.
    </p>
  );
}

export default function Composer(props: {
  roomId: string;
  /** Send into this thread of the room instead of the room itself. */
  threadId?: string;
  placeholder: string;
  replyTo: EventItem | null;
  editing: EventItem | null;
  /** Leave reply/edit mode. */
  onCancel: () => void;
  /** Go back to the reply or edit that could not be sent. */
  onResume: (to: { replyTo: EventItem | null; editing: EventItem | null }) => void;
  /** Arrow-up in an empty composer: edit our last message. */
  onEditLast: () => void;
  onError: (message: string) => void;
  onOpenSettings: () => void;
  onOpenStore: () => void;
}) {
  // The box follows what is being edited: the message's text while editing,
  // else this room's and thread's unsent text.
  const [text, setText] = createSignal(() => props.editing?.content.body ?? loadDraft(props.roomId, props.threadId));
  const [panelOpen, setPanelOpen] = createSignal(false);
  /** Phones: the attach menu (files, poll, location) behind the + button. */
  const [attachOpen, setAttachOpen] = createSignal(false);
  const [pollOpen, setPollOpen] = createSignal(false);
  const [locationOpen, setLocationOpen] = createSignal(false);
  const [staged, setStaged] = createSignal<Staged[]>([]);
  /** "2/5" while a batch uploads, else null. */
  const [progress, setProgress] = createSignal<string | null>(null);
  // @-mentions: the room's members (loaded on first use), the popup state and
  // the mentions picked so far (the text shows aliases, see lib/mentions.ts).
  const [members, setMembers] = createSignal<RoomMember[]>([]);
  const [canMentionRoom, setCanMentionRoom] = createSignal(false);
  const [token, setToken] = createSignal<Token | null>(null);
  const [active, setActive] = createSignal(0);
  const [dismissedAt, setDismissedAt] = createSignal(-1);
  // `:sob` emoji completion, like Discord.
  const [allEmoji, setAllEmoji] = createSignal<Emoji[]>([]);
  const [emojiToken, setEmojiToken] = createSignal<{ start: number; query: string } | null>(null);
  let chosen: Chosen[] = [];
  let membersFor = "";
  let input!: HTMLTextAreaElement;
  let filePicker!: HTMLInputElement;
  const replyEventId = () => props.replyTo?.event_id ?? null;

  createEffect(
    () => props.editing,
    () => input.focus(),
    { defer: true },
  );
  // A message of this room or thread could not be sent: show it again.
  createEffect(
    returned,
    (back) =>
      untrack(() => {
        if (!back || back.roomId !== props.roomId || back.threadId !== (props.threadId ?? null)) return;
        if (!props.editing) setText(back.text);
        props.onError(back.reason);
      }),
    { defer: true },
  );
  /** Every change made by the person (typing, picking, sending) goes through here: it keeps the draft. */
  function update(next: string) {
    setText(next);
    if (!props.editing) saveDraft(props.roomId, props.threadId, next);
  }
  createEffect(
    () => props.replyTo,
    () => input.focus(),
    { defer: true },
  );

  const candidates = (): Candidate[] => {
    const t = token();
    if (!t || props.editing || t.start === dismissedAt()) return [];
    return matchMembers(members(), t.query, canMentionRoom());
  };
  const emojiCandidates = (): Emoji[] => {
    const t = emojiToken();
    if (!t || t.start === dismissedAt()) return [];
    return matchEmoji(allEmoji(), t.query);
  };
  createEffect(
    () => [token()?.query, emojiToken()?.query],
    () => {
      setActive(0);
    },
  );

  function ensureMembers() {
    if (membersFor === props.roomId) return;
    const roomId = props.roomId;
    membersFor = roomId;
    listRoomMembers(roomId).then(
      (r) => {
        if (props.roomId !== roomId) return;
        setMembers(r.members);
        setCanMentionRoom(r.can_mention_room);
      },
      () => {
        membersFor = "";
      },
    );
  }

  /** Re-read the `@word` under the caret. */
  function updateToken() {
    const caret = input.selectionStart ?? 0;
    const t = tokenAt(text(), caret);
    const et = emojiTokenAt(text(), caret);
    if (et && allEmoji().length === 0) loadEmoji().then(setAllEmoji, () => {});
    if (et?.start !== emojiToken()?.start || et?.query !== emojiToken()?.query) setEmojiToken(et);
    if (t) ensureMembers();
    else if (!et) setDismissedAt(-1);
    const old = token();
    if (old?.start !== t?.start || old?.query !== t?.query) setToken(t);
  }

  /** A label for someone whose name is already used by another person tagged here. */
  const apart = (label: string, userId: string) => `${label} (${userId.replace(/^@/, "").split(":")[0]})`;

  function pick(c: Candidate) {
    const t = token();
    if (!t) return;
    let label = c.label;
    // Two different people with the same name must stay tellable apart.
    const clash = chosen.find((m) => m.label === label && m.userId !== c.userId);
    if (clash && c.userId) label = apart(label, c.userId);
    if (!chosen.some((m) => m.userId === c.userId && m.label === label)) {
      chosen.push({ userId: c.userId, label, realName: c.realName });
    }
    const end = input.selectionStart ?? t.start + 1 + t.query.length;
    const insert = `@${label} `;
    update(text().slice(0, t.start) + insert + text().slice(end));
    const cursor = t.start + insert.length;
    setToken(null);
    queueMicrotask(() => {
      input.setSelectionRange(cursor, cursor);
      input.focus();
    });
  }

  // Someone asked to tag a person: only the room's own composer answers.
  createEffect(
    mentionRequest,
    (req) => untrack(() => {
      if (!req || props.threadId || props.editing) return;
      let label = req.label;
      const clash = chosen.find((m) => m.label === label && m.userId !== req.userId);
      if (clash) label = apart(label, req.userId);
      if (!chosen.some((m) => m.userId === req.userId && m.label === label)) {
        chosen.push({ userId: req.userId, label, realName: req.realName });
      }
      const before = text();
      const pad = before && !/\s$/.test(before) ? " " : "";
      update(`${before}${pad}@${label} `);
      queueMicrotask(() => {
        input.focus();
        input.setSelectionRange(text().length, text().length);
      });
    }),
    { defer: true },
  );

  function pickEmoji(e: Emoji) {
    const t = emojiToken();
    if (!t) return;
    const glyph = withTone(e, skinTone());
    rememberEmoji(glyph);
    const end = input.selectionStart ?? t.start + 1 + t.query.length;
    update(text().slice(0, t.start) + glyph + " " + text().slice(end));
    const cursor = t.start + glyph.length + 1;
    setEmojiToken(null);
    queueMicrotask(() => {
      input.setSelectionRange(cursor, cursor);
      input.focus();
    });
  }

  /** Typing the closing colon of a known `:shortcode:` swaps in the emoji. */
  function completeShortcode(): boolean {
    const caret = input.selectionStart ?? 0;
    const m = /(^|\s):([a-z0-9_+-]{2,}):$/i.exec(text().slice(0, caret));
    if (!m) return false;
    const e = emojiByShortcode(allEmoji(), m[2]);
    if (!e) return false;
    const start = caret - m[2].length - 2;
    const glyph = withTone(e, skinTone());
    rememberEmoji(glyph);
    update(text().slice(0, start) + glyph + text().slice(caret));
    flush();
    const cursor = start + glyph.length;
    setEmojiToken(null);
    queueMicrotask(() => input.setSelectionRange(cursor, cursor));
    return true;
  }

  // Typing notices: on while writing, off after a pause, when emptied or sent.
  let typingOn = false;
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  function setTyping(on: boolean) {
    clearTimeout(typingTimer);
    if (on) typingTimer = setTimeout(() => setTyping(false), 5000);
    if (on === typingOn || (on && !prefs().sendTyping)) return;
    typingOn = on;
    typingNotice(props.roomId, on).catch(() => {});
  }
  onCleanup(() => setTyping(false));

  async function send() {
    if (staged().length > 0 && !props.editing) return sendStaged();
    const raw = text().trim();
    if (!raw) return;
    setTyping(false);
    const { editing, replyTo } = props;
    const picked = chosen;
    // Leaving an edit brings the unsent text back by itself.
    if (!editing) update("");
    setToken(null);
    chosen = [];
    props.onCancel();
    try {
      if (editing?.item_ref) await editMessage(props.roomId, editing.item_ref, raw, props.threadId ?? null);
      else {
        const { body, mentions, room } = finalizeMentions(raw, picked, canMentionRoom());
        await sendMessage(props.roomId, body, replyTo?.event_id ?? null, mentions, room, props.threadId ?? null);
      }
    } catch (e) {
      // Someone tagged since under the same name must stay told apart from the one in this text.
      let back = raw;
      const kept = picked.map((m) => {
        if (!m.userId || !chosen.some((n) => n.label === m.label && n.userId !== m.userId)) return m;
        const label = apart(m.label, m.userId);
        back = relabel(back, m.label, label);
        return { ...m, label };
      });
      chosen = [...kept, ...chosen];
      const busy = !!(props.editing || props.replyTo);
      if (!editing) {
        returnToDraft(props.roomId, props.threadId ?? null, back, String(e));
        if (replyTo && !busy) props.onResume({ replyTo, editing: null });
      } else {
        props.onError(String(e));
        // Back to the edit as it was written, unless something else was started since.
        if (!busy) props.onResume({ replyTo: null, editing: { ...editing, content: { ...editing.content, body: raw } } });
      }
    }
    input.focus();
  }

  /** Put files in the tray; they're sent together, after the text. */
  function stage(files: File[]) {
    if (files.length === 0) return;
    const added = files.map((file) => ({
      id: nextStagedId++,
      file,
      preview: file.type.startsWith("image/") ? track(URL.createObjectURL(file)) : null,
    }));
    setStaged([...staged(), ...added]);
    queueMicrotask(() => input.focus());
  }

  function unstage(id: number) {
    const item = staged().find((s) => s.id === id);
    if (item?.preview) release(item.preview);
    const left = staged().filter((s) => s.id !== id);
    setStaged(left);
    if (left.length === 0) input.focus();
  }

  /** Thumbnail URLs still alive, so leaving the room can free them without reading state. */
  const previews = new Set<string>();
  const track = (url: string) => (previews.add(url), url);
  function release(url: string) {
    previews.delete(url);
    URL.revokeObjectURL(url);
  }
  function revokePreviews() {
    for (const url of [...previews]) release(url);
  }
  function clearStaged() {
    revokePreviews();
    setStaged([]);
  }
  // Disposal may not write signals: only release the thumbnails.
  onCleanup(revokePreviews);

  /**
   * Send the text, then upload every staged file in order. The reply goes on
   * whichever comes first. On failure, what is not yet sent stays: the text in
   * the box, the files in the tray.
   */
  async function sendStaged() {
    const items = staged();
    if (items.length === 0 || progress()) return;
    const replyTo = props.editing ? null : replyEventId();
    const picked = [...chosen];
    const raw = text().trim();
    const threadId = props.threadId ?? null;
    setProgress(`1/${items.length}`);
    try {
      if (raw) {
        const { body, mentions, room } = finalizeMentions(raw, picked, canMentionRoom());
        await sendMessageNow(props.roomId, body, replyTo, mentions, room, threadId);
        // Only what was sent is gone: what was added meanwhile stays.
        const rest = text().trimStart().startsWith(raw) ? text().trimStart().slice(raw.length).trimStart() : text();
        update(rest);
        setToken(null);
        // Those tagged in what is left are still tagged when it is sent.
        chosen = stillIn(rest, chosen);
        props.onCancel();
      }
      for (const [i, item] of items.entries()) {
        setProgress(`${i + 1}/${items.length}`);
        await sendFileBytes(
          props.roomId,
          item.file,
          i === 0 && !raw ? replyTo : null,
          null,
          threadId,
        );
        unstage(item.id);
        if (i === 0 && !raw) props.onCancel();
      }
    } catch (e) {
      props.onError(String(e));
    } finally {
      setProgress(null);
    }
    input.focus();
  }

  function onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    stage(files);
  }

  /** Put an emoji at the cursor, keeping the panel open for more. */
  function insertEmoji(emoji: string) {
    const start = input.selectionStart ?? text().length;
    const end = input.selectionEnd ?? start;
    update(text().slice(0, start) + emoji + text().slice(end));
    const cursor = start + emoji.length;
    queueMicrotask(() => input.setSelectionRange(cursor, cursor));
  }

  onSettled(() => input.focus());

  return (
    <div class="composer-wrap">
      <Show when={props.replyTo ?? props.editing}>
        {(target) => (
          <div class="composer-context">
            <span class="small">
              {props.editing ? "Editing your message" : `Replying to ${displayName(target())}`}
              <Show when={!props.editing}>
                <span class="muted"> — {target().content.body || target().content.media?.filename}</span>
              </Show>
            </span>
            <button class="link small" onClick={props.onCancel}>
              Cancel
            </button>
          </div>
        )}
      </Show>
      <Show when={staged().length > 0}>
        <div class={["staging-tray", { busy: !!progress() }]}>
          <div class="staging-files">
            <For each={staged()}>
              {(item) => (
                <div class="staged" title={item.file.name}>
                  <Show
                    when={item.preview}
                    fallback={<div class="staged-file">{item.file.name || "file"}</div>}
                  >
                    {(src) => <img src={src()} alt={item.file.name} />}
                  </Show>
                  <button
                    type="button"
                    class="staged-remove"
                    title="Remove"
                    disabled={!!progress()}
                    onClick={() => unstage(item.id)}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              )}
            </For>
            <button
              type="button"
              class="staged-add"
              title="Add more"
              disabled={!!progress()}
              onClick={() => filePicker.click()}
            >
              <PlusIcon size={24} />
            </button>
          </div>
          <Show when={progress()}>
            <span class="small muted">Sending {progress()}…</span>
          </Show>
        </div>
      </Show>
      <Show when={panelOpen()}>
        <ExpressionPanel
          roomId={props.roomId}
          threadId={props.threadId}
          replyTo={props.editing ? null : replyEventId()}
          onEmoji={insertEmoji}
          onSent={() => {
            setPanelOpen(false);
            props.onCancel();
            input.focus();
          }}
          onClose={() => setPanelOpen(false)}
          onOpenSettings={() => {
            setPanelOpen(false);
            props.onOpenSettings();
          }}
          onOpenStore={() => {
            setPanelOpen(false);
            props.onOpenStore();
          }}
        />
      </Show>
      <Show when={candidates().length > 0}>
        <div class="mention-popup" role="listbox">
          <div class="mention-popup-title small muted">Members</div>
          <For each={candidates()} keyed={false}>
            {(c, i) => (
              <button
                type="button"
                role="option"
                class={["mention-option", { active: i === active() }]}
                aria-selected={i === active() ? "true" : "false"}
                // mousedown, not click: the textarea must keep focus.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(c());
                }}
                onMouseEnter={() => setActive(i)}
              >
                <Show when={c().userId} fallback={<span class="avatar mention-everyone">@</span>}>
                  {(id) => <UserAvatar userId={id()} name={c().realName} src={c().avatar} size={24} />}
                </Show>
                <span class="mention-label">{c().label}</span>
                <span class="mention-detail small muted">{c().detail}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={emojiCandidates().length > 0}>
        <div class="mention-popup" role="listbox">
          <div class="mention-popup-title small muted">Emoji matching :{emojiToken()?.query}</div>
          <For each={emojiCandidates()} keyed={false}>
            {(e, i) => (
              <button
                type="button"
                role="option"
                class={["mention-option", { active: i === active() }]}
                aria-selected={i === active() ? "true" : "false"}
                // mousedown, not click: the textarea must keep focus.
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  pickEmoji(e());
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span class="emoji-option-glyph">{withTone(e(), skinTone())}</span>
                <span class="mention-label">:{e().codes[0] ?? e().label}:</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <form
        class="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          ref={filePicker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            stage([...(e.currentTarget.files ?? [])]);
            e.currentTarget.value = "";
          }}
        />
        <Show when={attachOpen()}>
          <BackCloses onClose={() => setAttachOpen(false)} />
        </Show>
        <div class={["attach-group", { open: attachOpen() }]}>
          <button
            type="button"
            class="attach attach-toggle"
            title="Attach"
            aria-label="Attach"
            aria-expanded={attachOpen() ? "true" : "false"}
            onClick={() => setAttachOpen(!attachOpen())}
          >
            <PlusCircleIcon size={26} />
          </button>
          <div class="attach-items" onClick={() => setAttachOpen(false)}>
          <button
            type="button"
            class="attach"
            title="Send pictures or files"
            disabled={!!progress() || !!props.editing}
            onClick={() => filePicker.click()}
          >
            <PaperclipIcon size={22} />
          </button>
          <button
            type="button"
            class="attach"
            title="Create a poll"
            disabled={!!progress() || !!props.editing}
            onClick={() => setPollOpen(true)}
          >
            <PollIcon size={22} />
          </button>
          <button
            type="button"
            class="attach"
            title="Share a location"
            disabled={!!progress() || !!props.editing}
            onClick={() => setLocationOpen(true)}
          >
            <MapPinIcon size={22} />
          </button>
          </div>
        </div>
        <textarea
          ref={input}
          rows={1}
          value={text()}
          placeholder={props.editing ? "Edit your message… (Esc to cancel)" : props.placeholder}
          onInput={(e) => {
            update(e.currentTarget.value);
            // updateToken() and completeShortcode() read the text just written.
            flush();
            setTyping(!props.editing && e.currentTarget.value.trim() !== "");
            if ((e as InputEvent).data === ":" && completeShortcode()) {
              updateToken();
              return;
            }
            updateToken();
          }}
          onPaste={onPaste}
          onClick={updateToken}
          onKeyUp={(e) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) updateToken();
          }}
          onBlur={() => {
            setTyping(false);
            setToken(null);
            setEmojiToken(null);
          }}
          onKeyDown={(e) => {
            const emojis = emojiCandidates();
            if (emojis.length > 0 && !e.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((active() + step + emojis.length) % emojis.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pickEmoji(emojis[Math.min(active(), emojis.length - 1)]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedAt(emojiToken()!.start);
                return;
              }
            }
            const list = candidates();
            if (list.length > 0 && !e.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((active() + step + list.length) % list.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pick(list[Math.min(active(), list.length - 1)]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedAt(token()!.start);
                return;
              }
            }
            // A phone keyboard's Enter makes a new line: the send button sends.
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !isMobile) {
              e.preventDefault();
              send();
            } else if (e.key === "Escape" && staged().length > 0 && !progress()) {
              e.preventDefault();
              clearStaged();
            } else if (e.key === "Escape" && (props.replyTo || props.editing)) {
              e.preventDefault();
              props.onCancel();
            } else if (e.key === "ArrowUp" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !text() && !props.editing) {
              e.preventDefault();
              props.onEditLast();
            }
          }}
        />
        <button
          type="button"
          class={["attach", { active: panelOpen() }]}
          title="Emoji, GIFs and stickers"
          aria-expanded={panelOpen() ? "true" : "false"}
          data-keeps-open
          onClick={() => setPanelOpen(!panelOpen())}
        >
          <SmileIcon size={22} />
        </button>
        <Show when={text().trim() !== "" || staged().length > 0}>
          <button
            type="submit"
            // Where Enter makes a new line, this is the only way to send, at any width.
            class={["send-button", { always: isMobile }]}
            title="Send"
            aria-label="Send"
            disabled={!!progress()}
            // Keep the focus (and the phone's keyboard) in the message box.
            onPointerDown={(e) => e.preventDefault()}
          >
            <SendIcon size={20} />
          </button>
        </Show>
      </form>
      <Show when={locationOpen()}>
        <LocationDialog roomId={props.roomId} threadId={props.threadId} onClose={() => setLocationOpen(false)} />
      </Show>
      <Show when={pollOpen()}>
        <PollDialog roomId={props.roomId} threadId={props.threadId} onClose={() => setPollOpen(false)} />
      </Show>
    </div>
  );
}
