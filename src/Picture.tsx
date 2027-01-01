// A picture in the timeline: an attachment, a sticker, or a linked GIF.
import { createSignal, Show, untrack } from "solid-js";
import { isAnimatable, mediaUrl, type Media } from "./lib/api";
import type { FavouriteGif } from "./lib/favouriteGifs";
import { imageSize, type Size } from "./lib/imageSize";
import { prefs } from "./lib/prefs";
import { FavouriteStar } from "./FavouriteStar";

const MAX_IMAGE = { width: 360, height: 320 };
/** Largest video in the timeline, in CSS pixels (see `.video`). */
const MAX_VIDEO = { width: 420, height: 320 };
/** Largest sticker in the timeline, in CSS pixels (see `.image-button.sticker img`). */
const STICKER_SIZE = 160;

/** Display size that fits `max` while keeping the aspect ratio. */
function fitSize(media: Size, max = MAX_IMAGE) {
  const scale = Math.min(1, max.width / media.width, max.height / media.height);
  return {
    width: `${Math.round(media.width * scale)}px`,
    height: `${Math.round(media.height * scale)}px`,
  };
}

/** Room for a picture that came without a size, until it has loaded. */
const GUESS = { width: 320, height: 240 };
const STICKER_GUESS = { width: STICKER_SIZE, height: STICKER_SIZE };

/** Room for a video before its poster loads, so the messages do not move when it does. */
export const videoSize = ({ width, height }: Media) =>
  fitSize(width && height ? { width, height } : { width: 420, height: 236 }, MAX_VIDEO);

/**
 * A GIF or animated WebP shows a still frame until it should play (see the
 * "Animated images" setting): a still is small, a playing 4K GIF is not.
 */
export function Picture(props: {
  media: Media;
  sticker?: boolean;
  onOpen?: (m: Media) => void;
  onError?: () => void;
  /** What starring it keeps; without it there is no star. */
  favourite?: FavouriteGif;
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
  const { size, onLoad } = imageSize(() => m().src, m, untrack(() => props.sticker) ? STICKER_GUESS : GUESS);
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
          style={fitSize(size())}
          loading="lazy"
          decoding="async"
          onLoad={onLoad}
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
      <Show when={animatable() && props.favourite}>{(gif) => <FavouriteStar gif={gif()} />}</Show>
    </span>
  );
}
