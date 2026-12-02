// Unread counts of the accounts that aren't on screen (src-tauri/src/background.rs).
import { createMemo, createSignal } from "solid-js";
import { listen } from "@tauri-apps/api/event";

export type AccountUnread = {
  account_id: string;
  notifications: number;
  mentions: number;
};

const [unread, setUnread] = createSignal<Record<string, AccountUnread>>({});

/** Unread counts by account ID; the active account has none. */
export const accountUnread = unread;

/** Start listening (call once, returns the unlisten function). */
export async function listenAccountUnread() {
  return listen<AccountUnread>("account-unread", (e) =>
    setUnread((all) => ({ ...all, [e.payload.account_id]: e.payload })),
  );
}

/** The account became active: its badge no longer applies. */
export function clearAccountUnread(accountId: string) {
  setUnread((all) => {
    const { [accountId]: _gone, ...rest } = all;
    return rest;
  });
}

/** Total over every account except `activeId`, for the badge on the user panel. */
export const unreadElsewhere = (activeId: () => string) =>
  createMemo(() => {
    let notifications = 0;
    let mentions = 0;
    for (const [id, u] of Object.entries(unread())) {
      if (id === activeId()) continue;
      notifications += u.notifications;
      mentions += u.mentions;
    }
    return { notifications, mentions };
  });
