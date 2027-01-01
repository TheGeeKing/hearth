import http from "node:http";
import type { Socket } from "node:net";

/**
 * `online`: pass everything on.
 * `offline`: the network is gone: every connection is cut, now and later, but the port stays open.
 * `lose-send-replies`: a message goes through, but nothing comes back to the app: not the reply, and
 * not the sync that would show the message (the app takes an event of its own from sync as sent).
 * What the app needs before it can encrypt the message still works: see `ENCRYPT`.
 */
export type Mode = "online" | "offline" | "lose-send-replies";

/** One try to send a message, as the proxy saw it. */
export type Sent = {
  roomId: string;
  type: string;
  txnId: string;
  /** The `body` of the content: empty for an encrypted event. */
  body: string;
  /** Did it reach the homeserver? */
  forwarded: boolean;
  /** What the homeserver answered, when it did. */
  status?: number;
};

const SEND = /^\/_matrix\/client\/[^/]+\/rooms\/([^/]+)\/send\/([^/]+)\/([^/?]+)/;
const SYNC = /\/sync(\?|$)/;
/** Where the app gets the events of a room from. */
const EVENTS = /\/(sync|messages)(\?|$)/;
/**
 * What the app may ask for before it sends to an encrypted room: the members, their keys, and
 * sharing its own. Any `limited` sync makes it ask for the members again, so also for a second message.
 */
const ENCRYPT = /^\/_matrix\/client\/[^/]+\/(rooms\/[^/]+\/members|keys\/(query|claim)|sendToDevice\/[^/]+\/[^/]+)(\?|$)/;

/**
 * A reverse proxy between one app and the homeserver, to take the network away
 * from that app alone. It keeps its port for the whole test, so the app's
 * saved homeserver address stays valid across a restart.
 */
export class Proxy {
  url = "";
  /** Every send attempt, in order. A retry shows as a second entry with the same `txnId`. */
  sends: Sent[] = [];
  /**
   * When messages were sent, by their text, as the app is to be told: the homeserver dates every
   * message itself, with the time it gets it. Plain rooms only.
   */
  readonly sentAt = new Map<string, number>();
  /** How many sync requests reached the homeserver. */
  syncs = 0;
  /** The access token the app used last. */
  private token = "";
  private refused = new Set<string>();
  private holds: { path: RegExp; waiting: number; until: Promise<void> }[] = [];
  private current: Mode = "online";
  private sockets = new Set<Socket>();
  private server = http.createServer((req, res) => this.handle(req, res));

