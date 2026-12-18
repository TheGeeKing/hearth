// Encryption, who can join, and who can read what was said. Nothing here opens
// a room as a side effect: each change is one explicit choice, sent alone.
import { createMemo, createSignal, For, Show } from "solid-js";
import { encryptRoom, setRoomHistory, setRoomJoinRule, type JoinRule, type RoomHistory } from "../lib/api";
import { roomName } from "../lib/people";
import { Async, useAction } from "../ui";
import { Choices, Confirm, ErrorLine, Section, type Choice, type Question } from "./parts";
import type { RoomSettingsState, SpacesDraft } from "./state";

/** The two restricted rules are one choice, with "ask to join" as an extra. */
type Way = "invite" | "spaces" | "knock" | "public" | "other";

const NOT_ALLOWED = "You don't have permission to change this.";

const sameSpaces = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

type Props = { s: RoomSettingsState; ask: (question: Question) => void };

function JoinSection(props: Props) {
  const { busy, error, run } = useAction();
  const join = () => props.s.access().join;
  const offers = (rule: JoinRule) => join().options.includes(rule);
  const restricted = () => join().rule === "restricted" || join().rule === "knock_restricted";
  const current = (): Way => (restricted() ? "spaces" : (join().rule as Way));

  /** Shown while the change is on its way. */
  const [picked, setPicked] = createSignal<Way | null>(null);
  const shown = (): Way => picked() ?? (props.s.spaces() ? "spaces" : current());

  const options = createMemo(() => {
    const possible: Record<Way, boolean> = {
      other: false,
      invite: true,
      spaces: offers("restricted"),
      knock: offers("knock"),
      public: true,
    };
    const all: Choice<Way>[] = [
      {
        value: "other",
        label: "A rule Hearth doesn't know",
        description: `Set with another app (“${join().other_name}”). It stays as it is until you choose something else.`,
      },
      { value: "invite", label: "Invited people only" },
      {
        value: "spaces",
        label: "Members of the spaces you choose",
        description: "They can join without an invitation. So can people you invite.",
      },
      {
        value: "knock",
        label: "People who ask",
        description: "Anyone can ask to join. Someone who may invite people says yes or no.",
      },
      { value: "public", label: "Anyone", description: `Whoever finds the ${props.s.noun()} can join, without asking.` },
    ];
    // What is in place always shows, even where it can't be chosen.
    return all.filter((o) => possible[o.value] || o.value === current());
  });

  /** What choosing another rule would throw away. */
  const lost = () => {
    if (join().rule === "other") return "The rule set with another app will be replaced. Hearth can't put it back.";
    if (join().other_conditions > 0)
      return "People can also join in ways Hearth doesn't know, set with another app. Those will be removed, and Hearth can't put them back.";
    return null;
  };

  /** Sends one rule. When it is refused, shows what the room really has. */
  async function apply(rule: JoinRule, spaces: string[] = []) {
    try {
      props.s.patchAccess({ join: await setRoomJoinRule(props.s.id, rule, spaces, join().seen) });
      props.s.setSpaces(null);
    } catch (e) {
      await props.s.reloadAccess().catch(() => {});
      throw e;
    }
  }

  async function send(way: Way, rule: JoinRule, spaces?: string[]) {
    const losing = way === current() ? null : lost();
    if (losing) {
      props.ask({
        title: "Replace who can join?",
        text: [losing],
        confirm: "Replace",
        action: () => apply(rule, spaces),
      });
      return;
    }
    setPicked(way);
    await run(() => apply(rule, spaces));
    setPicked(null);
  }

  function askPublic() {
    const { history, encryption } = props.s.access();
    const text = [];
    if (props.s.isSpace()) {
      text.push(
        "Anyone who finds this space can join it without an invitation, and see the rooms it lists.",
        "Rooms that let members of this space in will be open to them too.",
      );
    } else {
      text.push(
        history === "joined" || history === "invited"
          ? "Anyone who finds this room can join it without an invitation, and read what is said from then on."
          : "Anyone who finds this room can join it without an invitation, and read what was said before they came.",
      );
      if (encryption === "on") text.push("The room is encrypted, but that doesn't keep out people who can simply join.");
    }
    const losing = lost();
    if (losing) text.push(losing);
    props.ask({
      title: `Let anyone join this ${props.s.noun()}?`,
      text,
      confirm: "Let anyone join",
      action: () => apply("public"),
    });
  }

  function pick(way: Way) {
    if (busy() || way === "other") return;
    if (way === current()) props.s.setSpaces(null);
    else if (way === "spaces") {
      if (!props.s.spaces()) props.s.setSpaces({ spaces: [], ask: false });
    } else if (way === "public") askPublic();
    else send(way, way);
  }

  const saved = (): SpacesDraft => ({
    spaces: restricted() ? join().spaces : [],
    ask: join().rule === "knock_restricted",
  });
  const draft = () => props.s.spaces() ?? saved();
  const edit = (change: Partial<SpacesDraft>) => {
    const next = { ...draft(), ...change };
    const before = saved();
    const same = restricted() && sameSpaces(next.spaces, before.spaces) && next.ask === before.ask;
    props.s.setSpaces(same ? null : next);
  };
  const tick = (id: string, on: boolean) =>
    edit({ spaces: [...draft().spaces.filter((space) => space !== id), ...(on ? [id] : [])] });

  /** Our spaces, those this room is in first, then any other that already lets people in. */
  const candidates = createMemo(() => {
    const rooms = props.s.rooms();
    const ours = rooms.filter((r) => r.is_space && !r.is_invite && !r.is_knocked && r.room_id !== props.s.id);
    const holds = (r: (typeof ours)[number]) => r.children.includes(props.s.id);
    const list = [...ours.filter(holds), ...ours.filter((r) => !holds(r))].map((r) => ({
      id: r.room_id,
      name: roomName(r),
    }));
    for (const id of saved().spaces) {
      if (list.some((c) => c.id === id)) continue;
      const known = rooms.find((r) => r.room_id === id);
      list.push({ id, name: known ? roomName(known) : `A space or room you aren't in (${id})` });
    }
    return list;
  });

  const keepsUnknown = () => restricted() && join().other_conditions > 0;
  const nobody = () => draft().spaces.length === 0 && !keepsUnknown();
  const locked = () => !props.s.access().can_edit_join_rule;

  return (
    <Section title="Who can join" intro={locked() ? NOT_ALLOWED : undefined}>
      <Choices
        label="Who can join"
        value={shown()}
        options={options()}
        disabled={locked() || busy()}
        onPick={pick}
      />
      <Show when={shown() === "spaces"}>
        <fieldset class="space-choices" disabled={locked() || busy()}>
          <legend>Spaces whose members can join</legend>
          <For
            each={candidates()}
            keyed={(c) => c.id}
            fallback={<p class="muted small">You aren't in any space yet.</p>}
          >
            {(space) => (
              <label>
                <input
                  type="checkbox"
                  checked={draft().spaces.includes(space().id)}
                  onChange={(e) => tick(space().id, e.currentTarget.checked)}
                />
                {space().name}
              </label>
            )}
          </For>
          <Show when={keepsUnknown()}>
            <p class="muted small">
              People can also join in ways Hearth doesn't know, set with another app. Those are kept.
            </p>
          </Show>
          <Show when={offers("knock_restricted") || draft().ask}>
            <label class="ask">
              <input type="checkbox" checked={draft().ask} onChange={(e) => edit({ ask: e.currentTarget.checked })} />
              Everyone else can ask to join
            </label>
          </Show>
          <Show when={props.s.spaces()}>
            <p class="muted small">{nobody() ? "Choose at least one space." : "Not applied yet."}</p>
            <div class="row">
              <button
                type="button"
                class="primary"
                disabled={nobody()}
                onClick={() => send("spaces", draft().ask ? "knock_restricted" : "restricted", draft().spaces)}
              >
                Apply
              </button>
              <button type="button" onClick={() => props.s.setSpaces(null)}>
                Cancel
              </button>
            </div>
          </Show>
        </fieldset>
      </Show>
      <ErrorLine text={error()} />
    </Section>
  );
}

const HISTORY: Choice<RoomHistory | "other">[] = [
  { value: "shared", label: "Members, including what was said before they joined" },
  { value: "invited", label: "Members, from when they were invited" },
  { value: "joined", label: "Members, from when they joined" },
  { value: "world_readable", label: "Anyone, even without joining" },
];

function HistorySection(props: Props) {
  const { busy, error, run } = useAction();
  const [picked, setPicked] = createSignal<RoomHistory | null>(null);
  const history = () => props.s.access().history;
  const locked = () => !props.s.access().can_edit_history;
  const options = () =>
    history() === "other" ? [{ value: "other" as const, label: "Set with another app" }, ...HISTORY] : HISTORY;

  async function apply(value: RoomHistory) {
    await setRoomHistory(props.s.id, value);
    props.s.patchAccess({ history: value });
  }

  async function pick(value: RoomHistory | "other") {
    if (busy() || value === "other" || value === history()) return;
    if (value === "world_readable") {
      const text = ["Everything said from now on can be read without joining, and nobody in the room will notice."];
      if (props.s.access().encryption === "on")
        text.push("Encrypted messages stay unreadable to people who aren't in the room.");
      props.ask({ title: "Let anyone read?", text, confirm: "Let anyone read", action: () => apply(value) });
      return;
    }
    setPicked(value);
    await run(() => apply(value));
    setPicked(null);
  }

  return (
    <Section
      title="Who can read the history"
      intro={locked() ? NOT_ALLOWED : "Counts for messages sent from now on. Earlier ones keep the rule they were sent under."}
    >
      <Choices
        label="Who can read the history"
        value={picked() ?? history()}
        options={options()}
        disabled={locked() || busy()}
        onPick={pick}
      />
      <ErrorLine text={error()} />
    </Section>
  );
}

function EncryptionSection(props: Props) {
  const turnOn = () => {
    const text = [
      "This can't be undone: nobody will be able to turn encryption off again.",
      "New messages will only be readable by people in the room. Those already sent stay as they are. Some bots and bridges may stop working.",
    ];
    if (props.s.access().join.rule === "public")
      text.push("Anyone can join this room, so encryption adds little: whoever joins can read what is said next.");
    props.ask({
      title: "Turn on encryption?",
      text,
      confirm: "Turn on encryption",
      action: async () => {
        await encryptRoom(props.s.id);
        props.s.patchAccess({ encryption: "on" });
      },
    });
  };
  return (
    <Section title="Encryption">
      <Show when={props.s.access().encryption === "on"}>
        <p>Messages are end-to-end encrypted. This can't be turned off.</p>
      </Show>
      <Show when={props.s.access().encryption === "unknown"}>
        <p>Could not check whether messages here are encrypted.</p>
      </Show>
      <Show when={props.s.access().encryption === "off"}>
        <p>Messages are not encrypted: the servers taking part can read them.</p>
        <Show when={props.s.access().can_encrypt} fallback={<p class="muted small">{NOT_ALLOWED}</p>}>
          <button type="button" onClick={turnOn}>
            Turn on encryption…
          </button>
        </Show>
      </Show>
    </Section>
  );
}

export default function Security(props: { s: RoomSettingsState }) {
  const [question, setQuestion] = createSignal<Question | null>(null);
  return (
    <>
      <Async loading={<p class="muted">Loading…</p>} failed="Could not load who can join and read">
        <p class="muted small">What you choose here applies at once, except for the list of spaces.</p>
        <Show when={!props.s.isSpace()}>
          <EncryptionSection s={props.s} ask={setQuestion} />
        </Show>
        <JoinSection s={props.s} ask={setQuestion} />
        <Show when={!props.s.isSpace()}>
          <HistorySection s={props.s} ask={setQuestion} />
        </Show>
      </Async>
      <Show when={question()} keyed>
        {(q) => <Confirm question={q} onClose={() => setQuestion(null)} />}
      </Show>
    </>
  );
}
