// The windows about one room. They can be opened from anywhere, for any room of
// the list, whichever one is on screen. `RoomDialogs` draws them.
import { createSignal } from "solid-js";

export type RoomDialog =
  | {
      kind: "invite" | "leave" | "settings";
      /** A room or a space. */
      roomId: string;
    }
  | {
      /** Put rooms we are in into this space. */
      kind: "add-rooms";
      roomId: string;
    }
  | {
      kind: "new-room" | "new-space";
      /** For "new-room": a video room. */
      video?: boolean;
      /** The space to start in: the new room or space is listed in it. */
      roomId?: string;
    };

const [openedDialog, setOpenedDialog] = createSignal<RoomDialog | null>(null);
export { openedDialog };

/** Open a window about a room, in place of the one that is open. */
export const openDialog = (dialog: RoomDialog) => setOpenedDialog({ ...dialog });

export const closeDialog = () => setOpenedDialog(null);
