// Theme, text size and density, as marks on the root element that the styles
// follow. public/theme.js sets the same marks before the app has loaded.
import { createEffect, createRoot, createSignal } from "solid-js";
import { prefs } from "./prefs";
import "../styles/appearance.css";

const systemLight = window.matchMedia?.("(prefers-color-scheme: light)");
const [systemIsLight, setSystemIsLight] = createSignal(systemLight?.matches ?? false);

/** The theme on screen: the one chosen, or the system's. */
export function theme(): "light" | "dark" {
  const choice = prefs().theme;
  if (choice === "light" || choice === "dark") return choice;
  return systemIsLight() ? "light" : "dark";
}

/** Keep the page in step with the settings and the system, as long as the app runs. */
export function followAppearance() {
  const onSystemChange = (e: MediaQueryListEvent) => setSystemIsLight(e.matches);
  systemLight?.addEventListener("change", onSystemChange);
  return createRoot((dispose) => {
    createEffect(
      () => ({
        theme: theme(),
        text: prefs().textSize,
        density: prefs().compact ? "compact" : "cosy",
      }),
      (marks) => {
        Object.assign(document.documentElement.dataset, marks);
      },
    );
    return () => {
      systemLight?.removeEventListener("change", onSystemChange);
      dispose();
    };
  });
}
