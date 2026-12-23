import { createMemo, createSignal, Loading, Show } from "solid-js";
import { openLink } from "./lib/share";
import { linkPreview, mediaUrl, type LinkPreview, type Media } from "./lib/api";
import { CloseIcon } from "./icons";
import { Picture } from "./Picture";

const DISMISSED_KEY = "dismissedLinkPreviews";

function loadDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

const [dismissed, setDismissed] = createSignal(loadDismissed());

function dismiss(key: string) {
  const next = new Set(dismissed()).add(key);
  setDismissed(next);
  try {
    // Keep the list bounded: the oldest entries go first.
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([...next].slice(-500)));
  } catch {
    // Storage unavailable: the cross lasts until the app closes.
  }
}

// One lookup per URL for the whole session; failures are cached as "no preview".
const cache = new Map<string, Promise<LinkPreview | null>>();
function fetchPreview(url: string) {
  let p = cache.get(url);
  if (!p) {
    p = linkPreview(url).catch(() => null);
    cache.set(url, p);
  }
  return p;
}

/** Forget fetched previews: they came through the previous account's homeserver. */
export const clearPreviewCache = () => cache.clear();

/**
 * The preview image as a picture that plays, when it is a GIF. Not for WebP:
 * sites use it for ordinary photos too, unless the link itself says `.gif`.
 */
function gifOf(url: string, p: LinkPreview): Media | null {
  if (!p.image) return null;
  const path = URL.parse(url)?.pathname ?? "";
  const gifLink = /\.gif$/i.test(path);
  const type = p.image_type?.toLowerCase() ?? null;
  const plays = type === "image/gif" || (gifLink && (type === null || type === "image/webp"));
  if (!plays) return null;
  return {
    src: p.image,
    thumb: null,
    mime: type ?? "image/gif",
    filename: gifLink ? path.slice(path.lastIndexOf("/") + 1) : "preview.gif",
    size: null,
    width: p.image_width,
    height: p.image_height,
  };
}

/** The preview is only a GIF: no title or text of a page around it. */
const isBareGif = (url: string, p: LinkPreview) =>
  !p.site && !p.title && !p.description && !!gifOf(url, p);

/** A card for `url` with a cross to hide it. `eventKey` scopes the dismissal to one message. */
export function LinkPreviewCard(props: {
  url: string;
  eventKey: string;
  onOpenImage?: (media: Media) => void;
}) {
  const key = () => `${props.eventKey}\n${props.url}`;
  // A preview that cannot be fetched is simply not shown.
  const preview = createMemo(() => (dismissed().has(key()) ? undefined : fetchPreview(props.url)));
  return (
    <Loading>
    <Show when={!dismissed().has(key()) && preview()}>
      {(p) => (
        <div class={["link-preview", { bare: isBareGif(props.url, p()) }]}>
          <button
            type="button"
            class="link-preview-close"
            title="Hide preview"
            aria-label="Hide preview"
            onClick={() => dismiss(key())}
          >
            <CloseIcon />
          </button>
          <Show when={p().site}>
            <div class="link-preview-site small muted">{p().site}</div>
          </Show>
          <Show when={p().title}>
            <a
              class="link-preview-title"
              href={props.url}
              onClick={(e) => {
                e.preventDefault();
                openLink(props.url);
              }}
            >
              {p().title}
            </a>
          </Show>
          <Show when={p().description}>
            <div class="link-preview-desc small">{p().description}</div>
          </Show>
          <Show when={p().image}>
            {(img) => (
              <Show
                when={gifOf(props.url, p())}
                fallback={
                  <img
                    class="link-preview-image"
                    src={mediaUrl(img(), { thumb: 400 })}
                    alt=""
                    loading="lazy"
                  />
                }
              >
                {(gif) => <Picture media={gif()} onOpen={props.onOpenImage} />}
              </Show>
            )}
          </Show>
        </div>
      )}
    </Show>
    </Loading>
  );
}
