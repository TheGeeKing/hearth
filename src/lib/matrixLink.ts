// Links to people, rooms and messages: `https://matrix.to/#/...` and `matrix:`.
// They come from messages, so from anyone: what isn't exactly a known form is
// not a Matrix link, and stays an ordinary one. Parsing never does anything;
// see roomLinks.ts for what a click does.

/** A room by its ID or address, and maybe one message in it. */
export type RoomLink = {
  kind: "room";
  /** `!id` or `#alias:server`, checked. */
  target: string;
  eventId: string | null;
  /** Servers that may know the room. */
  via: string[];
};
export type MatrixLink = { kind: "user"; userId: string } | RoomLink;

/** The longest ID the Matrix spec allows. */
const MAX_ID = 255;
const MAX_VIA = 5;

// No spaces, invisible or direction-changing characters, which could show
// another ID than the real one, nor anything with a meaning of its own in a link.
const PLAIN = String.raw`[^\p{C}\p{Z}%?#\/]`;
const SERVER = String.raw`(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::\d{1,5})?`;
const named = (sigil: string) => new RegExp(`^${sigil}(?:(?!:)${PLAIN})+:${SERVER}$`, "iu");
const USER = named("@");
const ALIAS = named("#");
// Since room version 12, a room ID doesn't name a server.
const ROOM_ID = new RegExp(`^!${PLAIN}+$`, "u");
// Old event IDs are base64, where a slash is a letter like another.
const EVENT_ID = new RegExp(String.raw`^\$(?:${PLAIN}|\/)+$`, "u");
const SERVER_NAME = new RegExp(`^${SERVER}$`, "i");

const ok = (id: string, form: RegExp) => id.length <= MAX_ID && form.test(id);

function servers(query: string): string[] {
  const via = new URLSearchParams(query).getAll("via").filter((s) => ok(s, SERVER_NAME));
  return [...new Set(via)].slice(0, MAX_VIA);
}

function build(id: string, eventId: string | null, query: string): MatrixLink | null {
  if (id.startsWith("@")) return eventId === null && ok(id, USER) ? { kind: "user", userId: id } : null;
  if (!ok(id, ALIAS) && !ok(id, ROOM_ID)) return null;
  if (eventId !== null && !ok(eventId, EVENT_ID)) return null;
  return { kind: "room", target: id, eventId, via: servers(query) };
}

/** `https://matrix.to/#/<id>[/<event id>][?via=...]` */
function parseMatrixTo(rest: string): MatrixLink | null {
  const [path, query = ""] = rest.split("?", 2);
  const [id, ...event] = path.split("/");
  return build(decodeURIComponent(id), event.length ? decodeURIComponent(event.join("/")) : null, query);
}

const SIGILS = new Map([["u", "@"], ["user", "@"], ["r", "#"], ["room", "#"], ["roomid", "!"]]);

/** `matrix:u/alice:server`, `matrix:r/room:server`, `matrix:roomid/id[/e/event]` */
function parseMatrixUri(rest: string): MatrixLink | null {
  const [path, query = ""] = rest.split("#", 1)[0].split("?", 2);
  const [type, id, eventType, ...event] = path.split("/");
  const sigil = SIGILS.get(type);
  if (!sigil || !id) return null;
  if (eventType !== undefined && eventType !== "e" && eventType !== "event") return null;
  return build(
    sigil + decodeURIComponent(id),
    eventType === undefined ? null : `$${decodeURIComponent(event.join("/"))}`,
    query,
  );
}

const MATRIX_TO = /^https:\/\/matrix\.to\/#\//i;
const MATRIX_URI = /^matrix:/i;

/** What a link leads to on Matrix, or null when it is an ordinary link (or a broken one). */
export function parseMatrixLink(href: string): MatrixLink | null {
  try {
    if (MATRIX_TO.test(href)) return parseMatrixTo(href.replace(MATRIX_TO, ""));
    if (MATRIX_URI.test(href)) return parseMatrixUri(href.replace(MATRIX_URI, ""));
  } catch {
    // Badly encoded.
  }
  return null;
}

/** What the commands that join a room take. */
export const joinTarget = (link: RoomLink) =>
  link.via.length ? `${link.target}?${link.via.map((s) => `via=${s}`).join("&")}` : link.target;
