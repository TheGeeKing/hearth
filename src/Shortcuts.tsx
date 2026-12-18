import { For, onSettled } from "solid-js";
import { closeHelp, keyLabel, shortcutFor, SHORTCUTS, type ShortcutContext } from "./lib/shortcuts";
import { Modal, openLayers } from "./ui";
import "./styles/finding.css";

/** Mount once: the one listener for the keys of the chat. */
export default function Shortcuts(props: { context: () => ShortcutContext }) {
  onSettled(() => {
    // Windows close on Escape from a listener of their own, which runs before ours:
    // how many were open when the key went down is what counts.
    let layers = 0;
    const down = () => void (layers = openLayers());
    const onKey = (e: KeyboardEvent) => {
      const shortcut = shortcutFor(e, layers);
      if (!shortcut) return;
      if (shortcut.run(props.context()) === false) return;
      if (!shortcut.passive) e.preventDefault();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keydown", onKey);
    };
  });
  return null;
}

/** The list of shortcuts, from the same table the listener reads. */
export function ShortcutHelp() {
  return (
    <Modal title="Keyboard shortcuts" onClose={closeHelp}>
      <ul class="shortcut-list">
        <For each={SHORTCUTS}>
          {(shortcut) => (
            <li>
              <span>{shortcut.label}</span>
              <kbd>{keyLabel(shortcut.keys)}</kbd>
            </li>
          )}
        </For>
      </ul>
    </Modal>
  );
}
