// What a link to a room we are not in opens: what the room is, and a way in.
// Mounted once (in Chat); see lib/roomLinks.ts.
import { createSignal, onSettled, Show, untrack } from "solid-js";
import { joinRoom, knockRoom, roomPreview, type RoomPreviewInfo, type RoomSummary } from "./lib/api";
import { RoomAvatar } from "./Avatar";
import { joinTarget, type RoomLink } from "./lib/matrixLink";
import { closeRoomPreview, configureRoomLinks, goToRoom, previewed } from "./lib/roomLinks";
import { Modal, useAction } from "./ui";
import "./styles/messages.css";

export default function RoomPreview(props: {
  rooms: readonly RoomSummary[];
  onOpenRoom: (roomId: string) => void;
  onOpenSpace: (spaceId: string) => void;
}) {
  configureRoomLinks({
    rooms: () => props.rooms,
    open: (roomId, isSpace) => (isSpace ? props.onOpenSpace(roomId) : props.onOpenRoom(roomId)),
  });
  return (
    <Show when={previewed()} keyed>
      {(link) => <PreviewDialog link={link} />}
    </Show>
  );
}

function PreviewDialog(props: { link: RoomLink }) {
  const link = untrack(() => props.link);
  const [info, setInfo] = createSignal<RoomPreviewInfo | null>(null);
  const load = useAction();
  const enter = useAction();
  /** Closed, or replaced by another link, while the homeserver was answering. */
  const gone = () => untrack(previewed) !== link;

  onSettled(() => {
    void load.run(async () => {
      const found = await roomPreview(link.target, link.via);
      if (gone()) return;
      setInfo(found);
      if (found.membership !== "joined") return;
      // An address we didn't know, of a room we are in.
      closeRoomPreview();
      goToRoom(found.room_id, link.eventId, found.is_space);
    });
  });

  async function enterRoom() {
    const asking = asks();
    const isSpace = info()?.is_space;
    const roomId = await enter.run(() => (asking ? knockRoom(joinTarget(link), null) : joinRoom(joinTarget(link))));
    if (!roomId || gone()) return;
    closeRoomPreview();
    goToRoom(roomId, asking ? null : link.eventId, isSpace && !asking);
  }

  const kind = () => (info()?.is_space ? "space" : "room");
  const name = () => info()?.name || link.target;
  const asks = () => info()?.join_rule === "knock" && info()?.membership !== "invited";
  const banned = () => info()?.membership === "banned";
  const asked = () => info()?.membership === "knocked";

  return (
    <Modal title={info() ? name() : "Link to a room"} onClose={closeRoomPreview}>
      <div class="room-preview">
        <Show when={info()}>
          {(i) => (
            <RoomAvatar
              room={{ room_id: i().room_id, name: name(), avatar: i().avatar, dm_user: null, former_user: null } as RoomSummary}
              size={56}
            />
          )}
        </Show>
        <div class="room-preview-text">
          {/* The real address: the sender chose the text of the link, and the room its own name. */}
          <span class="room-preview-target small">{link.target}</span>
          <Show when={info()}>
            {(i) => (
              <span class="muted small">
                {i().members} member{i().members === 1 ? "" : "s"}
                {i().join_rule === "public" ? ` · Public ${kind()}` : ""}
              </span>
            )}
          </Show>
          <Show when={info()?.topic}>{(topic) => <p class="room-preview-topic small">{topic()}</p>}</Show>
        </div>
      </div>
      <Show when={load.busy()}>
        <p class="muted small" role="status">
          Loading the preview…
        </p>
      </Show>
      <Show when={load.error()}>
        <p class="muted small">
          There is no preview of this room: it may be private, or not exist. You can still try to join it.
        </p>
        <p class="error small">{load.error()}</p>
      </Show>
      <Show when={banned()}>
        <p class="error small">You are banned from this {kind()}.</p>
      </Show>
      <Show when={asked()}>
        <p class="muted small">You already asked to join. You'll get an invitation if the people in charge accept.</p>
      </Show>
      <Show when={enter.error()}>
        <p class="error small">{enter.error()}</p>
      </Show>
      <div class="modal-actions">
        <button type="button" class="link" onClick={closeRoomPreview}>
          Cancel
        </button>
        <Show when={!banned() && !asked()}>
          <button type="button" disabled={load.busy() || enter.busy()} onClick={() => void enterRoom()}>
            {enter.busy() ? (asks() ? "Asking…" : "Joining…") : asks() ? "Ask to join" : `Join ${kind()}`}
          </button>
        </Show>
      </div>
    </Modal>
  );
}
