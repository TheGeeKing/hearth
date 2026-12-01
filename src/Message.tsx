import { createSignal, For, Match, Show, Switch } from "solid-js";
import { mediaUrl, saveMedia, type EventItem, type Media } from "./lib/api";
import { avatarColor, formatSize, formatTime } from "./lib/format";

/** One-click reactions; the full emoji picker comes with step 6. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];

export type MessageActions = {
  onReply: (ev: EventItem) => void;
  onEdit: (ev: EventItem) => void;
  onDelete: (ev: EventItem) => void;
  onReact: (ev: EventItem, key: string) => void;
  onOpenImage: (media: Media) => void;
};

export function displayName(ev: { sender: string; sender_name: string | null }) {
  return ev.sender_name ?? ev.sender;
}

const MEDIA_KINDS = ["image", "sticker", "video", "audio", "file"];
const MAX_IMAGE = { width: 360, height: 320 };

/** Display size that fits MAX_IMAGE while keeping the aspect ratio. */
function fitSize(media: Media) {
  if (!media.width || !media.height) return undefined;
  const scale = Math.min(1, MAX_IMAGE.width / media.width, MAX_IMAGE.height / media.height);
  return { width: `${Math.round(media.width * scale)}px`, height: `${Math.round(media.height * scale)}px` };
}

function MediaContent(props: { kind: string; media: Media; onOpenImage: (m: Media) => void }) {
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  const m = () => props.media;
  // Server thumbnails don't animate, so GIFs are always loaded in full.
  const imageSrc = () =>
    m().thumb
      ? mediaUrl(m().thumb!, { mime: "image/jpeg" })
      : mediaUrl(m().src, { thumb: m().mime !== "image/gif", mime: m().mime });

  async function save() {
    setSaving(true);
    setError("");
    try {
      await saveMedia(m().src, m().filename);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Switch>
      <Match when={props.kind === "image" || props.kind === "sticker"}>
        <button
          class="image-button"
          classList={{ sticker: props.kind === "sticker" }}
          onClick={() => props.kind === "image" && props.onOpenImage(m())}
          title={m().filename}
        >
          <img src={imageSrc()} alt={m().filename} style={fitSize(m())} loading="lazy" />
        </button>
      </Match>
      <Match when={props.kind === "video"}>
        <video class="video" controls preload="metadata" src={mediaUrl(m().src, { mime: m().mime })} />
      </Match>
      <Match when={props.kind === "audio"}>
        <audio controls preload="none" src={mediaUrl(m().src, { mime: m().mime })} />
      </Match>
      <Match when={props.kind === "file"}>
        <div class="file-card">
          <span class="file-icon">📄</span>
          <span class="file-text">
            <strong>{m().filename}</strong>
            <span class="muted small">{formatSize(m().size)}</span>
          </span>
          <button onClick={save} disabled={saving()}>
            {saving() ? "Saving…" : "Save"}
          </button>
        </div>
        <Show when={error()}>
          <span class="error small">{error()}</span>
        </Show>
      </Match>
    </Switch>
  );
}

function ReplyQuote(props: { reply: NonNullable<EventItem["in_reply_to"]> }) {
  const r = () => props.reply;
  return (
    <div class="reply-quote">
      <Show when={r().sender} fallback={<span class="muted small">Loading reply…</span>}>
        <span class="sender small" style={{ color: avatarColor(r().sender!) }}>
          {r().sender_name ?? r().sender}
        </span>
        <span class="reply-body small">{r().body || "(attachment)"}</span>
      </Show>
    </div>
  );
}

export default function Message(props: {
  event: EventItem;
  showSender: boolean;
  actions: MessageActions;
}) {
  const ev = () => props.event;
  const kind = () => ev().content.kind;
  const [reacting, setReacting] = createSignal(false);
  const canDelete = () => ev().is_own && !["redacted", "state"].includes(kind()) && !!ev().item_ref;
  const canReact = () => !!ev().item_ref && !["redacted", "utd"].includes(kind());

  return (
    <Show
      when={kind() !== "state"}
      fallback={<div class="state-event">{ev().content.body}</div>}
    >
      <article class="message" classList={{ "group-start": props.showSender }}>
        <Show when={props.showSender}>
          <div class="message-meta">
            <span class="sender" style={{ color: avatarColor(ev().sender) }} title={ev().sender}>
              {displayName(ev())}
            </span>
            <time>{formatTime(ev().timestamp)}</time>
          </div>
        </Show>

        <Show when={ev().in_reply_to}>{(reply) => <ReplyQuote reply={reply()} />}</Show>

        <div
          class="message-body"
          classList={{
            muted: ["redacted", "utd", "other"].includes(kind()),
            "is-notice": kind() === "notice",
            pending: ev().send_state === "sending",
            failed: ev().send_state === "failed",
          }}
          title={formatTime(ev().timestamp)}
        >
          <Show when={ev().content.media && MEDIA_KINDS.includes(kind())}>
            <MediaContent kind={kind()} media={ev().content.media!} onOpenImage={props.actions.onOpenImage} />
          </Show>
          <Show when={ev().content.body}>
            <div>
              <Show when={kind() === "emote"} fallback={ev().content.body}>
                <em>
                  * {displayName(ev())} {ev().content.body}
                </em>
              </Show>
              <Show when={ev().edited}>
                <span class="muted small"> (edited)</span>
              </Show>
            </div>
          </Show>
          <Show when={ev().send_state === "failed"}>
            <span class="error small">Not sent</span>
          </Show>
        </div>

        <Show when={ev().reactions.length > 0}>
          <div class="reactions">
            <For each={ev().reactions}>
              {(r) => (
                <button
                  class="reaction"
                  classList={{ mine: r.mine }}
                  title={r.senders.join(", ")}
                  onClick={() => props.actions.onReact(ev(), r.key)}
                >
                  {r.key} <span class="small">{r.count}</span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <div class="message-actions" classList={{ open: reacting() }}>
          <Show when={canReact()}>
            <Show
              when={reacting()}
              fallback={
                <button title="React" onClick={() => setReacting(true)}>
                  🙂
                </button>
              }
            >
              <For each={QUICK_REACTIONS}>
                {(key) => (
                  <button
                    onClick={() => {
                      setReacting(false);
                      props.actions.onReact(ev(), key);
                    }}
                  >
                    {key}
                  </button>
                )}
              </For>
              <button title="Close" onClick={() => setReacting(false)}>
                ✕
              </button>
            </Show>
          </Show>
          <Show when={!reacting()}>
            <Show when={ev().can_reply}>
              <button title="Reply" onClick={() => props.actions.onReply(ev())}>
                ↩
              </button>
            </Show>
            <Show when={ev().can_edit}>
              <button title="Edit" onClick={() => props.actions.onEdit(ev())}>
                ✎
              </button>
            </Show>
            <Show when={canDelete()}>
              <button title="Delete" onClick={() => props.actions.onDelete(ev())}>
                🗑
              </button>
            </Show>
          </Show>
        </div>
      </article>
    </Show>
  );
}