  private constructor(private upstream: URL) {
    this.server.on("connection", (socket) => {
      if (this.current === "offline") return socket.destroy();
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    // A cut connection is the point: never let it surface as an unhandled error.
    this.server.on("clientError", (_e, socket) => socket.destroy());
  }

  /** Listen on a free loopback port, forwarding to `upstream` (the homeserver's address). */
  static async start(upstream: string): Promise<Proxy> {
    const proxy = new Proxy(new URL(upstream));
    await new Promise<void>((done) => proxy.server.listen(0, "127.0.0.1", done));
    const { port } = proxy.server.address() as { port: number };
    proxy.url = `http://127.0.0.1:${port}`;
    return proxy;
  }

  get mode(): Mode {
    return this.current;
  }

  set mode(next: Mode) {
    this.current = next;
    // Also for lost replies: a sync still waiting at the homeserver would bring the message back
    // as soon as it is sent, and the app would rightly show it as sent instead of failed.
    if (next === "offline" || next === "lose-send-replies") this.cut();
  }

  /**
   * From now on the app's access token is refused, as a homeserver does once it expired. The
   * device and its keys stay, and a new token works.
   */
  refuseToken() {
    if (!this.token) throw new Error("the app has not used a token yet");
    this.refused.add(this.token);
    // A sync still waiting at the homeserver was let in before.
    this.cut();
  }

  /**
   * Wait until the app starts no new sync for a second: those under way then wait at the homeserver, and
   * bring what happens next even when new ones are held.
   */
  async syncsIdle(): Promise<void> {
    const until = Date.now() + 30_000;
    for (let seen = -1; seen !== this.syncs; ) {
      if (Date.now() > until) throw new Error("the app keeps starting new syncs");
      seen = this.syncs;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }

  /** Keep requests to a path waiting until `release`, to decide what ends first. */
  hold(path: RegExp): { waiting: () => number; release: () => void } {
    let release = () => {};
    const hold = { path, waiting: 0, until: new Promise<void>((done) => (release = done)) };
    this.holds.push(hold);
    return {
      waiting: () => hold.waiting,
      release: () => {
        this.holds = this.holds.filter((h) => h !== hold);
        release();
      },
    };
  }

  /** Cut every connection that is open. */
  private cut() {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  async close(): Promise<void> {
    this.cut();
    await new Promise<void>((done) => this.server.close(() => done()));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (this.current === "offline") return req.socket.destroy();
    const path = req.url ?? "/";
    const hold = this.holds.find((h) => req.method === "POST" && h.path.test(path));
    if (hold) {
      hold.waiting++;
      void hold.until.then(() => this.handle(req, res));
      return;
    }
    const token = req.headers.authorization;
    if (token && this.refused.has(token)) {
      req.resume();
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ errcode: "M_UNKNOWN_TOKEN", error: "Access token has expired" }));
      return;
    }
    if (token) this.token = token;
    const send = req.method === "PUT" ? SEND.exec(path) : null;
    if (SYNC.test(path)) this.syncs++;
    if (!send) {
      const lost = this.current === "lose-send-replies" && !ENCRYPT.test(path);
      return lost ? req.socket.destroy() : this.forward(req, res, path);
    }

    const [, roomId, type, txnId] = send.map(decodeURIComponent);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      let text = "";
      try {
        const content = JSON.parse(body.toString("utf8")) as { body?: unknown };
        if (typeof content.body === "string") text = content.body;
      } catch {
        // Not JSON: nothing to record.
      }
      const entry: Sent = { roomId, type, txnId, body: text, forwarded: false };
      this.sends.push(entry);
      this.forward(req, res, path, body, (status) => {
        entry.forwarded = true;
        entry.status = status;
      });
    });
  }

  /** A JSON answer, with the messages of `sentAt` dated as it says. */
  private redate(json: string): string {
    const answer: unknown = JSON.parse(json, (_key, value) => {
      const at = this.sentAt.get(value?.content?.body);
      return at === undefined ? value : { ...value, origin_server_ts: at };
    });
    return JSON.stringify(answer);
  }

  /**
   * Pass one request on. `body` is given when it was read already. `answered`
   * runs once the whole answer is in, just before it goes back.
   */
  private forward(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    path: string,
    body?: Buffer,
    answered?: (status: number) => void,
  ) {
    const lose = this.current === "lose-send-replies" && answered !== undefined;
    const upstream = http.request(
      {
        host: this.upstream.hostname,
        port: this.upstream.port,
        method: req.method,
        path,
        headers: { ...req.headers, host: this.upstream.host },
        agent: false,
      },
      (reply) => {
        if (!lose && this.sentAt.size > 0 && EVENTS.test(path)) {
          const chunks: Buffer[] = [];
          reply.on("data", (c: Buffer) => chunks.push(c));
          reply.on("end", () => {
            const body = Buffer.from(this.redate(Buffer.concat(chunks).toString("utf8")));
            const headers = { ...reply.headers, "content-length": String(body.length) };
            delete headers["transfer-encoding"];
            res.writeHead(reply.statusCode ?? 502, headers);
            res.end(body);
          });
          return;
        }
        if (!lose) {
          res.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(res);
          if (answered) reply.on("end", () => answered(reply.statusCode ?? 0));
          return;
        }
        // Read the whole reply first: the message must be on the server before the app loses touch.
        reply.resume();
        reply.on("end", () => {
          answered?.(reply.statusCode ?? 0);
          req.socket.destroy();
        });
      },
    );
    upstream.on("error", () => req.socket.destroy());
    // The app gave up (a long sync, say): stop waiting for the homeserver.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    if (body) upstream.end(body);
    else req.pipe(upstream);
  }
}
