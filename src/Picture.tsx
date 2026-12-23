// A picture in the timeline: an attachment, a sticker, or a linked GIF.
import { createSignal, Show } from "solid-js";
import { isAnimatable, mediaUrl, type Media } from "./lib/api";
import { prefs } from "./lib/prefs";

const MAX_IMAGE = { width: 360, height: 320 };
/** Largest sticker in the timeline, in CSS pixels (see `.image-button.sticker img`). */
const STICKER_SIZE = 160;

/** Display size that fits MAX_IMAGE while keeping the aspect ratio. */
function fitSize(media: Media) {
  if (!media.width || !media.height) return undefined;
  const scale = Math.min(
    1,
    MAX_IMAGE.width / media.width,
    MAX_IMAGE.height / media.height,
  );
  return {
    width: `${Math.round(media.width * scale)}px`,
    height: `${Math.round(media.height * scale)}px`,
  };
}

/**
 * A GIF or animated WebP shows a still frame until it should play (see the
 * "Animated images" setting): a still is small, a playing 4K GIF is not.
 */
export function Picture(props: {
  media: Media;
  sticker?: boolean;
  onOpen?: (m: Media) => void;
  onError?: () => void;
}) {
  const m = () => props.media;
  const animatable = () => isAnimatable(m().mime);
  const [active, setActive] = createSignal(false);
  const mode = () => prefs().animatedImages;
  const playing = () => animatable() && (mode() === "always" || active());
  const boxSize = () => (props.sticker ? STICKER_SIZE : true);
  // Server thumbnails don't animate, so playing pictures are loaded in full.
  // Stickers are shown at most STICKER_SIZE px, so they get a smaller one.
  const src = () => {
    if (playing()) return mediaUrl(m().src, { mime: m().mime });
    return m().thumb
      ? mediaUrl(m().thumb!, { mime: "image/jpeg" })
      : mediaUrl(m().src, { thumb: boxSize(), still: animatable(), mime: m().mime });
  };
  return (
    <span
      class="image-wrap"
      onMouseEnter={() => mode() === "hover" && setActive(true)}
      onMouseLeave={() => mode() === "hover" && setActive(false)}
    >
      <button
        class={["image-button", { sticker: !!props.sticker }]}
        onClick={() => props.onOpen?.(m())}
        title={m().filename}
      >
        <img
          src={src()}
          alt={m().filename}
          style={fitSize(m())}
          loading="lazy"
          decoding="async"
          onError={() => props.onError?.()}
        />
      </button>
      <Show when={animatable() && mode() !== "always"}>
        <button
          class={["gif-badge", { playing: playing() }]}
          title={mode() === "click" ? "Play or pause" : "Plays while hovered"}
          onClick={(e) => {
            e.stopPropagation();
            if (mode() === "click") setActive(!active());
          }}
        >
          {mode() === "click" && playing() ? "❚❚" : "GIF"}
        </button>
      </Show>
    </span>
  );
}
