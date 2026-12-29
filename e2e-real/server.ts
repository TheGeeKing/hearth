import { randomBytes } from "node:crypto";

/** The address of the throwaway homeserver (dev/e2e). Not the proxy's. */
export const HOMESERVER = process.env.E2E_HOMESERVER ?? "http://127.0.0.1:18008";

export type User = {
  /** `@alice-ab12cd:hearth.test` */
  userId: string;
  /** What is typed in the login form. */
  username: string;
  password: string;
  accessToken: string;
};

let counter = 0;

/** A new account on the homeserver, through its open registration (dev/e2e/homeserver.yaml: that server only). */
export async function createUser(prefix: string): Promise<User> {
  // Random, not a counter: the workers register accounts at the same time, each in its own process.
  const username = `${prefix}-${randomBytes(6).toString("hex")}`;
  const password = `pw-${randomBytes(16).toString("hex")}`;
  const register = (auth: Json) =>
    fetch(`${HOMESERVER}/_matrix/client/v3/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password, auth, inhibit_login: false }),
    });
  let res = await register({ type: "m.login.dummy" });
  if (res.status === 401) {
    // Synapse asked for a session first: answer the dummy stage inside it.
    const { session } = (await res.json()) as { session?: string };
    res = await register({ type: "m.login.dummy", session });
  }
  if (!res.ok) throw new Error(`registering ${username}: ${res.status} ${await res.text()}`);
  const done = (await res.json()) as { user_id: string; access_token: string };
  return { userId: done.user_id, username, password, accessToken: done.access_token };
}

type Json = Record<string, unknown>;

/** One event as `/messages` and `/state` give it. */
export type Event = {
  event_id: string;
  type: string;
  sender: string;
  state_key?: string;
  content: Json;
  origin_server_ts: number;
};

/** The Matrix client API as one user, straight to the homeserver. Never through a proxy. */
export class Matrix {
  constructor(private user: User) {}

  private async call<T = Json>(method: string, path: string, body?: Json): Promise<T> {
    const res = await fetch(`${HOMESERVER}/_matrix/client/v3${path}`, {
      method,
      headers: { authorization: `Bearer ${this.user.accessToken}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new MatrixError(res.status, `${method} ${path}: ${res.status} ${text}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  /** The ID of the app's device: the one it named itself. */
  async appDevice(): Promise<string> {
    const { devices } = await this.call<{ devices: { device_id: string; display_name?: string }[] }>("GET", "/devices");
    const mine = devices.filter((d) => d.display_name === "Hearth");
    if (mine.length !== 1) throw new Error(`expected one Hearth device, found ${mine.length}`);
    return mine[0].device_id;
  }

  /** Remove a device, as signing it out from elsewhere does: its tokens and its public keys go. */
  async removeDevice(deviceId: string): Promise<void> {
    const path = `${HOMESERVER}/_matrix/client/v3/delete_devices`;
    const headers = { authorization: `Bearer ${this.user.accessToken}`, "content-type": "application/json" };
    const ask = (auth?: Json) => fetch(path, { method: "POST", headers, body: JSON.stringify({ devices: [deviceId], auth }) });
    const first = await ask();
    if (first.ok) return;
    const { session } = (await first.json()) as { session?: string };
    const identifier = { type: "m.id.user", user: this.user.userId };
    const res = await ask({ type: "m.login.password", identifier, password: this.user.password, session });
    if (!res.ok) throw new Error(`removing a device: ${res.status} ${await res.text()}`);
  }

  /** Whether the homeserver has public keys for a device. */
  async hasDeviceKeys(deviceId: string): Promise<boolean> {
    const { userId } = this.user;
    const { device_keys } = await this.call<{ device_keys: Record<string, Record<string, unknown>> }>("POST", "/keys/query", { device_keys: { [userId]: [] } });
    return !!device_keys[userId]?.[deviceId];
  }

  /** Returns the room's ID. */
  async createRoom(options: Json = {}): Promise<string> {
    return (await this.call<{ room_id: string }>("POST", "/createRoom", options)).room_id;
  }

  /** The rooms this user is in, as the homeserver knows them. */
  async joinedRooms(): Promise<string[]> {
    return (await this.call<{ joined_rooms: string[] }>("GET", "/joined_rooms")).joined_rooms;
  }

  invite(roomId: string, userId: string) {
    return this.call("POST", `/rooms/${encodeURIComponent(roomId)}/invite`, { user_id: userId });
  }

  join(roomIdOrAlias: string) {
    return this.call("POST", `/join/${encodeURIComponent(roomIdOrAlias)}`, {});
  }

  leave(roomId: string) {
    return this.call("POST", `/rooms/${encodeURIComponent(roomId)}/leave`, {});
  }

  /** Returns the event's ID. */
  async send(roomId: string, body: string, txnId = `t${Date.now()}${counter++}`): Promise<string> {
    const path = `/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`;
    return (await this.call<{ event_id: string }>("PUT", path, { msgtype: "m.text", body })).event_id;
  }

  /** Set a state event. Returns its event ID. */
  async setState(roomId: string, type: string, stateKey: string, content: Json): Promise<string> {
    const path = `/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(type)}/${encodeURIComponent(stateKey)}`;
    return (await this.call<{ event_id: string }>("PUT", path, content)).event_id;
  }

  /** Remove somebody from the room, as a person with the power to would. */
  kick(roomId: string, userId: string, reason?: string) {
    return this.call("POST", `/rooms/${encodeURIComponent(roomId)}/kick`, { user_id: userId, reason });
  }

  ban(roomId: string, userId: string, reason?: string) {
    return this.call("POST", `/rooms/${encodeURIComponent(roomId)}/ban`, { user_id: userId, reason });
  }

  unban(roomId: string, userId: string) {
    return this.call("POST", `/rooms/${encodeURIComponent(roomId)}/unban`, { user_id: userId });
  }

  /** Ask to join a room that takes requests. */
  knock(roomIdOrAlias: string, reason?: string) {
    return this.call("POST", `/knock/${encodeURIComponent(roomIdOrAlias)}`, { reason });
  }

  /** Remove (redact) an event. */
  redact(roomId: string, eventId: string, txnId = `r${Date.now()}${counter++}`) {
    return this.call("PUT", `/rooms/${encodeURIComponent(roomId)}/redact/${encodeURIComponent(eventId)}/${txnId}`, {});
  }

  /** Give somebody a power level, keeping the rest of the room's levels. */
  async setPowerLevel(roomId: string, userId: string, level: number): Promise<void> {
    const levels = (await this.state(roomId, "m.room.power_levels")) ?? {};
    await this.setState(roomId, "m.room.power_levels", "", { ...levels, users: { ...(levels.users as Json | undefined), [userId]: level } });
  }

  /** The `m.room.power_levels` users entry of somebody, or null when they have none of their own. */
  async powerLevel(roomId: string, userId: string): Promise<number | null> {
    const levels = await this.state(roomId, "m.room.power_levels");
    const users = (levels?.users ?? {}) as Record<string, number>;
    return users[userId] ?? null;
  }

  /** The content of a state event, or null when the room has none. */
  async state(roomId: string, type: string, stateKey = ""): Promise<Json | null> {
    try {
      return await this.call("GET", `/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(type)}/${encodeURIComponent(stateKey)}`);
    } catch (e) {
      if (e instanceof MatrixError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * `join`, `invite`, `leave`, `ban`, `knock`, or "absent" when the user never had a membership.
   * Ask as somebody who is in the room: the homeserver shows the room's state to those who are
   * in it (and refuses everybody else, those invited included).
   */
  async membership(roomId: string, userId = this.user.userId): Promise<string> {
    const member = await this.state(roomId, "m.room.member", userId);
    return typeof member?.membership === "string" ? member.membership : "absent";
  }

  /** Every event of the room, oldest first, from the start of the room. */
  async messages(roomId: string): Promise<Event[]> {
    const all: Event[] = [];
    let from: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ dir: "b", limit: "100" });
      if (from) query.set("from", from);
      const page = await this.call<{ chunk: Event[]; end?: string }>("GET", `/rooms/${encodeURIComponent(roomId)}/messages?${query}`);
      all.push(...page.chunk);
      if (!page.end || page.chunk.length === 0) break;
      from = page.end;
    }
    return all.reverse();
  }

  /**
   * The event this user's read receipt points at in the room, or null. Read from a sync of the
   * user's own, so it is what the homeserver tells clients. Every call asks with a filter of its
   * own: Synapse keeps the answer to a sync request for two minutes and gives it again to the same
   * request, which would show the receipt as it was at the first call.
   */
  async readReceipt(roomId: string, userId = this.user.userId): Promise<string | null> {
    const filter = JSON.stringify({
      presence: { not_types: ["*"] },
      account_data: { not_types: ["*"] },
      room: { rooms: [roomId], ephemeral: { limit: 100 + (counter++ % 1_000_000) }, timeline: { limit: 0 }, state: { not_types: ["*"] }, account_data: { not_types: ["*"] } },
    });
    const sync = await this.call<{
      rooms?: { join?: Record<string, { ephemeral?: { events: { type: string; content: Record<string, Record<string, Record<string, unknown>>> }[] } }> };
    }>("GET", `/sync?timeout=0&filter=${encodeURIComponent(filter)}`);
    for (const e of sync.rooms?.join?.[roomId]?.ephemeral?.events ?? []) {
      if (e.type !== "m.receipt") continue;
      for (const [eventId, kinds] of Object.entries(e.content)) {
        if (kinds["m.read"]?.[userId]) return eventId;
      }
    }
    return null;
  }

  /** The rooms a space lists as children: `m.space.child` events that still have a `via`. */
  async children(spaceId: string): Promise<string[]> {
    const state = await this.call<Event[]>("GET", `/rooms/${encodeURIComponent(spaceId)}/state`);
    return state
      .filter((e) => e.type === "m.space.child" && Array.isArray(e.content.via) && e.content.via.length > 0)
      .map((e) => e.state_key ?? "");
  }
}

export class MatrixError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
