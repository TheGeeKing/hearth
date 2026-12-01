import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { editMessage, sendFileBytes, sendMessage, type EventItem } from "./lib/api";
import { displayName } from "./Message";
import { ExpressionPanel } from "./Pickers";
import { CloseIcon, PlusCircleIcon, PlusIcon, SmileIcon } from "./icons";

/** A file waiting in the tray above the composer. */
type Staged = {
  id: number;
  file: File;
  /** Object URL for the thumbnail, for images only. */
  preview: string | null;
};

let nextStagedId = 0;

export default function Composer(props: {
  roomId: string;
  placeholder: string;
  replyTo: EventItem | null;
  editing: EventItem | null;
  /** Leave reply/edit mode. */
  onCancel: () => void;
  /** Arrow-up in an empty composer: edit our last message. */
  onEditLast: () => void;
  onError: (message: string) => void;
  onOpenSettings: () => void;
  onOpenStore: () => void;
}) {
  const [text, setText] = createSignal("");
  const [panelOpen, setPanelOpen] = createSignal(false);
  const [staged, setStaged] = createSignal<Staged[]>([]);
  const [caption, setCaption] = createSignal("");
  /** "2/5" while a batch uploads, else null. */
  const [progress, setProgress] = createSignal<string | null>(null);
  let input!: HTMLTextAreaElement;
  let captionInput: HTMLInputElement | undefined;
  let filePicker!: HTMLInputElement;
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

  /** Put files in the tray; they're sent together, with the caption. */
  function stage(files: File[]) {
    if (files.length === 0) return;
    const added = files.map((file) => ({
      id: nextStagedId++,
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
    }));
    setStaged([...staged(), ...added]);
    queueMicrotask(() => captionInput?.focus());
  }

  function unstage(id: number) {
    const item = staged().find((s) => s.id === id);
    if (item?.preview) URL.revokeObjectURL(item.preview);
    setStaged(staged().filter((s) => s.id !== id));
    if (staged().length === 0) {
      setCaption("");
      input.focus();
    }
  }

  function clearStaged() {
    for (const s of staged()) if (s.preview) URL.revokeObjectURL(s.preview);
    setStaged([]);
    setCaption("");
  }
  onCleanup(clearStaged);

  /**
   * Upload every staged file in order. The caption and the reply go on the
   * first file, so the batch reads as one message followed by more pictures.
   * On failure, the files not yet sent stay in the tray.
   */
  async function sendStaged() {
    const items = staged();
    if (items.length === 0 || progress()) return;
    const replyTo = props.editing ? null : replyEventId();
    const text = caption().trim() || null;
    try {
      for (const [i, item] of items.entries()) {
        setProgress(`${i + 1}/${items.length}`);
        await sendFileBytes(props.roomId, item.file, i === 0 ? replyTo : null, i === 0 ? text : null);
        unstage(item.id);
      }
      setCaption("");
      if (!props.editing) props.onCancel();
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
    setText(text().slice(0, start) + emoji + text().slice(end));
    const cursor = start + emoji.length;
    queueMicrotask(() => input.setSelectionRange(cursor, cursor));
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
      <Show when={staged().length > 0}>
        <div class="staging-tray" classList={{ busy: !!progress() }}>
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
          <form
            class="staging-caption"
            onSubmit={(e) => {
              e.preventDefault();
              sendStaged();
            }}
          >
            <input
              ref={captionInput}
              type="text"
              placeholder="Add a caption (optional)"
              value={caption()}
              disabled={!!progress()}
              onInput={(e) => setCaption(e.currentTarget.value)}
              onPaste={onPaste}
            />
            <button type="button" class="link small" disabled={!!progress()} onClick={clearStaged}>
              Cancel
            </button>
            <button type="submit" class="primary" disabled={!!progress()}>
              {progress() ? `Sending ${progress()}…` : `Send ${staged().length}`}
            </button>
          </form>
        </div>
      </Show>
      <Show when={panelOpen()}>
        <ExpressionPanel
          roomId={props.roomId}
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
        <button
          type="button"
          class="attach"
          title="Send pictures or files"
          disabled={!!progress() || !!props.editing}
          onClick={() => filePicker.click()}
        >
          <PlusCircleIcon size={22} />
        </button>
        <textarea
          ref={input}
          rows={1}
          value={text()}
          placeholder={props.editing ? "Edit your message… (Esc to cancel)" : props.placeholder}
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
        <button
          type="button"
          class="attach"
          classList={{ active: panelOpen() }}
          title="Emoji, GIFs and stickers"
          aria-expanded={panelOpen()}
          onClick={() => setPanelOpen(!panelOpen())}
        >
          <SmileIcon size={22} />
        </button>
      </form>
    </div>
  );
}
