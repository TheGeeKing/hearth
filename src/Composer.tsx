import { createEffect, createSignal, on, onMount, Show } from "solid-js";
import {
  editMessage,
  pickAndSendFiles,
  sendFileBytes,
  sendMessage,
  type EventItem,
} from "./lib/api";
import { displayName } from "./Message";

export default function Composer(props: {
  roomId: string;
  replyTo: EventItem | null;
  editing: EventItem | null;
  /** Leave reply/edit mode. */
  onCancel: () => void;
  /** Arrow-up in an empty composer: edit our last message. */
  onEditLast: () => void;
  onError: (message: string) => void;
}) {
  const [text, setText] = createSignal("");
  const [sendingFiles, setSendingFiles] = createSignal(false);
  let input!: HTMLTextAreaElement;
  const replyEventId = () => props.replyTo?.event_id ?? null;

  // Entering edit mode loads the message text; leaving it clears the box.
  createEffect(
    on(
      () => props.editing,
      (editing, previous) => {
        if (editing) setText(editing.content.body);
        else if (previous) setText("");
        input.focus();
      },
      { defer: true },
    ),
  );
  createEffect(on(() => props.replyTo, () => input.focus(), { defer: true }));

  async function send() {
    const body = text().trim();
    if (!body) return;
    const editing = props.editing;
    const replyTo = replyEventId();
    setText("");
    props.onCancel();
    try {
      if (editing?.item_ref) await editMessage(props.roomId, editing.item_ref, body);
      else await sendMessage(props.roomId, body, replyTo);
    } catch (e) {
      props.onError(String(e));
      setText(body);
    }
    input.focus();
  }

  async function withFiles(task: () => Promise<void>) {
    setSendingFiles(true);
    try {
      await task();
      props.onCancel();
    } catch (e) {
      props.onError(String(e));
    } finally {
      setSendingFiles(false);
    }
  }

  function onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    const replyTo = replyEventId();
    withFiles(async () => {
      for (const file of files) await sendFileBytes(props.roomId, file, replyTo);
    });
  }

  onMount(() => input.focus());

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
      <form
        class="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <button
          type="button"
          class="attach"
          title="Send a picture or file"
          disabled={sendingFiles() || !!props.editing}
          onClick={() => withFiles(() => pickAndSendFiles(props.roomId, replyEventId()))}
        >
          {sendingFiles() ? "…" : "📎"}
        </button>
        <textarea
          ref={input}
          rows={1}
          value={text()}
          placeholder={
            props.editing ? "Edit your message…" : "Write a message… (Shift+Enter for a new line)"
          }
          onInput={(e) => setText(e.currentTarget.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              send();
            } else if (e.key === "Escape" && (props.replyTo || props.editing)) {
              e.preventDefault();
              props.onCancel();
            } else if (e.key === "ArrowUp" && !text() && !props.editing) {
              e.preventDefault();
              props.onEditLast();
            }
          }}
        />
        <button type="submit" disabled={!text().trim()}>
          {props.editing ? "Save" : "Send"}
        </button>
      </form>
    </div>
  );
}
