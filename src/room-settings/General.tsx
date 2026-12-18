// Picture, name, topic, addresses, the public list, and leaving.
import { createSignal, Show } from "solid-js";
import { removeRoomAvatar, roomListing, setRoomAvatar, setRoomListing } from "../lib/api";
import { openDialog } from "../lib/dialogs";
import { roomName } from "../lib/people";
import { RoomAvatar } from "../Avatar";
import RoomAliasesSection from "../RoomAliases";
import { Async, Toggle, useAction } from "../ui";
import { ErrorLine, Section } from "./parts";
import type { RoomSettingsState } from "./state";

function Picture(props: { s: RoomSettingsState }) {
  const { busy, error, setError, run } = useAction();
  let picker!: HTMLInputElement;

  async function change(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Pick an image file.");
      return;
    }
    await run(async () => props.s.patch({ avatar: await setRoomAvatar(props.s.id, file) }));
  }

  const remove = () =>
    run(async () => {
      await removeRoomAvatar(props.s.id);
      props.s.patch({ avatar: null });
    });

  return (
    <>
      <div class="room-settings-picture">
        {/* A conversation without a picture shows the other person's. */}
        <RoomAvatar
          room={props.s.room()}
          src={props.s.settings().avatar ?? (props.s.isDm() ? undefined : null)}
          size={72}
        />
        <Show when={props.s.settings().can_edit_avatar}>
          <div class="room-settings-picture-actions">
            <input
              ref={picker}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                change(e.currentTarget.files?.[0]);
                e.currentTarget.value = "";
              }}
            />
            <button type="button" disabled={busy()} onClick={() => picker.click()}>
              Change picture
            </button>
            <Show when={props.s.settings().avatar}>
              <button type="button" class="link" disabled={busy()} onClick={remove}>
                Remove
              </button>
            </Show>
          </div>
        </Show>
      </div>
      <ErrorLine text={error()} />
    </>
  );
}

/** The homeserver's list of public rooms. The server may refuse to say what is in it. */
function Listing(props: { s: RoomSettingsState }) {
  const [listing, setListing] = createSignal(() => roomListing(props.s.id));
  const { busy, error, run } = useAction();
  const change = (listed: boolean) => {
    if (busy()) return;
    run(async () => {
      await setRoomListing(props.s.id, listed);
      setListing({ ...listing(), listed });
    });
  };
  return (
    <Section title="Public list">
      <Async loading={<span class="muted small">Loading…</span>} failed="Could not check the public list">
        <Show
          when={listing().can_edit}
          fallback={
            <p class="muted small">
              This {props.s.noun()} {listing().listed ? "is" : "isn't"} in your homeserver's public list. You don't have
              permission to change this.
            </p>
          }
        >
          <Toggle
            title="Show in the public list"
            description={`Anyone looking through your homeserver's list can find this ${props.s.noun()}, with its name, picture, topic and number of members. It doesn't change who can join. Applies at once.`}
            checked={listing().listed}
            onChange={change}
          />
        </Show>
      </Async>
      <ErrorLine text={error()} />
    </Section>
  );
}

export default function General(props: { s: RoomSettingsState }) {
  const texts = () => props.s.settings();
  const leaveLabel = () => `Leave ${props.s.noun()}`;
  return (
    <>
      <Async loading={<p class="muted">Loading…</p>} failed="Could not load the settings">
        <Picture s={props.s} />
        <label class="profile-field">
          <span class="profile-label">Name</span>
          <input
            value={props.s.name() ?? texts().name}
            maxlength={255}
            placeholder={props.s.isDm() ? roomName(props.s.room()) : ""}
            disabled={!texts().can_edit_name || props.s.saving()}
            onInput={(e) => props.s.setName(e.currentTarget.value === texts().name ? null : e.currentTarget.value)}
          />
        </label>
        <Show when={props.s.isDm() && texts().can_edit_name}>
          <p class="muted small">Everyone in the conversation will see this name.</p>
        </Show>
        <label class="profile-field">
          <span class="profile-label">Topic</span>
          <textarea
            rows={3}
            value={props.s.topic() ?? texts().topic}
            disabled={!texts().can_edit_topic || props.s.saving()}
            onInput={(e) => props.s.setTopic(e.currentTarget.value === texts().topic ? null : e.currentTarget.value)}
          />
        </label>
        <Show when={!texts().can_edit_name && !texts().can_edit_topic && !texts().can_edit_avatar}>
          <p class="muted small">You don't have permission to change these.</p>
        </Show>
      </Async>
      <Show when={!props.s.isDm()}>
        <RoomAliasesSection roomId={props.s.id} noun={props.s.noun()} rule={() => props.s.access().join.rule} />
        <Listing s={props.s} />
      </Show>
      <Section title={leaveLabel()}>
        <button
          type="button"
          class="danger"
          onClick={() => props.s.leaveBy(() => openDialog({ kind: "leave", roomId: props.s.id }))}
        >
          {leaveLabel()}…
        </button>
      </Section>
    </>
  );
}
