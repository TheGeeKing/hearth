import { createMemo, createSignal, Loading, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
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
export function fetchPreview(url: string) {
  let p = cache.get(url);
  if (!p) {
    p = linkPreview(url).catch(() => null);
    cache.set(url, p);
  }
  return p;
}

/** Forget fetched previews: they came through the previous account's homeserver. */
export const clearPreviewCache = () => {
  cache.clear();
  setBroken(new Set<string>());
};

/**
 * The preview image as a picture that plays, when it is a GIF. Not for WebP:
 * sites use it for ordinary photos too, unless the link itself says `.gif`.
 */
export function gifOf(url: string, p: LinkPreview): Media | null {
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

/** Largest preview image, in CSS pixels and rem (see `.link-preview-image`). */
const PREVIEW_IMAGE = { px: 400, rem: 16 };

/** Room for the image before it loads, so the messages do not move when it does. */
function imageSpace(p: LinkPreview) {
  const { image_width: w, image_height: h } = p;
  if (!w || !h) return undefined;
  const width = Math.min(w, PREVIEW_IMAGE.px, (PREVIEW_IMAGE.px * w) / h);
  return { width: `min(100%, ${width}px, ${(PREVIEW_IMAGE.rem * w) / h}rem)`, "aspect-ratio": `${w} / ${h}` };
}

/** GIFs whose picture did not load, by address: their link must stay readable. */
const [broken, setBroken] = createSignal<ReadonlySet<string>>(new Set());

/** The preview is only a GIF: no title or text of a page around it. */
const isBareGif = (url: string, p: LinkPreview) =>
  !p.site && !p.title && !p.description && !!gifOf(url, p);

/**
 * The text of a message that is nothing but the link `url`: `children`, or
 * `instead` while the link shows as a GIF below. Hiding the GIF brings it back.
 */
export function LinkText(props: { url: string; eventKey: string; instead?: JSX.Element; children: JSX.Element }) {
  const shown = () => !dismissed().has(`${props.eventKey}\n${props.url}`) && !broken().has(props.url);
  const preview = createMemo(() => (shown() ? fetchPreview(props.url) : undefined));
  const asGif = () => {
    const p = preview();
    return !!p && isBareGif(props.url, p);
  };
  return (
    <Loading fallback={props.children}>
      <Show when={asGif()} fallback={props.children}>
        {props.instead}
      </Show>
    </Loading>
  );
}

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
        <div class={["link-preview", { bare: isBareGif(props.url, p()) }]} data-link={props.url}>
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
                    src={mediaUrl(img(), { thumb: PREVIEW_IMAGE.px })}
                    style={imageSpace(p())}
                    alt=""
                    loading="lazy"
                  />
                }
              >
                {(gif) => (
                  <Picture
                    media={gif()}
                    onOpen={props.onOpenImage}
                    onError={() => setBroken((all) => new Set(all).add(props.url))}
                    favourite={{ kind: "link", url: props.url }}
                  />
                )}
              </Show>
            )}
          </Show>
        </div>
      )}
    </Show>
    </Loading>
  );
}
