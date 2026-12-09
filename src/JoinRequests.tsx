// People asking to join the open room, for those who may let them in.
import { createMemo, createSignal, For, Loading, onSettled, refresh, Show } from "solid-js";
import { answerKnock, knockRequests } from "./lib/api";
import { localpart } from "./lib/people";
import { useAction } from "./ui";

const REFRESH_MS = 30_000;

export default function JoinRequests(props: { roomId: string }) {
  const list = createMemo(() => knockRequests(props.roomId).catch(() => null));
  const refetch = () => refresh(list);
  onSettled(() => {
    const timer = setInterval(() => !document.hidden && refetch(), REFRESH_MS);
    return () => clearInterval(timer);
  });
  const [open, setOpen] = createSignal(false);
  const { busy, error, run } = useAction();

  const answer = (userId: string, accept: boolean, ban = false) =>
    run(async () => {
      await answerKnock(props.roomId, userId, accept, ban);
      await refetch();
      return true;
    });

  return (
    <Loading>
    <Show when={list()?.can_answer && list()!.requests.length > 0}>
      <div class="banner join-requests">
        <span>
          {list()!.requests.length} {list()!.requests.length === 1 ? "person asks" : "people ask"} to join this room.
        </span>
        <button onClick={() => setOpen(!open())}>{open() ? "Hide" : "Review"}</button>
        <Show when={open()}>
          <ul class="join-request-list">
            <For each={list()!.requests}>
              {(r) => (
                <li>
                  <div class="join-request-who">
                    <strong>{r.display_name ?? localpart(r.user_id)}</strong>
                    <span class="muted small"> {r.user_id}</span>
                    <Show when={r.reason}>
                      <div class="small">“{r.reason}”</div>
                    </Show>
                  </div>
                  <span class="banner-actions">
                    <button disabled={busy()} onClick={() => answer(r.user_id, true)}>
                      Let in
                    </button>
                    <button disabled={busy()} onClick={() => answer(r.user_id, false)}>
                      Decline
                    </button>
                    <button class="danger" disabled={busy()} onClick={() => answer(r.user_id, false, true)}>
                      Ban
                    </button>
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={error()}>
          <span class="error small">{error()}</span>
        </Show>
      </div>
    </Show>
    </Loading>
  );
}
