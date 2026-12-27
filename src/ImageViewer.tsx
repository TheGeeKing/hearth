// A picture over the whole window, with arrows to the ones sent before and after it.
import { createSignal, onCleanup, Show } from "solid-js";
import { isAnimatable, mediaUrl, openMedia, saveMedia, type Media, type TimelineItem } from "./lib/api";
import { isMobile } from "./lib/platform";
import { useAction, useEscape } from "./ui";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons";

/** A picture of a list of messages; `id` is its timeline item's. */
export type Viewable = { id: string; media: Media };

/** Where a picture was opened from: what the arrows go through. */
export type Gallery = {
  /** The pictures loaded now, oldest first. */
  images: () => Viewable[];
  /** Load history until a picture shows up before the first one. Null when there is none left. */
  older?: () => (() => Promise<unknown>) | null;
};

export type Viewing = { media: Media; id?: string; gallery?: Gallery };

export const imagesIn = (items: TimelineItem[]): Viewable[] =>
  items.flatMap((i) =>
    i.type === "event" && i.content.kind === "image" && i.content.media ? [{ id: i.id, media: i.content.media }] : [],
  );

export default function ImageViewer(props: {
  viewing: Viewing;
  onShow: (image: Viewable) => void;
  onClose: () => void;
}) {
  const { busy, error, setError, run } = useAction();
  useEscape(() => props.onClose());
  let box!: HTMLDivElement;
  let gone = false;
  onCleanup(() => (gone = true));
  const media = () => props.viewing.media;
  // Fitted to the window by default: a 4K picture is shrunk before it is
  // decoded. Clicking shows it at full size; animated pictures always do.
  const [full, setFull] = createSignal(false);
  const animated = () => isAnimatable(media().mime);
  const src = () =>
    animated() || full()
      ? mediaUrl(media().src, { mime: media().mime })
      : mediaUrl(media().src, {
          thumb: Math.max(window.innerWidth, window.innerHeight),
          mime: media().mime,
        });

  // --- The pictures before and after -----------------------------------------
  const [loading, setLoading] = createSignal(false);
  const images = () => props.viewing.gallery?.images() ?? [];
  const index = () => images().findIndex((i) => i.id === props.viewing.id);
  const older = () => (index() === 0 && props.viewing.gallery?.older?.()) || null;
  const hasPrevious = () => index() > 0 || !!older();
  const hasNext = () => index() >= 0 && index() < images().length - 1;

  async function step(by: -1 | 1) {
    // An arrow that gets disabled would keep the keyboard to itself.
    box.focus();
    if (loading()) return;
    const from = props.viewing.id;
    const load = by < 0 ? older() : null;
    if (load) {
      setLoading(true);
      setError("");
      try {
        await load();
      } catch (e) {
        if (!gone) setError(String(e));
        return;
      } finally {
        if (!gone) setLoading(false);
      }
      if (gone || props.viewing.id !== from) return;
    }
    const at = index();
    const to = at < 0 ? undefined : images()[at + by];
    if (!to) return;
    setFull(false);
    setError("");
    props.onShow(to);
  }

  return (
    <div
      class="lightbox"
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
      onKeyDown={(e) => {
        if (isMobile || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        void step(e.key === "ArrowLeft" ? -1 : 1);
      }}
      tabindex={-1}
      ref={(el) => {
        box = el;
        queueMicrotask(() => el.focus());
      }}
    >
      <div
        class="lightbox-stage"
        onClick={(e) => e.target === e.currentTarget && props.onClose()}
      >
        {/* Keyed: the last picture must not stay up while the next one loads. */}
        <Show when={media().src} keyed>
          <img class={{ zoomed: full(), zoomable: !animated() }}
            src={src()}
            alt={media().filename}
            title={animated() ? undefined : full() ? "Click to fit the window" : "Click for full size"}
            onClick={() => !animated() && setFull(!full())}
          />
        </Show>
      </div>
      <Show when={!isMobile && index() >= 0 && (hasPrevious() || hasNext())}>
        <button
          class="lightbox-arrow previous"
          title="Previous image (←)"
          aria-label="Previous image"
          disabled={!hasPrevious() || loading()}
          onClick={() => void step(-1)}
        >
          <ChevronLeftIcon size={28} />
        </button>
        <button
          class="lightbox-arrow next"
          title="Next image (→)"
          aria-label="Next image"
          disabled={!hasNext() || loading()}
          onClick={() => void step(1)}
        >
          <ChevronRightIcon size={28} />
        </button>
      </Show>
      <div class="lightbox-bar">
        <span class="small">{loading() ? "Loading older images…" : media().filename}</span>
        <Show when={error()}>
          <span class="error small">{error()}</span>
        </Show>
        <button
          disabled={busy()}
          title="Open with your default app (a browser or photo viewer)"
          onClick={() => run(() => openMedia(media().src, media().filename))}
        >
          Open externally
        </button>
        <button
          disabled={busy()}
          onClick={() => run(() => saveMedia(media().src, media().filename))}
        >
          {busy() ? "Working…" : "Save"}
        </button>
        <button onClick={() => props.onClose()}>Close</button>
      </div>
    </div>
  );
}
