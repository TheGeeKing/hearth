// The addresses (#name:server) of a room, inside the room settings dialog.
// Changes apply at once; they don't wait for the dialog's Save button.
import { createSignal, For, Show } from "solid-js";
import {
  addRoomAlias,
  removeRoomAlias,
  roomAliases,
  setMainAlias,
  type RoomAliases,
} from "./lib/api";
import { Async, useAction } from "./ui";

export default function RoomAliasesSection(props: { roomId: string }) {
  const [data, setData] = createSignal(() => roomAliases(props.roomId));
  const [name, setName] = createSignal("");
  const { busy, error, run } = useAction();

  const apply = (task: () => Promise<RoomAliases>) =>
    run(async () => {
      setData(await task());
      return true;
    });

  return (
    <div class="profile-field room-aliases">
      <span class="profile-label">Addresses</span>
      <Async loading={<span class="muted small">Loading…</span>} failed="Could not load the addresses">
      <Show when={data()}>
        {(d) => (
          <>
            <Show
              when={d().local.length + d().other.length > 0}
              fallback={<span class="muted small">This room has no address yet.</span>}
            >
              <ul class="alias-list">
                <For each={[...d().local, ...d().other]}>
                  {(alias) => (
                    <li>
                      <code>{alias}</code>
                      <Show when={d().main === alias}>
                        <span class="session-badge ok">Main</span>
                      </Show>
                      <span class="alias-actions">
                        <Show when={d().can_set_main && d().main !== alias}>
                          <button
                            type="button"
                            class="link small"
                            disabled={busy()}
                            onClick={() => apply(() => setMainAlias(props.roomId, alias))}
                          >
                            Make main
                          </button>
                        </Show>
                        <Show when={d().local.includes(alias)}>
                          <button
                            type="button"
                            class="link small danger"
                            disabled={busy()}
                            onClick={() => apply(() => removeRoomAlias(props.roomId, alias))}
                          >
                            Remove
                          </button>
                        </Show>
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <form
              class="row"
              onSubmit={(e) => {
                e.preventDefault();
                if (name().trim()) apply(() => addRoomAlias(props.roomId, name())).then((ok) => ok && setName(""));
              }}
            >
              <input
                placeholder="new-address"
                maxlength={100}
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
              />
              <span class="muted small">:{d().server}</span>
              <button type="submit" disabled={busy() || !name().trim()}>
                Add
              </button>
            </form>
            <span class="muted small">
              People can join with an address. Changes here apply immediately.
            </span>
          </>
        )}
      </Show>
      </Async>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </div>
  );
}
