// Choosing people: one box to search in, with the people chosen in it, over a
// list of who it could be. It knows nothing of what they are chosen for.
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { UserAvatar } from "./Avatar";
import { CheckIcon, CloseIcon } from "./icons";
import { knownPeople, searchPeople, type FoundPerson, type RoomSummary } from "./lib/api";
import { completeUserId, matchesPerson, parseUserId, recentPeople, splitUserIds } from "./lib/findPeople";
import { onSettledAsync } from "./lib/lifecycle";
import { aliasOf, userName } from "./lib/people";
import "./styles/people-picker.css";

/** People shown in each of the local sections. */
const SHOWN = 8;
const DIRECTORY_DELAY_MS = 300;
const DIRECTORY_MIN_CHARS = 2;

const personName = (p: FoundPerson) => userName(p.user_id, p.display_name);
const onlyId = (user_id: string): FoundPerson => ({ user_id, display_name: null, avatar: null });

/** What is chosen in a picker. Whoever shows the picker keeps it. */
export type PickedPeople = ReturnType<typeof createPickedPeople>;

/** `unavailable` says why someone can't be chosen: "Already invited". */
export function createPickedPeople(options: {
  ownUserId: () => string;
  unavailable?: (userId: string) => string | undefined;
  /** What the search box starts with. */
  initialText?: string;
}) {
  const [people, setPeople] = createSignal<FoundPerson[]>([]);
  const [text, setText] = createSignal(options.initialText ?? "");
  const refusal = (userId: string) =>
    userId === options.ownUserId() ? "That's you" : options.unavailable?.(userId);
  const isPicked = (userId: string) => people().some((p) => p.user_id === userId);
  return {
    ownUserId: options.ownUserId,
    people,
    setPeople,
    /** What is in the search box. */
    text,
    setText,
    refusal,
    isPicked,
    /** Those chosen, and the one whose full ID is still in the box. */
    all: (): FoundPerson[] => {
      const id = parseUserId(text());
      return !id || isPicked(id) || refusal(id) ? people() : [...people(), onlyId(id)];
    },
  };
}

type Section = { title: string; people: FoundPerson[] };
type Directory = { query: string; people: FoundPerson[]; limited: boolean; error: string };

