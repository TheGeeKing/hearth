// A click on a desktop notification: go to the room it was about, in the
// account it was for. The backend keeps the click until it is taken
// (src-tauri/src/notifications.rs), so one made while the app was starting or
// signing in is not lost; this waits for a Chat to be there.
import { listen } from "@tauri-apps/api/event";
import { listAccounts, roomReachable, takeOpenRequest, type OpenRequest } from "./api";
import { requestJump } from "./jump";
import { navigationEpoch, openRoom, whenNavigationReady } from "./navigation";
import { showToast } from "./toast";

/** A click this old is a leftover (the backend drops them too). */
const LIFETIME_MS = 2 * 60_000;
/** How long the room may take to show up in the list. */
const ROOM_WAIT_MS = 10_000;

export type OpenHost = {
  /** The account on screen, if any. */
  activeAccount: () => string | null;
  /** The same switch as the account menu. Resolves to whether it worked. */
  switchTo: (accountId: string) => Promise<boolean>;
};

let host: OpenHost | null = null;
/** Counts the clicks taken: the last one wins, an older one gives up. */
let turn = 0;

/** Listen for clicks, and take one that came before. Returns the way to stop. */
export function startOpenRequests(owner: OpenHost): () => void {
  host = owner;
  let stopped = false;
  let unlisten: (() => void) | undefined;
  listen("open-request", () => void receive())
    .then((off) => (stopped ? off() : (unlisten = off)))
    .catch((e) => console.warn("could not listen for clicks on notifications", e));
  void receive();
  return () => {
    stopped = true;
    unlisten?.();
    if (host === owner) host = null;
  };
}

async function receive() {
  const request = await takeOpenRequest().catch(() => null);
  if (!request) return;
  const mine = ++turn;
  await follow(request, () => turn === mine);
}

async function follow(request: OpenRequest, current: () => boolean) {
  const received = Date.now();
  await whenNavigationReady();
  if (!current() || Date.now() - received > LIFETIME_MS) return;

  if (request.account_id !== host?.activeAccount()) {
    // An account that is no longer signed in here is dropped without a word.
    const accounts = await listAccounts().catch(() => []);
    if (!current() || !host || !accounts.some((a) => a.account_id === request.account_id)) return;
    const before = navigationEpoch();
    if (!(await host.switchTo(request.account_id)) || !current()) return;
    // Switching replaces Chat: wait for the new one.
    await whenNavigationReady(before);
    if (!current()) return;
  }

  const found = await roomAppears(request.room_id, current);
  if (!current()) return;
  if (!found) {
    showToast("Could not open the conversation", "error");
    return;
  }
  if (request.event_id) requestJump(request.room_id, request.event_id);
  openRoom(request.room_id);
}

/** Wait (a few seconds at most) until the room is in the list: it may still be on its way. */
async function roomAppears(roomId: string, current: () => boolean): Promise<boolean> {
  const deadline = Date.now() + ROOM_WAIT_MS;
  while (current()) {
    if (await roomReachable(roomId).catch(() => false)) return true;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    await nextRoomListUpdate(left);
  }
  return false;
}

/** Resolves at the next change of the room list, or after `ms`. */
function nextRoomListUpdate(ms: number): Promise<void> {
  return new Promise((done) => {
    let off: (() => void) | undefined;
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      off?.();
      done();
    };
    const timer = setTimeout(finish, ms);
    listen("room-list", finish)
      .then((unlisten) => (over ? unlisten() : (off = unlisten)))
      .catch(finish);
  });
}
