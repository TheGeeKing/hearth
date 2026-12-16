/* @refresh reload */
import { render } from "@solidjs/web";
import App from "./App";
import { followAppearance } from "./lib/appearance";

// A desktop app shouldn't show the webview's "Back / Reload / Inspect" menu.
// Text fields keep it for cut/copy/paste, and so does selected text.
document.addEventListener("contextmenu", (e) => {
  const target = e.target as HTMLElement | null;
  const editable = target?.closest("input, textarea, [contenteditable='true']");
  const hasSelection = (window.getSelection()?.toString() ?? "") !== "";
  if (!editable && !hasSelection) e.preventDefault();
});

followAppearance();
render(() => <App />, document.getElementById("root") as HTMLElement);