export default function PeoplePicker(props: {
  picked: PickedPeople;
  /** Where the recent conversations come from. */
  rooms: readonly RoomSummary[];
  /** The choice can't change for now. The keyboard stays in the box. */
  busy?: boolean;
  /** Ctrl+Enter. */
  onSubmit: () => void;
}) {
  const uid = createUniqueId();
  const optionId = (userId: string) => `${uid}-${userId}`;
  let input!: HTMLInputElement;
  let results!: HTMLDivElement;

  const [known, setKnown] = createSignal<FoundPerson[]>([]);
  const [ignored, setIgnored] = createSignal<string[]>([]);
  /** The directory's last answer, maybe to an earlier text. */
  const [answer, setAnswer] = createSignal<Directory | null>(null);
  /** Who the arrows reached, and what was typed then. */
  const [pointed, setPointed] = createSignal<{ userId: string; query: string } | null>(null);
  /** Pasted, but can't be chosen. */
  const [skipped, setSkipped] = createSignal<string[]>([]);

  onSettledAsync(async (_, gone) => {
    try {
      const found = await knownPeople();
      if (gone()) return;
      setKnown(found.people);
      setIgnored(found.ignored);
    } catch (e) {
      // Only suggestions: the recent people and the search still work.
      console.warn("could not load the people we know", e);
    }
  });

  // The button that was used is disabled meanwhile, and would lose the keyboard.
  createEffect(
    () => !!props.busy,
    (busy) => {
      if (busy) input.focus();
    },
  );

  const typed = createMemo(() => props.picked.text().trim());
  /** The directory doesn't know links: whoever one leads to is asked for by ID. */
  const query = createMemo(() => parseUserId(typed()) ?? typed());

  const directory = createMemo(() => (query().length < DIRECTORY_MIN_CHARS ? null : answer()));
  const searching = createMemo(() => query().length >= DIRECTORY_MIN_CHARS && answer()?.query !== query());

  // Ask the server after a short pause; only the answer to the latest text counts.
  createEffect(query, (q) => {
    results.scrollTop = 0;
    if (q.length < DIRECTORY_MIN_CHARS) return;
    let latest = true;
    const timer = setTimeout(async () => {
      let found: Directory;
      try {
        found = { query: q, error: "", ...(await searchPeople(q)) };
      } catch (e) {
        found = { query: q, error: String(e), people: [], limited: false };
      }
      if (latest) setAnswer(found);
    }, DIRECTORY_DELAY_MS);
    return () => {
      latest = false;
      clearTimeout(timer);
    };
  });

  /** A DM is named after the person, unless someone renamed it: their own name is better. */
  const recent = createMemo(() => {
    const byId = new Map(known().map((p) => [p.user_id, p]));
    return recentPeople(props.rooms).map((p) => {
      const person = byId.get(p.user_id);
      return person ? { ...person, avatar: person.avatar ?? p.avatar } : p;
    });
  });

  const exact = createMemo(() => completeUserId(typed(), props.picked.ownUserId()));
  const choosable = (p: FoundPerson) => !props.picked.refusal(p.user_id);

  const sections = createMemo<Section[]>(() => {
    const text = query();
    const local = (p: FoundPerson) =>
      p.user_id !== props.picked.ownUserId() &&
      !ignored().includes(p.user_id) &&
      (!text || matchesPerson(p, text));
    const seen = new Set<string>();
    const section = (title: string, people: FoundPerson[]): Section => ({
      title,
      people: people.filter((p) => !seen.has(p.user_id) && seen.add(p.user_id)),
    });
    const recents = section("Recent", recent().filter(local).slice(0, SHOWN));
    // Suggestions are for choosing: only a search shows those who can't be.
    const others = known().filter((p) => !seen.has(p.user_id) && local(p) && (!!text || choosable(p)));
    // Until the new answer is there, what still matches of the last one stays.
    const found = (directory()?.people ?? []).filter((p) => !searching() || matchesPerson(p, text));
    const id = exact();
    return [
      recents,
      section("People you share rooms with", others.slice(0, SHOWN)),
      section("From your server's directory", found),
      section("By Matrix ID", id ? [onlyId(id)] : []),
    ].filter((s) => s.people.length > 0);
  });

  const options = createMemo(() => sections().flatMap((s) => s.people));
  /** What Enter takes: the one pointed at, else the best match for what is typed. */
  const active = createMemo<FoundPerson | undefined>(() => {
    const all = options();
    const byId = (id: string | null) => all.find((p) => p.user_id === id);
    const there = pointed()?.query === query() ? byId(pointed()!.userId) : undefined;
    if (there || !typed()) return there;
    return byId(exact()) ?? all.find((p) => choosable(p) && !props.picked.isPicked(p.user_id)) ?? all[0];
  });

  const drop = (userId: string) => props.picked.setPeople((all) => all.filter((p) => p.user_id !== userId));

  function toggle(person: FoundPerson) {
    if (props.busy) return;
    if (props.picked.isPicked(person.user_id)) drop(person.user_id);
    else if (choosable(person)) props.picked.setPeople((all) => [...all, person]);
    else return;
    setSkipped([]);
    props.picked.setText("");
  }

  function remove(userId: string) {
    if (props.busy) return;
    drop(userId);
    input.focus();
  }

  function move(step: number) {
    const all = options();
    if (all.length === 0) return;
    const at = all.findIndex((p) => p.user_id === active()?.user_id);
    const next = at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length;
    setPointed({ userId: all[next].user_id, query: query() });
    document.getElementById(optionId(all[next].user_id))?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    // These keys first belong to an input method that is composing.
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        props.onSubmit();
        return;
      }
      const person = active();
      if (!person) return;
      // Typing someone's name again doesn't take them away.
      if (typed() && props.picked.isPicked(person.user_id)) props.picked.setText("");
      else toggle(person);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Backspace" && !props.picked.text() && !props.busy) {
      props.picked.setPeople((all) => all.slice(0, -1));
    }
  }

  function onPaste(e: ClipboardEvent) {
    if (props.busy) return;
    const { ids, rest } = splitUserIds(e.clipboardData?.getData("text/plain") ?? "");
    // A single one goes in the box, as any text: the list then shows who it is.
    if (ids.length < 2) return;
    e.preventDefault();
    const everyone = [...known(), ...recent(), ...(directory()?.people ?? [])];
    const people = ids.map((id) => everyone.find((p) => p.user_id === id) ?? onlyId(id));
    props.picked.setPeople((all) => [
      ...all,
      ...people.filter((p) => choosable(p) && !all.some((a) => a.user_id === p.user_id)),
    ]);
    setSkipped(
      people.filter((p) => !choosable(p)).map((p) => `${personName(p)}: ${props.picked.refusal(p.user_id)}`),
    );
    if (rest) props.picked.setText(rest);
  }

  return (
    <div class="people-picker">
      {/* A click beside the chips is meant for the box. */}
      <div class="people-box" onClick={() => input.focus()}>
        <For each={props.picked.people()}>
          {(p) => (
            <span class="person-chip" title={p.user_id}>
              <UserAvatar userId={p.user_id} name={p.display_name} src={p.avatar} size={20} />
              <span class="person-chip-name">{personName(p)}</span>
              <button type="button" aria-label={`Remove ${personName(p)}`} onClick={() => remove(p.user_id)}>
                <CloseIcon size={12} />
              </button>
            </span>
          )}
        </For>
        <input
          ref={input}
          role="combobox"
          aria-label="Search people"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${uid}-list`}
          aria-activedescendant={active() ? optionId(active()!.user_id) : undefined}
          value={props.picked.text()}
          readonly={props.busy}
          onInput={(e) => {
            setSkipped([]);
            props.picked.setText(e.currentTarget.value);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          placeholder={props.picked.people().length > 0 ? "Add more people" : "Name or @name:server.org"}
          autocomplete="off"
          spellcheck="false"
          autofocus
        />
      </div>
      <div class="people-results" ref={results}>
        <div role="listbox" id={`${uid}-list`} aria-label="People" aria-multiselectable="true">
          <For each={sections()} keyed={(s) => s.title}>
            {(section) => (
              <div role="group" aria-label={section().title}>
                <div class="people-section" aria-hidden="true">
                  {section().title}
                </div>
                <For each={section().people} keyed={(p) => p.user_id}>
                  {(p) => {
                    const refusal = () => props.picked.refusal(p().user_id);
                    const isPicked = () => props.picked.isPicked(p().user_id);
                    /** Next to an alias, the name they gave themselves. */
                    const ownName = () => {
                      const name = p().display_name;
                      return aliasOf(p().user_id) && name && name !== personName(p()) ? `${name} · ` : "";
                    };
                    return (
                      <div
                        role="option"
                        id={optionId(p().user_id)}
                        class={["person-row", { active: active()?.user_id === p().user_id, unavailable: !!refusal() }]}
                        aria-selected={isPicked() ? "true" : "false"}
                        aria-disabled={refusal() ? "true" : undefined}
                        // The keyboard stays in the box.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => toggle(p())}
                      >
                        <UserAvatar userId={p().user_id} name={p().display_name} src={p().avatar} size={36} />
                        <span class="person-text">
                          <strong>{personName(p())}</strong>
                          <span class="muted small">
                            {ownName()}
                            {p().user_id}
                          </span>
                        </span>
                        <Show when={refusal()}>
                          <span class="person-reason small">{refusal()}</span>
                        </Show>
                        <Show when={isPicked()}>
                          <span class="person-check">
                            <CheckIcon size={18} />
                          </span>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </div>
            )}
          </For>
        </div>
        <div class="people-status small muted" role="status">
          <Show when={skipped().length > 0}>
            <p>Not added. {skipped().join(" · ")}</p>
          </Show>
          <Show when={searching()}>
            <p>Searching your server's directory…</p>
          </Show>
          <Show when={!searching() && directory()?.error}>
            {(error) => <p>Couldn't search your server's directory, only people you know are shown: {error()}</p>}
          </Show>
          <Show when={!searching() && directory()?.limited}>
            <p>There are more people. Type more of the name to find them.</p>
          </Show>
          <Show when={typed() && !searching() && options().length === 0}>
            <p>Nobody found. Is it someone on another server? Enter their full ID, like @name:server.org.</p>
          </Show>
          <Show when={!typed() && options().length === 0}>
            <p>Search by name, or enter a full ID like @name:server.org.</p>
          </Show>
        </div>
      </div>
    </div>
  );
}
