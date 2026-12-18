// What the open room does for the keyboard. The room view says what it can do
// while it is on screen, so that a shortcut never needs to know how it does it.
export type RoomKeys = {
  /** Open the search of the room, with this text in it if there is some. */
  find: (text?: string) => void;
  /** Mark the room as read. False when it is not the moment: nothing was done. */
  markRead: () => boolean;
};

let current: RoomKeys | null = null;

/** The room on screen takes the keys. Returns how to give them back. */
export function takeRoomKeys(keys: RoomKeys): () => void {
  current = keys;
  return () => {
    // A room opened since has taken them already.
    if (current === keys) current = null;
  };
}

export const roomKeys = () => current;
