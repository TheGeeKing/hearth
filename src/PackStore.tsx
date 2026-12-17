// The pack store: browse sticker/emoji packs collected in public spaces,
// preview them, and add or remove them.
import { createSignal, createStore, For, onSettled, Show } from "solid-js";
import {
  addPack,
  browsePackStore,
  getPackSpaces,
  joinPackSpace,
  searchPackDirectory,
  canThumbnail,
  mediaUrl,
  STICKER_CELL_SIZE,
  previewPack,
  removePack,
  setPackSpaces,
  type PackPreview,
  type StorePack,
  type StoreSection,
} from "./lib/api";
import { avatarColor, initials } from "./lib/format";
import { Async, BackCloses, useAction } from "./ui";

function PackCard(props: {
  pack: StorePack;
  onChanged: (patch: Partial<StorePack>) => void;
  onAddSource: (space: string) => void;
}) {
  const p = () => props.pack;
  const [preview, setPreview] = createSignal<PackPreview | null>(null);
  const [confirmRemove, setConfirmRemove] = createSignal(false);
  const [leave, setLeave] = createSignal(true);
  const { busy, error, setError, run } = useAction();

  async function togglePreview() {
    if (preview()) return setPreview(null);
    const result = await run(() => previewPack(p().room_id));
    if (result) setPreview(result);
  }

  async function add() {
    const done = await run(async () => {
      await addPack(p().room_id, p().via);
      return true;
    });
    if (done) props.onChanged({ enabled: true, joined: true });
  }

  async function remove() {
    const done = await run(async () => {
      await removePack(p().room_id, leave());
      return true;
    });
    if (done) {
      setConfirmRemove(false);
      props.onChanged({ enabled: false, joined: p().joined && !leave() });
    }
  }

  return (
    <div class="store-card">
      <div class="store-card-head">
        <Show
          when={p().avatar}
          fallback={
            <span class="store-avatar" style={{ background: avatarColor(p().room_id) }}>
              {initials(p().name)}
            </span>
          }
        >
          <img class="store-avatar" src={mediaUrl(p().avatar!, { thumb: 48 })} alt="" />
        </Show>
        <div class="store-card-text">
          <strong>{p().name}</strong>
          <span class="muted small">
            {p().alias ?? p().room_id} · {p().members} member{p().members === 1 ? "" : "s"}
          </span>
          <Show when={p().topic}>
            <span class="small store-topic">{p().topic}</span>
          </Show>
        </div>
        <div class="store-card-actions">
          <Show when={!p().is_space && (p().world_readable || p().joined)}>
            <button class="small" disabled={busy()} onClick={togglePreview}>
              {preview() ? "Hide" : "Preview"}
            </button>
          </Show>
          <Show when={p().is_space}>
            <button class="small primary" onClick={() => props.onAddSource(p().alias ?? p().room_id)}>
              Browse its packs
            </button>
          </Show>
          <Show
            when={!p().is_space && p().enabled}
            fallback={
              <Show when={!p().is_space}>
                <button class="small primary" disabled={busy()} onClick={add}>
                  {busy() ? "Adding…" : "Add"}
                </button>
              </Show>
            }
          >
            <button class="small" disabled={busy()} onClick={() => setConfirmRemove(!confirmRemove())}>
              ✓ Added
            </button>
          </Show>
        </div>
      </div>

      <Show when={confirmRemove()}>
        <div class="store-remove">
          <label class="radio small">
            <input type="checkbox" checked={leave()} onChange={(e) => setLeave(e.currentTarget.checked)} />
            <span>Also leave the pack's room</span>
          </label>
          <button class="small danger" disabled={busy()} onClick={remove}>
            {busy() ? "Removing…" : "Remove pack"}
          </button>
        </div>
      </Show>

      <Show when={error()}>
        <p class="error small" onClick={() => setError("")}>
          {error()}
        </p>
      </Show>

      <Show when={preview()}>
        {(pv) => (
          <div class="store-preview">
            <p class="muted small">
              {pv().packs.join(", ")} · {pv().total} image{pv().total === 1 ? "" : "s"}
            </p>
            <div class="sticker-grid">
              <For each={pv().images}>
                {(img) => (
                  <div class="sticker-cell" title={img.body}>
                    <img
                      src={mediaUrl(img.src, { thumb: canThumbnail(img.mime) && STICKER_CELL_SIZE, mime: img.mime })}
                      alt={img.body}
                      loading="lazy"
                    />
                  </div>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}

function JoinSpace(props: { space: string; onJoined: () => void }) {
  const { busy, error, run } = useAction();
  async function join() {
    const done = await run(async () => {
      await joinPackSpace(props.space);
      return true;
    });
    if (done) props.onJoined();
  }
  return (
    <div class="store-card store-join">
      <p class="small">
        Your server only lists the packs of a space to its members. Joining the space doesn't
        join any pack, and it stays out of your room list.
      </p>
      <button class="small primary" disabled={busy()} onClick={join}>
        {busy() ? "Joining…" : "Join to browse"}
      </button>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </div>
  );
}

function SpacesEditor(props: { onSaved: () => void }) {
  // Fetched, and replaced by what a save answers.
  const [spaces, setSpaces] = createSignal(getPackSpaces);
  const [draft, setDraft] = createSignal("");
  const { busy, error, run } = useAction();

  async function save(next: string[]) {
    const saved = await run(() => setPackSpaces(next));
    if (saved) {
      setSpaces(saved);
      setDraft("");
      props.onSaved();
    }
  }

  return (
    <div class="store-spaces">
      <p class="muted small">
        Packs are listed from these spaces. Add any public space that gathers pack rooms.
      </p>
      <Async failed="Could not load the spaces">
      <For each={spaces()}>
        {(space) => (
          <div class="store-space-row">
            <span>{space}</span>
            <button
              class="link small"
              disabled={busy()}
              onClick={() => save(spaces().filter((s) => s !== space))}
            >
              Remove
            </button>
          </div>
        )}
      </For>
      </Async>
      <form
        class="row-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft().trim()) save([...spaces(), draft().trim()]);
        }}
      >
        <input
          placeholder="#space:server"
          value={draft()}
          onInput={(e) => setDraft(e.currentTarget.value)}
        />
        <button type="submit" disabled={busy() || !draft().trim()}>
          Add space
        </button>
      </form>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </div>
  );
}

export default function PackStore(props: { onClose: () => void }) {
  const [sections, setSections] = createStore<StoreSection[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [addedOnly, setAddedOnly] = createSignal(false);
  const [editingSpaces, setEditingSpaces] = createSignal(false);
  const [directory, setDirectory] = createStore<StoreSection>({
    space: "",
    name: "Room directory",
    error: null,
    needs_join: false,
    packs: [],
  });
  const [searchingDirectory, setSearchingDirectory] = createSignal(true);
  let directoryTimer: number | undefined;
  let directoryRequest = 0;

  async function searchDirectory(q: string) {
    const id = ++directoryRequest;
    setSearchingDirectory(true);
    try {
      const result = await searchPackDirectory(q);
      if (id === directoryRequest)
        setDirectory((d) => {
          Object.assign(d, result);
        });
    } catch (e) {
      if (id === directoryRequest)
        setDirectory((d) => {
          Object.assign(d, { error: String(e), packs: [] });
        });
    } finally {
      if (id === directoryRequest) setSearchingDirectory(false);
    }
  }
  onSettled(() => void searchDirectory(""));

  function onQuery(value: string) {
    setQuery(value);
    clearTimeout(directoryTimer);
    directoryTimer = window.setTimeout(() => searchDirectory(value), 600);
  }

  async function addSource(space: string) {
    try {
      const current = await getPackSpaces();
      if (!current.includes(space)) await setPackSpaces([...current, space]);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  async function load() {
    setLoading(true);
    setError("");
    try {
      const all = await browsePackStore();
      setSections(() => all);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }
  onSettled(() => void load());

  function matches(p: StorePack) {
    if (addedOnly() && !p.enabled) return false;
    const words = query().toLowerCase().split(/\s+/).filter(Boolean);
    const text = `${p.name} ${p.topic ?? ""} ${p.alias ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  }

  function patch(roomId: string, change: Partial<StorePack>) {
    // The same room can be listed in several places.
    const update = (packs: StorePack[]) => {
      for (const p of packs) if (p.room_id === roomId) Object.assign(p, change);
    };
    setSections((all) => {
      all.forEach((section) => update(section.packs));
    });
    setDirectory((d) => {
      update(d.packs);
    });
  }

  return (
    <div
      class="modal-backdrop"
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
      onKeyDown={(e) => e.key === "Escape" && props.onClose()}
    >
      <BackCloses onClose={() => props.onClose()} />
      <div class="modal store" role="dialog" aria-modal="true" aria-label="Sticker packs">
        <header class="store-header">
          <h2>Sticker &amp; emoji packs</h2>
          <button class="link small" onClick={() => setEditingSpaces(!editingSpaces())}>
            {editingSpaces() ? "Done" : "Sources"}
          </button>
          <button onClick={() => props.onClose()}>Close</button>
        </header>

        <Show when={editingSpaces()}>
          <SpacesEditor onSaved={load} />
        </Show>

        <div class="store-filters">
          <input
            type="search"
            placeholder="Search packs"
            value={query()}
            onInput={(e) => onQuery(e.currentTarget.value)}
            ref={(el) => queueMicrotask(() => el.focus())}
          />
          <label class="radio small">
            <input type="checkbox" checked={addedOnly()} onChange={(e) => setAddedOnly(e.currentTarget.checked)} />
            <span>Added only</span>
          </label>
        </div>

        <div class="store-list">
          <Show when={!loading()} fallback={<p class="muted center">Loading packs…</p>}>
            <Show when={error()}>
              <p class="error">{error()}</p>
            </Show>
            <For each={sections}>
              {(section) => (
                <section>
                  <h3>
                    {section.name} <span class="muted small">{section.space}</span>
                  </h3>
                  <Show when={section.error}>
                    <p class="error small">{section.error}</p>
                  </Show>
                  <Show when={section.needs_join}>
                    <JoinSpace space={section.space} onJoined={load} />
                  </Show>
                  <For
                    each={section.packs.filter(matches)}
                    fallback={
                      <Show when={!section.error && !section.needs_join}>
                        <p class="muted small">No matching packs.</p>
                      </Show>
                    }
                  >
                    {(pack) => (
                      <PackCard pack={pack} onChanged={(c) => patch(pack.room_id, c)}
                        onAddSource={addSource} />
                    )}
                  </For>
                </section>
              )}
            </For>
          </Show>
          <section>
            <h3>
              Room directory{" "}
              <span class="muted small">
                {query().trim() ? `“${query().trim()}”` : "sticker, emote, emoji"} on your server
                and matrix.org
              </span>
            </h3>
            <Show when={directory.error}>
              <p class="error small">{directory.error}</p>
            </Show>
            <Show
              when={!searchingDirectory()}
              fallback={<p class="muted small">Searching the directory…</p>}
            >
              <For
                each={directory.packs.filter((p) => !addedOnly() || p.enabled)}
                fallback={<p class="muted small">Nothing found.</p>}
              >
                {(pack) => (
                  <PackCard
                    pack={pack}
                    onChanged={(c) => patch(pack.room_id, c)}
                    onAddSource={addSource}
                  />
                )}
              </For>
            </Show>
            <p class="muted small">
              The directory lists rooms by name: some may not hold a pack. Adding one that doesn't
              is undone automatically.
            </p>
          </section>
        </div>
        <p class="muted small store-note">
          Adding a pack joins its room and turns it on in all your rooms, in this app and in
          other apps that support packs.
        </p>
      </div>
    </div>
  );
}
