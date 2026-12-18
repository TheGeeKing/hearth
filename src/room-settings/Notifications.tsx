// What this room notifies us about, and muting it on this device.
import { createSignal, For, Show } from "solid-js";
import { roomPushMode, setRoomPushMode, type PushMode } from "../lib/api";
import { describeMute, isMutedNow, MUTE_CHOICES, muteEnd, muteRoom, unmuteRoom } from "../lib/mute";
import { Async, useAction } from "../ui";
import { Choices, ErrorLine, Section, type Choice } from "./parts";
import type { RoomSettingsState } from "./state";

type Level = PushMode | "default";

const LABELS: Record<PushMode, string> = {
  all: "Every message",
  mentions: "Mentions and keywords",
  mute: "Nothing",
};

function LevelSection(props: { s: RoomSettingsState }) {
  const [mode, setMode] = createSignal(() => roomPushMode(props.s.id));
  /** Shown while the change is on its way. */
  const [picked, setPicked] = createSignal<Level | null>(null);
  const { busy, error, run } = useAction();

  const options = (): Choice<Level>[] => [
    {
      value: "default",
      label: "Same as your account",
      description: mode().custom === null ? `Now: ${LABELS[mode().effective].toLowerCase()}` : undefined,
    },
    { value: "all", label: LABELS.all },
    { value: "mentions", label: LABELS.mentions },
    { value: "mute", label: LABELS.mute },
  ];

  async function pick(level: Level) {
    if (busy()) return;
    setPicked(level);
    await run(async () => {
      setMode(await setRoomPushMode(props.s.id, level === "default" ? null : level));
    });
    setPicked(null);
  }

  return (
    <Section title="Notify me about" intro="Saved in your account, for all your devices. Applies at once.">
      <Async loading={<span class="muted small">Loading…</span>} failed="Could not load the notifications">
        <Choices
          label="Notify me about"
          value={picked() ?? mode().custom ?? "default"}
          options={options()}
          disabled={busy()}
          onPick={pick}
        />
      </Async>
      <ErrorLine text={error()} />
    </Section>
  );
}

export default function Notifications(props: { s: RoomSettingsState }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <Show when={!props.s.isSpace()}>
        <LevelSection s={props.s} />
      </Show>
      <Section
        title="Mute on this device"
        intro={`No desktop notification from ${props.s.isSpace() ? "any room of this space" : "here"}, for as long as you choose.`}
      >
        <div class="settings-row">
          <Show
            when={isMutedNow(props.s.id)}
            fallback={
              <For each={MUTE_CHOICES}>
                {({ label, ms }) => (
                  <button type="button" disabled={busy()} onClick={() => run(() => muteRoom(props.s.id, ms))}>
                    {label}
                  </button>
                )}
              </For>
            }
          >
            <span>Muted {describeMute(muteEnd(props.s.id) ?? 0)}.</span>
            <button type="button" disabled={busy()} onClick={() => run(() => unmuteRoom(props.s.id))}>
              Unmute
            </button>
          </Show>
        </div>
        <ErrorLine text={error()} />
      </Section>
    </>
  );
}
