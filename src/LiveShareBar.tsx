// Bar above a room where we are sharing our live location.
import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { formatTime } from "./lib/format";
import {
  isUpdating,
  refreshShare,
  resumeShare,
  shareEndsAt,
  shareProblem,
  stopShare,
} from "./lib/liveShare";
import { useAction } from "./ui";

export default function LiveShareBar(props: { roomId: string }) {
  const { busy, error, run } = useAction();
  const [now, setNow] = createSignal(Date.now());
  onSettled(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  });

  createEffect(
    () => props.roomId,
    (roomId) => {
      refreshShare(roomId);
    },
  );

  const endsAt = () => {
    const t = shareEndsAt(props.roomId);
    return t !== undefined && t > now() ? t : undefined;
  };

  return (
    <Show when={endsAt()}>
      {(end) => (
        <div class="banner live-share-bar">
          <span>
            Sharing your live location until {formatTime(end())}.{" "}
            {isUpdating(props.roomId) ? "" : "Paused: Hearth isn't sending your position."}
          </span>
          <span class="banner-actions">
            <Show when={!isUpdating(props.roomId)}>
              <button disabled={busy()} onClick={() => run(() => resumeShare(props.roomId))}>
                Resume
              </button>
            </Show>
            <button class="danger" disabled={busy()} onClick={() => run(() => stopShare(props.roomId))}>
              Stop sharing
            </button>
          </span>
          <Show when={shareProblem(props.roomId) || error()}>
            <span class="error small">{shareProblem(props.roomId) || error()}</span>
          </Show>
        </div>
      )}
    </Show>
  );
}
