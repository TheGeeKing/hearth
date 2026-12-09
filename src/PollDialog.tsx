import { createSignal, For, Show } from "solid-js";
import { createPoll } from "./lib/api";
import { Modal, useAction } from "./ui";
import { CloseIcon, PlusIcon } from "./icons";

const MAX_ANSWERS = 20;

/** Ask the room a question with a list of answers to choose from. */
export default function PollDialog(props: {
  roomId: string;
  threadId?: string;
  onClose: () => void;
}) {
  const { busy, error, setError, run } = useAction();
  const [question, setQuestion] = createSignal("");
  const [answers, setAnswers] = createSignal(["", ""]);
  const [multiple, setMultiple] = createSignal(false);
  const [disclosed, setDisclosed] = createSignal(true);

  const filled = () => answers().map((a) => a.trim()).filter(Boolean);
  const valid = () => question().trim() !== "" && filled().length >= 2;

  function setAnswer(i: number, value: string) {
    setAnswers(answers().map((a, k) => (k === i ? value : a)));
  }

  async function send() {
    if (!valid()) {
      setError("Write a question and at least two answers.");
      return;
    }
    const done = await run(async () => {
      await createPoll(
        props.roomId,
        question(),
        filled(),
        multiple() ? filled().length : 1,
        disclosed(),
        props.threadId ?? null,
      );
      return true;
    });
    if (done) props.onClose();
  }

  return (
    <Modal title="Create a poll" onClose={props.onClose}>
      <label class="profile-field">
        <span class="profile-label">Question</span>
        <input
          value={question()}
          maxlength={340}
          placeholder="What do you want to ask?"
          ref={(el) => queueMicrotask(() => el.focus())}
          onInput={(e) => setQuestion(e.currentTarget.value)}
        />
      </label>
      <div class="profile-field">
        <span class="profile-label">Answers</span>
        <For each={answers()}>
          {(answer, i) => (
            <div class="poll-answer-input">
              <input
                value={answer}
                maxlength={340}
                placeholder={`Answer ${i() + 1}`}
                onInput={(e) => setAnswer(i(), e.currentTarget.value)}
              />
              <Show when={answers().length > 2}>
                <button
                  type="button"
                  class="icon-button"
                  title="Remove this answer"
                  onClick={() => setAnswers(answers().filter((_, k) => k !== i()))}
                >
                  <CloseIcon size={16} />
                </button>
              </Show>
            </div>
          )}
        </For>
        <Show when={answers().length < MAX_ANSWERS}>
          <button type="button" class="link poll-add" onClick={() => setAnswers([...answers(), ""])}>
            <PlusIcon size={14} /> Add an answer
          </button>
        </Show>
      </div>
      <label class="poll-option">
        <input type="checkbox" checked={multiple()} onChange={(e) => setMultiple(e.currentTarget.checked)} />
        <span>Allow choosing several answers</span>
      </label>
      <label class="poll-option">
        <input
          type="checkbox"
          checked={!disclosed()}
          onChange={(e) => setDisclosed(!e.currentTarget.checked)}
        />
        <span>Hide the results until the poll ends</span>
      </label>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onClose()} disabled={busy()}>
          Cancel
        </button>
        <button onClick={send} disabled={busy() || !valid()}>
          {busy() ? "Sending…" : "Send poll"}
        </button>
      </div>
    </Modal>
  );
}
