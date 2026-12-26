// The last room opened in each space, kept in this webview (localStorage) so a
// space reopens it after a restart. One entry per account.

const key = (userId: string) => `last-rooms:${userId}`;

export function loadLastRooms(userId: string): Map<string, string> {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(key(userId)) ?? "{}")));
  } catch {
    return new Map();
  }
}

/** Delete what is kept for an account that is signed out. */
export function clearLastRooms(userId: string) {
  try {
    localStorage.removeItem(key(userId));
  } catch {
    // Storage unavailable: there is nothing to delete.
  }
}

export function saveLastRooms(userId: string, rooms: Map<string, string>) {
  try {
    localStorage.setItem(key(userId), JSON.stringify(Object.fromEntries(rooms)));
  } catch {
    // Storage is full or off: the rooms are still remembered until the app closes.
  }
}
