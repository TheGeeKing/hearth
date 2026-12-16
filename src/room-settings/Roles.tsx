// The people with a rank, and what each rank may do.
import { createSignal, For, Show } from "solid-js";
import { rankedMembers, setMemberRank, type RankedMember } from "../lib/api";
import { userName } from "../lib/people";
import { UserAvatar } from "../Avatar";
import RoomPermissionsSection from "../RoomPermissions";
import { Async, useAction } from "../ui";
import { Confirm, ErrorLine, Section, type Question } from "./parts";
import type { RoomSettingsState } from "./state";

const ADMIN = 100;
const NAMES: Record<number, string> = { [-1]: "Can't write", 0: "Member", 50: "Moderator", [ADMIN]: "Admin" };
const rankName = (rank: number | null) => (rank === null ? "Creator" : (NAMES[rank] ?? `Rank ${rank}`));
const nameOf = (person: RankedMember) => userName(person.user_id, person.display_name);

function RankedPeople(props: { s: RoomSettingsState }) {
  const [people, setPeople] = createSignal(() => rankedMembers(props.s.id));
  const [question, setQuestion] = createSignal<Question | null>(null);
  const { busy, error, run } = useAction();

  const apply = async (person: RankedMember, rank: number) => {
    setPeople(await setMemberRank(props.s.id, person.user_id, rank));
  };

  function change(person: RankedMember, rank: number) {
    if (rank !== ADMIN) {
      run(() => apply(person, rank));
      return;
    }
    const name = nameOf(person);
    setQuestion({
      title: `Make ${name} an admin?`,
      text: [
        `${name} will be able to change everything here. Unless your own rank is higher, you won't be able to take it back.`,
      ],
      confirm: "Make admin",
      action: () => apply(person, rank),
    });
  }

  return (
    <Section
      title="People with a rank"
      intro="To give someone else a rank, open their profile from the member list. Changes here apply at once."
    >
      <Async loading={<span class="muted small">Loading…</span>} failed="Could not load the people with a rank">
        <For
          each={people()}
          keyed={(p) => p.user_id}
          fallback={<p class="muted small">Nobody has a rank of their own.</p>}
        >
          {(person) => (
            <div class="ranked">
              <UserAvatar userId={person().user_id} name={person().display_name} src={person().avatar} size={32} />
              <span class="ranked-name">
                <strong>{nameOf(person())}</strong>
                <span class="muted small">
                  {person().user_id}
                  {person().is_gone ? ` · not in the ${props.s.noun()}` : ""}
                </span>
              </span>
              <Show
                when={person().assignable_ranks.length > 0}
                fallback={<span class="muted">{rankName(person().rank)}</span>}
              >
                <select
                  aria-label={`Rank of ${nameOf(person())}`}
                  disabled={busy()}
                  onChange={(e) => {
                    // The box shows the rank they have: it follows once that changed.
                    const el = e.currentTarget;
                    const rank = Number(el.value);
                    el.value = String(person().rank);
                    change(person(), rank);
                  }}
                >
                  <For each={[...new Set([...person().assignable_ranks, person().rank ?? 0])].sort((a, b) => b - a)}>
                    {(rank) => (
                      <option value={rank} selected={person().rank === rank}>
                        {rankName(rank)}
                      </option>
                    )}
                  </For>
                </select>
              </Show>
            </div>
          )}
        </For>
      </Async>
      <ErrorLine text={error()} />
      <Show when={question()} keyed>
        {(q) => <Confirm question={q} onClose={() => setQuestion(null)} />}
      </Show>
    </Section>
  );
}

export default function Roles(props: { s: RoomSettingsState }) {
  return (
    <>
      <RankedPeople s={props.s} />
      <RoomPermissionsSection roomId={props.s.id} isSpace={props.s.isSpace()} />
    </>
  );
}
