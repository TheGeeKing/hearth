import { createEffect, Match, Show, Switch } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { closeDialog, openedDialog } from "./lib/dialogs";
import RoomSettingsDialog from "./RoomSettingsDialog";
import { InviteUserDialog } from "./rooms/InvitePeople";
import { LeaveRoomDialog } from "./rooms/Leave";

/** Mount once: draws the window opened by `openDialog`. */
export default function RoomDialogs(props: {
  rooms: RoomSummary[];
  ownUserId: string;
  onOpenRoom: (roomId: string) => void;
  onLeft: (roomId: string) => void;
}) {
  const room = () => {
    const id = openedDialog()?.roomId;
    return id === undefined ? undefined : props.rooms.find((r) => r.room_id === id);
  };
  // The room went away meanwhile, as when left from another device: the window
  // goes too, and must not come back if the room does.
  createEffect(
    () => openedDialog() !== null && !room(),
    (gone) => {
      // Later: an effect can't write what it was run by.
      if (gone) queueMicrotask(closeDialog);
    },
  );
  return (
    <Show when={openedDialog()} keyed>
      {(dialog) => (
        <Show when={room()}>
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
              <Match when={dialog.kind === "leave"}>
                <LeaveRoomDialog
                  room={room()}
                  onClose={closeDialog}
                  onLeft={() => {
                    closeDialog();
                    props.onLeft(dialog.roomId);
                  }}
                />
              </Match>
            </Switch>
          )}
        </Show>
      )}
    </Show>
  );
}
