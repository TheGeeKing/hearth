import { createEffect, createMemo, Match, Show, Switch, untrack } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { closeDialog, openedDialog, type RoomDialog } from "./lib/dialogs";
import RoomSettingsDialog from "./RoomSettingsDialog";
import { InviteUserDialog } from "./rooms/InvitePeople";
import { LeaveRoomDialog } from "./rooms/Leave";
import { NewRoomDialog } from "./rooms/NewRoom";
import { NewSpaceDialog } from "./rooms/NewSpace";
import { AddRoomsDialog } from "./rooms/AddRooms";

/** Creating something needs no room: the space it starts in is only a suggestion. */
const needsRoom = (dialog: RoomDialog) => dialog.kind !== "new-room" && dialog.kind !== "new-space";

/** Mount once: draws the window opened by `openDialog`. */
export default function RoomDialogs(props: {
  rooms: RoomSummary[];
  ownUserId: string;
  onOpenRoom: (roomId: string) => void;
  /** Show the home of a space. */
  onOpenSpace: (spaceId: string) => void;
  onLeft: (roomId: string) => void;
}) {
  const room = () => {
    const id = openedDialog()?.roomId;
    return id === undefined ? undefined : props.rooms.find((r) => r.room_id === id);
  };
  // A space being left goes from the list on its own: its window stays, to say
  // which rooms could not be left. It keeps the space as it was when opened.
  const leaving = createMemo(() => (openedDialog()?.kind === "leave" ? untrack(room) : undefined));
  const staysOpen = () => leaving()?.is_space === true;
  // The room went away meanwhile, as when left from another device: the window
  // goes too, and must not come back if the room does.
  createEffect(
    () => {
      const dialog = openedDialog();
      return dialog !== null && needsRoom(dialog) && !room() && !staysOpen();
    },
    (gone) => {
      // Later: an effect can't write what it was run by.
      if (gone) queueMicrotask(closeDialog);
    },
  );
  return (
    <Show when={openedDialog()} keyed>
      {(dialog) => (
        <Switch>
          <Match when={dialog.kind === "new-room"}>
            <NewRoomDialog
              space={room()}
              video={dialog.kind === "new-room" && dialog.video}
              rooms={props.rooms}
              onClose={closeDialog}
              onOpened={(id) => {
                closeDialog();
                props.onOpenRoom(id);
              }}
            />
          </Match>
          <Match when={dialog.kind === "new-space"}>
            <NewSpaceDialog
              parent={room()}
              rooms={props.rooms}
              onClose={closeDialog}
              onOpened={(id) => {
                closeDialog();
                props.onOpenSpace(id);
              }}
            />
          </Match>
          <Match when={needsRoom(dialog) && (dialog.kind === "leave" && staysOpen() ? leaving() : room())}>
            {(room) => (
              <Switch>
                <Match when={dialog.kind === "invite"}>
                  <InviteUserDialog
                    room={room()}
                    rooms={props.rooms}
                    ownUserId={props.ownUserId}
                    onClose={closeDialog}
                  />
                </Match>
                <Match when={dialog.kind === "settings"}>
                  <RoomSettingsDialog
                    room={room()}
                    rooms={props.rooms}
                    onClose={closeDialog}
                    onUpgraded={(id) => {
                      closeDialog();
                      props.onOpenRoom(id);
                    }}
                  />
                </Match>
                <Match when={dialog.kind === "add-rooms"}>
                  <AddRoomsDialog space={room()} rooms={props.rooms} onClose={closeDialog} />
                </Match>
                <Match when={dialog.kind === "leave"}>
                  <LeaveRoomDialog
                    room={room()}
                    rooms={props.rooms}
                    onClose={closeDialog}
                    onLeft={() => {
                      closeDialog();
                      // Not `room()`: the list may have dropped it by now.
                      if (dialog.roomId) props.onLeft(dialog.roomId);
                    }}
                  />
                </Match>
              </Switch>
            )}
          </Match>
        </Switch>
      )}
    </Show>
  );
}
