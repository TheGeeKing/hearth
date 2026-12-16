// Told by the backend when the requests to join a room change (knocking.rs).
// One listener for the whole app: a room view only subscribes to what it shows.
import { listen } from "@tauri-apps/api/event";

type Watcher = (roomId: string) => void;
const watchers = new Set<Watcher>();

/** Start listening (call once, returns the unlisten function). */
export function listenKnocks() {
  return listen<string>("knocks-changed", (e) => {
    for (const watcher of [...watchers]) watcher(e.payload);
  });
}

/** Call `watcher` with the room ID whenever its requests change. Returns the way to stop. */
export function watchKnocks(watcher: Watcher): () => void {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}
