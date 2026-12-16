// People asking to join the open room, for those who may let them in.
import { createMemo, createSignal, For, Loading, refresh, Show } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { answerKnock, knockRequests } from "./lib/api";
import { onSettledAsync } from "./lib/lifecycle";
import { userName } from "./lib/people";
import { useAction } from "./ui";

export default function JoinRequests(props: { roomId: string }) {
  const list = createMemo(() => knockRequests(props.roomId).catch(() => null));
  const refetch = () => refresh(list);
  // The backend says when someone asks, or when a request goes away (see knocking.rs).
  // After the window was hidden, one look in case something was missed meanwhile.
  onSettledAsync(async (cleanup) => {
    const unlisten = await listen<string>("knocks-changed", (e) => {
      if (e.payload === props.roomId) refetch();
    });
    cleanup(unlisten);
    const visible = () => !document.hidden && refetch();
    document.addEventListener("visibilitychange", visible);
    cleanup(() => document.removeEventListener("visibilitychange", visible));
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
                    <strong>{userName(r.user_id, r.display_name)}</strong>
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
