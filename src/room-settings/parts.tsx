// The pieces the tabs of the room settings are made of.
import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Modal, useAction } from "../ui";

export function Section(props: { title: string; intro?: string; children: JSX.Element }) {
  return (
    <section class="room-settings-section" aria-label={props.title}>
      <h3>{props.title}</h3>
      <Show when={props.intro}>
        <p class="muted small">{props.intro}</p>
      </Show>
      {props.children}
    </section>
  );
}

export function ErrorLine(props: { text: string }) {
  return (
    <Show when={props.text}>
      <p class="error small" role="alert">
        {props.text}
      </p>
    </Show>
  );
}

export type Choice<T extends string> = { value: T; label: string; description?: string };

/**
 * One of several, applied as soon as it is picked. The arrows only move the
 * focus: with native radio buttons they also pick, and going from "invited"
 * down the list would open the room on the way.
 */
export function Choices<T extends string>(props: {
  label: string;
  value: T;
  options: Choice<T>[];
  /** Nothing can be picked; it stays readable. */
  disabled?: boolean;
  onPick: (value: T) => void;
}) {
  let group!: HTMLDivElement;
  const move = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...group.querySelectorAll<HTMLElement>("[role=radio]")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[(at + step + all.length) % all.length]?.focus();
  };
  return (
    <div class="choices" role="radiogroup" aria-label={props.label} ref={group} onKeyDown={move}>
      <For each={props.options} keyed={(o) => o.value}>
        {(option) => {
          const on = () => props.value === option().value;
          return (
            <button
              type="button"
              class="choice"
              role="radio"
              aria-checked={on() ? "true" : "false"}
              aria-disabled={props.disabled ? "true" : "false"}
              tabindex={on() ? 0 : -1}
              onClick={() => {
                if (!props.disabled) props.onPick(option().value);
              }}
            >
              <span class={["radio", { checked: on() }]} />
              <span class="choice-text">
                {option().label}
                <Show when={option().description}>
                  <span class="muted small">{option().description}</span>
                </Show>
              </span>
            </button>
          );
        }}
      </For>
    </div>
  );
}

export type Question = {
  title: string;
  /** What will happen, a paragraph each. */
  text: string[];
  confirm: string;
  /** Rejects with the reason: the question then stays open and shows it. */
  action: () => Promise<unknown>;
};

/** Asks before something that matters, then does it. */
export function Confirm(props: { question: Question; onClose: () => void }) {
  const { busy, error, run } = useAction();
  const go = async () => {
    const done = await run(async () => {
      await props.question.action();
      return true;
    });
    if (done) props.onClose();
  };
  return (
    <Modal title={props.question.title} onClose={props.onClose}>
      <For each={props.question.text}>{(line) => <p>{line}</p>}</For>
      <ErrorLine text={error()} />
      <div class="modal-actions">
        <button class="link" autofocus onClick={() => props.onClose()} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={go} disabled={busy()}>
          {busy() ? "Working…" : props.question.confirm}
        </button>
      </div>
    </Modal>
  );
}
