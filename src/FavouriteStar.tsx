import { StarIcon } from "./icons";
import { isFavouriteGif, toggleFavouriteGif, type FavouriteGif } from "./lib/favouriteGifs";

/** The star in the corner of a GIF: keeps it in the picker's favourites, or takes it out. */
export function FavouriteStar(props: { gif: FavouriteGif }) {
  const on = () => isFavouriteGif(props.gif);
  const label = () => (on() ? "Remove from favourite GIFs" : "Add to favourite GIFs");
  return (
    <button
      type="button"
      class={["gif-star", { on: on() }]}
      title={label()}
      aria-label={label()}
      aria-pressed={on() ? "true" : "false"}
      onClick={(e) => {
        e.stopPropagation();
        toggleFavouriteGif(props.gif);
      }}
    >
      <StarIcon size={16} />
    </button>
  );
}
