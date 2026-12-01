/* @refresh reload */
import { render } from "solid-js/web";
import App from "./App";

// A desktop app shouldn't show the webview's "Back / Reload / Inspect" menu.
// Text fields keep it for cut/copy/paste, and so does selected text.
document.addEventListener("contextmenu", (e) => {
  const target = e.target as HTMLElement | null;
  const editable = target?.closest("input, textarea, [contenteditable='true']");
  const hasSelection = (window.getSelection()?.toString() ?? "") !== "";
  if (!editable && !hasSelection) e.preventDefault();
});

render(() => <App />, document.getElementById("root") as HTMLElement);
