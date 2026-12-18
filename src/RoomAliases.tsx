// The addresses (#name:server) of a room, inside the room settings.
// Changes apply at once.
import { createSignal, Errored, For, Loading, Show } from "solid-js";
import {
  addRoomAlias,
  removeRoomAlias,
  roomAliases,
  setMainAlias,
  type JoinAccess,
  type RoomAliases,
} from "./lib/api";
import { Async, useAction } from "./ui";

const APPLIES = "Changes here apply immediately.";

/**
 * What an address lets people do, which depends on who may join: it only gets
 * them in where the room's access lets anyone, or members of a space, in.
 */
export function addressHint(rule: JoinAccess["rule"] | undefined, noun: string): string {
  switch (rule) {
    case "public":
      return `People can join this ${noun} with an address. ${APPLIES}`;
    case "restricted":
      return `Members of the chosen spaces can join with an address. Everyone else also needs an invitation. ${APPLIES}`;
    case "knock":
      return `An address alone does not let people join: they also need an invitation, or can ask to join. ${APPLIES}`;
    case "knock_restricted":
      return `Members of the chosen spaces can join with an address. Everyone else also needs an invitation, or can ask to join. ${APPLIES}`;
    case "invite":
      return `An address alone does not let people join: they also need an invitation. ${APPLIES}`;
    default:
      // Not known (yet), or a rule that is not ours to describe: no claim about joining.
      return APPLIES;
  }
}

/** The line under the addresses. Without the join rule, it only says what it knows. */
function AddressHint(props: { rule?: () => JoinAccess["rule"]; noun: string }) {
  const plain = () => <span class="muted small">{addressHint(undefined, props.noun)}</span>;
  return (
    <Errored fallback={plain}>
      <Loading fallback={plain()}>
        <span class="muted small">{addressHint(props.rule?.(), props.noun)}</span>
      </Loading>
    </Errored>
  );
}

export default function RoomAliasesSection(props: {
  roomId: string;
  noun?: string;
  /** Who may join the room: what an address is worth depends on it. Read where it may still be loading. */
  rule?: () => JoinAccess["rule"];
}) {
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
              fallback={<span class="muted small">This {props.noun ?? "room"} has no address yet.</span>}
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
            <AddressHint rule={props.rule} noun={props.noun ?? "room"} />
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
