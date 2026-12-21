import { createEffect, createMemo, createSignal, deep, For, Loading, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import { isNarrow, isTouch } from "./lib/platform";
import { swipe } from "./lib/swipe";
import { Portal } from "@solidjs/web";
import { prefs } from "./lib/prefs";
import {
  endPoll,
  isAnimatable,
  mediaUrl,
  messageLink,
  openMedia,
  saveMedia,
  retryDecryption,
  retrySend,
  votePoll,
  type EventItem,
  type Media,
  type GeoPoint,
  type Poll,
  type RoomPermissions,
} from "./lib/api";
import {
  formatDay,
  formatSize,
  formatStamp,
  formatTime,
} from "./lib/format";
import { aliasOf, ensureRoomMembers, mentionName, notes, userName } from "./lib/people";
import { formatPoint, mapUrl } from "./lib/geo";
import { highlightHtml, splitFences } from "./lib/code";
import { frequentEmoji } from "./lib/emoji";
import { UserAvatar } from "./Avatar";
import { useAction } from "./ui";
import { LinkPreviewCard } from "./LinkPreview";
import { menuPoint, openContextMenu, openContextMenuAt, type MenuAction, type MenuItem } from "./ContextMenu";
import { openUserMenu } from "./UserActions";
import ReportDialog from "./ReportDialog";
import { FORWARDABLE_KINDS, openForward } from "./Forward";
import { openSource } from "./ViewSource";
import { renderMath } from "./lib/math";
import { hrefOf, splitLinks } from "./lib/links";
import { parseMatrixLink } from "./lib/matrixLink";
import { openRoomLink, roomLinkLabel, roomLinkTitle } from "./lib/roomLinks";
import { describeAgo } from "./lib/presence";
import { copyAndSay, copyText, openLink } from "./lib/share";
import { AlertIcon, CodeIcon, CopyIcon, DownloadIcon, EyeOffIcon, ForwardIcon, LinkIcon, MapPinIcon, MoreIcon, OpenOutsideIcon, PencilIcon, PinIcon, ReplyIcon, RetryIcon, ShareIcon, ShieldAlertIcon, SmileIcon, ThreadIcon, TrashIcon } from "./icons";

export type MessageActions = {
  /** What we may do in the room. */
  permissions: () => RoomPermissions;
  /** The room the messages belong to. */
  roomId: string;
  /** Event IDs of the pinned messages. */
  pinned: () => string[];
  /** Pin or unpin a message. */
  onTogglePin: (ev: EventItem, pin: boolean) => void;
  /** Mark this message and all below it as unread. Absent inside a thread. */
  onMarkUnread?: (ev: EventItem) => void;
  /** Set inside a thread panel. */
  threadId?: string;
  /** Over old messages: no reaction or vote, the live timeline may not have them. */
  readOnly?: boolean;
  /** Absent inside a thread. */
  onReply?: (ev: EventItem) => void;
  onEdit: (ev: EventItem) => void;
  /** Absent inside a thread. */
  onDelete?: (ev: EventItem) => void;
  onReact: (ev: EventItem, key: string) => void;
  onOpenImage: (media: Media) => void;
  /** Open the full emoji picker next to `anchor`. */
  onPickReaction: (ev: EventItem, anchor: DOMRect) => void;
  /** Open the profile card of `userId` next to the clicked element. */
  onOpenProfile: (userId: string, anchor: Element) => void;
  /** Scroll to the message with this event ID, loading history until it turns up. */
  onJumpToEvent: (eventId: string) => void;
  /** Open (or start) the thread of this message. Absent inside a thread. */
  onOpenThread?: (ev: EventItem) => void;
};

/** Light a message up for a moment, after jumping to it. */
export function flashMessage(el: HTMLElement) {
  el.classList.remove("flash");
  void el.offsetWidth; // restart the animation if it is already running
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 2000);
}

export function displayName(ev: {
  sender: string;
  sender_name: string | null;
}) {
  return userName(ev.sender, ev.sender_name);
}

type Piece = string | { userId: string; text: string };

/** The body, with the text of each matrix.to user link as a pill piece. */
function splitMentions(body: string, mentions: EventItem["mentions"]): Piece[] {
  const links = mentions.filter((m) => m.text);
  if (links.length === 0) return [body];
  const out: Piece[] = [];
  let rest = body;
  while (rest) {
    let best: { at: number; m: (typeof links)[number] } | null = null;
    for (const m of links) {
      const at = rest.indexOf(m.text);
      if (at >= 0 && (!best || at < best.at || (at === best.at && m.text.length > best.m.text.length))) {
        best = { at, m };
      }
    }
    if (!best) break;
    if (best.at > 0) out.push(rest.slice(0, best.at));
    out.push({ userId: best.m.user_id, text: best.m.text });
    rest = rest.slice(best.at + best.m.text.length);
  }
  if (rest) out.push(rest);
  return out;
}

/** The first few distinct web links of a message, the ones that get a preview card. */
export function firstLinks(body: string): string[] {
  const urls = splitLinks(body).flatMap((p) => (typeof p === "string" ? [] : [p.url]));
  return [...new Set(urls.map(hrefOf))].filter((url) => !parseMatrixLink(url)).slice(0, 2);
}

/** A fenced code block: monospace, highlighted when the language is known, copyable. */
function CodeBlock(props: { lang: string; code: string }) {
  const [copied, setCopied] = createSignal(false);
  const html = createMemo(() => highlightHtml(props.code, props.lang));
  return (
    <div class="code-block">
      <div class="code-block-bar">
        <span class="code-block-lang">{props.lang}</span>
        <button
          type="button"
          class="code-block-copy"
          onClick={() => {
            copyText(props.code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied() ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <Loading fallback={<code>{props.code}</code>}>
          <Show when={html()} fallback={<code>{props.code}</code>}>
            {(html) => <code class={`hljs language-${props.lang}`} innerHTML={html()} />}
          </Show>
        </Loading>
      </pre>
    </div>
  );
}

/** A shared place: what it is, where, and a way to see it on a map. */
function LocationCard(props: { place: GeoPoint; title: string }) {
  const [copied, setCopied] = createSignal(false);
  return (
    <div class="location-card">
      <span class="location-pin">
        <MapPinIcon size={20} />
      </span>
      <div class="location-text">
        <strong>{props.title}</strong>
        <span class="muted small">{formatPoint(props.place)}</span>
        <span class="location-actions">
          <button type="button" class="link" onClick={() => openLink(mapUrl(props.place))}>
            Open in OpenStreetMap
          </button>
          <button
            type="button"
            class="link"
            onClick={() => {
              copyText(`${props.place.lat}, ${props.place.lon}`);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied() ? "Copied" : "Copy coordinates"}
          </button>
        </span>
      </div>
    </div>
  );
}

/** A poll: the question, answers to click, and the results when they may be seen. */
/** A live location: the latest position and whether the share is still going. */
function LiveLocationCard(props: {
  place: GeoPoint | null;
  live: NonNullable<EventItem["content"]["live"]>;
  title: string;
}) {
  const status = () => {
    const l = props.live;
    if (l.live) return `Live until ${formatTime(l.ends_at)}`;
    return l.updated_at ? `Ended. Last seen ${describeAgo(Date.now() - l.updated_at)}` : "Ended";
  };
  return (
    <div class={["location-card", { "is-live": props.live.live }]}>
      <span class="location-pin">
        <MapPinIcon size={20} />
      </span>
      <div class="location-text">
        <strong>{props.title}</strong>
        <span class="muted small">{status()}</span>
        <Show
          when={props.place}
          fallback={<span class="muted small">{props.live.live ? "Waiting for the first position…" : "No position was shared."}</span>}
        >
          {(p) => (
            <>
              <span class="muted small">
                {formatPoint(p())}
                {props.live.updated_at ? ` · updated ${describeAgo(Date.now() - props.live.updated_at)}` : ""}
              </span>
              <span class="location-actions">
                <button type="button" class="link" onClick={() => openLink(mapUrl(p()))}>
                  Open in OpenStreetMap
                </button>
              </span>
            </>
          )}
        </Show>
      </div>
    </div>
  );
}

/** Asks again for the keys of a room's unreadable messages. */
function RetryDecryption(props: { roomId: string }) {
  const [state, setState] = createSignal<"idle" | "busy" | "still" | "error">("idle");
  async function retry() {
    setState("busy");
    try {
      setState((await retryDecryption(props.roomId)) > 0 ? "still" : "idle");
    } catch {
      setState("error");
    }
  }
  return (
    <div class="small">
      <button type="button" class="link small" disabled={state() === "busy"} onClick={retry}>
        {state() === "busy" ? "Trying…" : "Try again"}
      </button>
      <Show when={state() === "still"}>
        <span class="muted"> The keys still haven't arrived. Open Hearth on a device that can read it, or check Key backup in settings.</span>
      </Show>
      <Show when={state() === "error"}>
        <span class="error"> Could not try again.</span>
      </Show>
    </div>
  );
}

/** Under a message that could not be sent: why, and what can be done about it. */
function NotSent(props: { event: EventItem; actions: MessageActions }) {
  const { busy, error, run } = useAction();
  return (
    <div class="not-sent small" role="status">
      <span class="error" title={props.event.send_error ?? undefined}>
        Not sent
      </span>
      {" · "}
      <button
        type="button"
        class="link small"
        disabled={busy()}
        onClick={() =>
          // Once retried, the message itself says how it goes.
          run(() => retrySend(props.actions.roomId, props.event.item_ref!, props.actions.threadId ?? null))
        }
      >
        {busy() ? "Retrying…" : "Retry"}
      </button>
      <Show when={props.actions.onDelete}>
        {" · "}
        <button type="button" class="link small" onClick={() => props.actions.onDelete?.(props.event)}>
          Delete
        </button>
      </Show>
      <Show when={error()}>
        <span class="error"> Could not retry: {error()}</span>
      </Show>
    </div>
  );
}

function PollCard(props: { poll: Poll; eventId: string | null; isOwn: boolean; actions: MessageActions }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const mine = () => props.poll.answers.filter((a) => a.mine).map((a) => a.id);
  const total = () => props.poll.answers.reduce((n, a) => n + a.votes, 0);
  const top = () => Math.max(0, ...props.poll.answers.map((a) => a.votes));
  const open = () => !props.poll.ended && !!props.eventId && !props.actions.readOnly && props.actions.permissions().can_send;

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function choose(id: string) {
    if (!open() || busy()) return;
    const now = mine();
    let next: string[];
    if (props.poll.max_selections <= 1) next = now.length === 1 && now[0] === id ? [] : [id];
    else if (now.includes(id)) next = now.filter((x) => x !== id);
    else if (now.length >= props.poll.max_selections) return;
    else next = [...now, id];
    run(() => votePoll(props.actions.roomId, props.eventId!, next, props.actions.threadId ?? null));
  }

  return (
    <div class={["poll", { ended: props.poll.ended }]}>
      <strong class="poll-question">{props.poll.question}</strong>
      <span class="muted small">
        {props.poll.ended
          ? "Final results"
          : props.poll.max_selections > 1
            ? `Choose up to ${props.poll.max_selections}`
            : "Choose one"}
      </span>
      <For each={props.poll.answers}>
        {(a) => (
          <button
            type="button"
            class={["poll-answer", {
              chosen: a.mine,
              winner: props.poll.ended && a.votes > 0 && a.votes === top(),
            }]}
            disabled={!open() || busy()}
            aria-pressed={a.mine ? "true" : "false"}
            onClick={() => choose(a.id)}
          >
            <Show when={!props.poll.hidden}>
              <span
                class="poll-bar"
                style={{ width: `${total() ? Math.round((a.votes / total()) * 100) : 0}%` }}
              />
            </Show>
            <span class="poll-answer-text">
              {a.mine ? "✓ " : ""}
              {a.text}
            </span>
            <Show when={!props.poll.hidden}>
              <span class="poll-count">{a.votes}</span>
            </Show>
          </button>
        )}
      </For>
      <span class="muted small">
        {props.poll.hidden
          ? "Results appear when the poll ends"
          : `${props.poll.voters} ${props.poll.voters === 1 ? "person" : "people"} voted`}
        <Show when={props.isOwn && open()}>
          {" · "}
          <button
            type="button"
            class="link"
            disabled={busy()}
            onClick={() => run(() => endPoll(props.actions.roomId, props.eventId!, props.actions.threadId ?? null))}
          >
            End poll
          </button>
        </Show>
      </span>
      <Show when={error()}>
        <span class="error small">{error()}</span>
      </Show>
    </div>
  );
}

/** Circles in the stack: it must fit the message's right-hand padding. */
const MAX_READ_AVATARS = 3;

/** "Ana", "Ana and Bob", "Ana, Bob and 3 others". */
function readBySummary(ids: string[]): string {
  const names = ids.map((id) => userName(id));
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length === 3 ? "" : "s"}`;
}

/** A compact stack of avatars; hover or click lists everyone who has read up to here. */
function ReadBy(props: { roomId: string; ids: string[] }) {
  createEffect(
    () => props.roomId,
    (roomId) => {
      ensureRoomMembers(roomId);
    },
  );
  const [pos, setPos] = createSignal<{ right: number; top?: number; bottom?: number } | null>(null);
  const [pinned, setPinned] = createSignal(false);
  let button!: HTMLButtonElement;

  function show() {
    const r = button.getBoundingClientRect();
    const right = window.innerWidth - r.right;
    setPos(
      window.innerHeight - r.bottom < 260
        ? { right, bottom: window.innerHeight - r.top + 4 }
        : { right, top: r.bottom + 4 },
    );
  }
  const hide = () => {
    if (!pinned()) setPos(null);
  };
  const close = () => {
    setPinned(false);
    setPos(null);
  };

  return (
    <div class={["read-by", { text: prefs().readByStyle === "text" }]}>
      <button
        ref={button}
        type="button"
        class="read-by-stack"
        aria-label={`Seen by ${props.ids.length}`}
        onMouseEnter={show}
        onMouseLeave={hide}
        onClick={() => (pinned() ? close() : (setPinned(true), show()))}
      >
        <Show
          when={prefs().readByStyle === "avatars"}
          fallback={<span class="muted small">Seen by {readBySummary(props.ids)}</span>}
        >
          <For each={props.ids.slice(0, props.ids.length > MAX_READ_AVATARS ? MAX_READ_AVATARS - 1 : MAX_READ_AVATARS)}>
            {(id) => <UserAvatar userId={id} size={prefs().readByAvatarSize} class="read-by-avatar" />}
          </For>
          <Show when={props.ids.length > MAX_READ_AVATARS}>
            <span
              class="avatar read-by-avatar read-by-more"
              style={{ "--avatar-size": `${prefs().readByAvatarSize}px` }}
            >
              +{props.ids.length - (MAX_READ_AVATARS - 1)}
            </span>
          </Show>
        </Show>
      </button>
      <Show when={pos()}>
        {(p) => (
          <Portal>
            <Show when={pinned()}>
              <div class="read-by-backdrop" onClick={close} />
            </Show>
            <div
              class="read-by-popup"
              style={{ right: `${p().right}px`, top: p().top && `${p().top}px`, bottom: p().bottom && `${p().bottom}px` }}
            >
              <div class="read-by-title muted small">Seen by</div>
              <For each={props.ids}>
                {(id) => (
                  <div class="read-by-row">
                    <UserAvatar userId={id} size={20} />
                    <span>{userName(id)}</span>
                  </div>
                )}
              </For>
            </div>
          </Portal>
        )}
      </Show>
    </div>
  );
}

/**
 * Follow a link of a message: people and rooms open here, the rest in the
 * system browser.
 */
function followLink(href: string, anchor: Element, onOpenProfile: MessageActions["onOpenProfile"]) {
  const link = parseMatrixLink(href);
  if (!link) openLink(href);
  else if (link.kind === "user") onOpenProfile(link.userId, anchor);
  else openRoomLink(link);
}

/** What a link shows instead of the text its sender chose, if anything, and where it really goes. */
function describeLink(
  href: string,
  text: string,
  known?: ReadonlyMap<string, KnownPerson>,
): { title: string; pill: string | null } {
  const link = parseMatrixLink(href);
  if (!link) return { title: href, pill: null };
  if (link.kind === "user") {
    const shown = mentionName(link.userId, text);
    // With `known`, the names were read where the caller can follow their changes.
    const person = known?.get(link.userId);
    const name = person ? (person.alias ?? shown) || person.name : userName(link.userId, shown);
    return { title: link.userId, pill: `@${name}` };
  }
  return { title: roomLinkTitle(link), pill: roomLinkLabel(link) };
}

/** What is known of a person linked in a message: their private alias, and the name that stands in for the link's own text. */
type KnownPerson = { alias: string | undefined; name: string };

/** The people linked in some HTML, with their names as of now: they change with the aliases and the room's members. */
function linkedPeople(html: string): Map<string, KnownPerson> {
  const people = new Map<string, KnownPerson>();
  for (const href of html.match(/(?:https:\/\/matrix\.to\/#\/|matrix:)[^\s"<>]+/gi) ?? []) {
    const link = parseMatrixLink(href.replace(/&amp;/g, "&"));
    if (link?.kind === "user" && !people.has(link.userId)) {
      people.set(link.userId, { alias: aliasOf(link.userId), name: userName(link.userId) });
    }
  }
  return people;
}

/** The names of the rooms linked in some HTML: they change with the room list. */
function linkedRoomNames(html: string): string {
  const hrefs = html.match(/(?:https:\/\/matrix\.to\/#\/|matrix:)[^\s"<>]+/gi) ?? [];
  return hrefs
    .map((href) => {
      const link = parseMatrixLink(href.replace(/&amp;/g, "&"));
      return link?.kind === "room" ? roomLinkLabel(link) : "";
    })
    .join("\n");
}

/**
 * A message's formatted body. The HTML is sanitized by the backend (no images,
 * scripts or styles); here people and rooms become pills, code gets highlighted
 * and links open in the system browser.
 */
function FormattedBody(props: { html: string; onOpenProfile: MessageActions["onOpenProfile"] }) {
  let el!: HTMLDivElement;
  // A memo: the room list changes all the time, the names in it hardly ever.
  const rooms = createMemo(() => linkedRoomNames(props.html));
  // Rebuilt when the text changes, and when an alias, a name or a room name does (pills show them).
  // Everything reactive is read here: the part that builds the page only uses what this returns.
  createEffect(
    () => {
      deep(notes);
      rooms();
      return { html: props.html, people: linkedPeople(props.html) };
    },
    ({ html, people }) => {
    el.innerHTML = html;
    // Markdown doesn't link bare URLs: do it in the text outside links, code and maths.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.parentElement?.closest("a, pre, code, [data-mx-maths]")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    const texts: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
    for (const node of texts) {
      const parts = splitLinks(node.data);
      if (parts.length === 1 && typeof parts[0] === "string") continue;
      const frag = document.createDocumentFragment();
      for (const part of parts) {
        if (typeof part === "string") {
          frag.append(part);
        } else {
          const a = document.createElement("a");
          a.href = hrefOf(part.url);
          a.textContent = part.url;
          frag.append(a);
        }
      }
      node.replaceWith(frag);
    }
    for (const a of el.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      // The sender chose the text: hovering shows where the link really goes.
      const { title, pill } = untrack(() => describeLink(a.href, a.textContent ?? "", people));
      a.title = title;
      if (pill === null) continue;
      a.className = "mention-pill user-link";
      a.textContent = pill;
    }
    // Maths: the LaTeX is drawn in place; the fallback text stays if it can't be.
    for (const m of el.querySelectorAll<HTMLElement>("[data-mx-maths]")) {
      const latex = m.getAttribute("data-mx-maths") ?? "";
      renderMath(m, latex, m.tagName === "DIV");
    }
    // Spoilers stay hidden until clicked (or activated from the keyboard).
    for (const spoiler of el.querySelectorAll<HTMLElement>("span[data-mx-spoiler]")) {
      spoiler.classList.add("spoiler");
      spoiler.tabIndex = 0;
      spoiler.setAttribute("role", "button");
      spoiler.setAttribute("aria-label", "Spoiler, activate to reveal");
      const reason = spoiler.getAttribute("data-mx-spoiler");
      if (reason) spoiler.dataset.reason = reason;
    }
    for (const code of el.querySelectorAll<HTMLElement>("pre > code[class^='language-']")) {
      const lang = code.className.slice("language-".length).toLowerCase();
      highlightHtml(code.textContent ?? "", lang).then((html) => {
        if (html === null) return;
        code.innerHTML = html;
        code.classList.add("hljs");
      });
    }
    },
  );
  return (
    <div
      class="formatted"
      ref={el}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const hidden = (e.target as Element).closest<HTMLElement>(".spoiler:not(.revealed)");
        if (!hidden) return;
        e.preventDefault();
        hidden.classList.add("revealed");
        hidden.removeAttribute("role");
        hidden.removeAttribute("aria-label");
      }}
      onClick={(e) => {
        const hidden = (e.target as Element).closest<HTMLElement>(".spoiler:not(.revealed)");
        if (hidden) {
          // The first click only reveals: a link inside must not open yet.
          e.preventDefault();
          hidden.classList.add("revealed");
          hidden.removeAttribute("role");
          hidden.removeAttribute("aria-label");
          return;
        }
        const a = (e.target as Element).closest<HTMLAnchorElement>("a[href]");
        if (!a) return;
        e.preventDefault();
        followLink(a.href, a, props.onOpenProfile);
      }}
    />
  );
}

/** The message text; fenced code blocks are set apart from the prose around them. */
function MessageText(props: {
  body: string;
  html?: string | null;
  mentions: EventItem["mentions"];
  onOpenProfile: MessageActions["onOpenProfile"];
}) {
  return (
    <Show
      when={props.html}
      fallback={<PlainText body={props.body} mentions={props.mentions} onOpenProfile={props.onOpenProfile} />}
    >
      {(html) => <FormattedBody html={html()} onOpenProfile={props.onOpenProfile} />}
    </Show>
  );
}

/** A body with no formatting of its own: fences, mentions and bare links are found in the text. */
function PlainText(props: {
  body: string;
  mentions: EventItem["mentions"];
  onOpenProfile: MessageActions["onOpenProfile"];
}) {
  return (
    <For each={splitFences(props.body)}>
      {(seg) =>
        seg.kind === "code" ? (
          <CodeBlock lang={seg.lang} code={seg.code} />
        ) : (
          <MessageProse body={seg.text} mentions={props.mentions} onOpenProfile={props.onOpenProfile} />
        )
      }
    </For>
  );
}

/** A link written as such in the text. */
export function BareLink(props: { url: string; onOpenProfile: MessageActions["onOpenProfile"] }) {
  const href = () => hrefOf(props.url);
  const look = createMemo(() => describeLink(href(), ""));
  return (
    <a
      class={look().pill === null ? undefined : "mention-pill user-link"}
      href={href()}
      title={look().title}
      onClick={(e) => {
        e.preventDefault();
        followLink(href(), e.currentTarget, props.onOpenProfile);
      }}
    >
      {look().pill ?? props.url}
    </a>
  );
}

/** Prose; tagged people show as clickable pills, as the viewer names them. */
function MessageProse(props: {
  body: string;
  mentions: EventItem["mentions"];
  onOpenProfile: MessageActions["onOpenProfile"];
}) {
  return (
    <For each={splitMentions(props.body, props.mentions)}>
      {(piece) =>
        typeof piece === "string" ? (
          <For each={splitLinks(piece)}>
            {(part) =>
              typeof part === "string" ? (
                part
              ) : (
                <BareLink url={part.url} onOpenProfile={props.onOpenProfile} />
              )
            }
          </For>
        ) : (
          <button
            type="button"
            class="mention-pill user-link"
            title={piece.userId}
            onClick={(e) => props.onOpenProfile(piece.userId, e.currentTarget)}
          >
            @{userName(piece.userId, mentionName(piece.userId, piece.text))}
          </button>
        )
      }
    </For>
  );
}

/** The selected text, if some of it is in this message. */
function selectedIn(message: Element): string {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.containsNode(message, true)) return "";
  const text = selection.toString();
  return text.trim() ? text : "";
}

const MEDIA_KINDS = ["image", "sticker", "video", "audio", "file"];
/** Kinds whose `body` was written by the sender, not made up by the app. */
const COPYABLE_KINDS = ["text", "notice", "emote", ...MEDIA_KINDS];
const MAX_IMAGE = { width: 360, height: 320 };
/** Largest sticker in the timeline, in CSS pixels (see `.image-button.sticker img`). */
const STICKER_SIZE = 160;

/** Display size that fits MAX_IMAGE while keeping the aspect ratio. */
function fitSize(media: Media) {
  if (!media.width || !media.height) return undefined;
  const scale = Math.min(
    1,
    MAX_IMAGE.width / media.width,
    MAX_IMAGE.height / media.height,
  );
  return {
    width: `${Math.round(media.width * scale)}px`,
    height: `${Math.round(media.height * scale)}px`,
  };
}

function MediaContent(props: {
  kind: string;
  media: Media;
  onOpenImage: (m: Media) => void;
}) {
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  const m = () => props.media;
  // A GIF or animated WebP shows a still frame until it should play (see the
  // "Animated images" setting): a still is small, a playing 4K GIF is not.
  const animatable = () =>
    (props.kind === "image" || props.kind === "sticker") && isAnimatable(m().mime);
  const [active, setActive] = createSignal(false);
  const mode = () => prefs().animatedImages;
  const playing = () => animatable() && (mode() === "always" || active());
  const boxSize = () => (props.kind === "sticker" ? STICKER_SIZE : true);
  const stillSrc = () =>
    m().thumb
      ? mediaUrl(m().thumb!, { mime: "image/jpeg" })
      : mediaUrl(m().src, { thumb: boxSize(), still: true, mime: m().mime });
  // Server thumbnails don't animate, so playing pictures are loaded in full.
  // Stickers are shown at most STICKER_SIZE px, so they get a smaller one.
  const imageSrc = () => {
    if (animatable()) return playing() ? mediaUrl(m().src, { mime: m().mime }) : stillSrc();
    return m().thumb
      ? mediaUrl(m().thumb!, { mime: "image/jpeg" })
      : mediaUrl(m().src, { thumb: boxSize(), mime: m().mime });
  };

  async function save() {
    setSaving(true);
    setError("");
    try {
      await saveMedia(m().src, m().filename);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Switch>
      <Match when={props.kind === "image" || props.kind === "sticker"}>
        <span
          class="image-wrap"
          onMouseEnter={() => mode() === "hover" && setActive(true)}
          onMouseLeave={() => mode() === "hover" && setActive(false)}
        >
          <button
            class={["image-button", { sticker: props.kind === "sticker" }]}
            onClick={() => props.kind === "image" && props.onOpenImage(m())}
            title={m().filename}
          >
            <img
              src={imageSrc()}
              alt={m().filename}
              style={fitSize(m())}
              loading="lazy"
              decoding="async"
            />
          </button>
          <Show when={animatable() && mode() !== "always"}>
            <button
              class={["gif-badge", { playing: playing() }]}
              title={mode() === "click" ? "Play or pause" : "Plays while hovered"}
              onClick={(e) => {
                e.stopPropagation();
                if (mode() === "click") setActive(!active());
              }}
            >
              {mode() === "click" && playing() ? "❚❚" : "GIF"}
            </button>
          </Show>
        </span>
      </Match>
      <Match when={props.kind === "video"}>
        {/* preload="none": media:// serves whole files, so "metadata" would
            download every video scrolled past. The sender's thumbnail stands in. */}
        <video
          class="video"
          controls
          preload="none"
          poster={
            m().thumb ? mediaUrl(m().thumb!, { mime: "image/jpeg" }) : undefined
          }
          src={mediaUrl(m().src, { mime: m().mime })}
        />
      </Match>
      <Match when={props.kind === "audio"}>
        <audio
          controls
          preload="none"
          src={mediaUrl(m().src, { mime: m().mime })}
        />
      </Match>
      <Match when={props.kind === "file"}>
        <div class="file-card">
          <span class="file-icon">📄</span>
          <span class="file-text">
            <strong>{m().filename}</strong>
            <span class="muted small">{formatSize(m().size)}</span>
          </span>
          <button onClick={save} disabled={saving()}>
            {saving() ? "Saving…" : "Save"}
          </button>
        </div>
        <Show when={error()}>
          <span class="error small">{error()}</span>
        </Show>
      </Match>
    </Switch>
  );
}

function ReplyQuote(props: {
  reply: NonNullable<EventItem["in_reply_to"]>;
  onOpenProfile: MessageActions["onOpenProfile"];
  onJump: MessageActions["onJumpToEvent"];
}) {
  const r = () => props.reply;
  return (
    <div class="reply-quote">
      <Show when={r().sender}>
        <button
          class="reply-jump"
          aria-label="Jump to replied message"
          onClick={() => props.onJump(r().event_id)}
        />
      </Show>
      <Show
        when={r().sender}
        fallback={
          <span class="muted small">
            {r().unavailable ? "Original message unavailable" : "Loading reply…"}
          </span>
        }
      >
        <button
          class="sender small user-link"
          onClick={(e) => props.onOpenProfile(r().sender!, e.currentTarget)}
        >
          {userName(r().sender!, r().sender_name)}
        </button>
        <span class="reply-body small">{r().body || "(attachment)"}</span>
      </Show>
    </div>
  );
}

/** A room event shown as a line of text; a phrase of it may link to a message. */
function StateEvent(props: {
  content: EventItem["content"];
  onJump: (eventId: string) => void;
  onOpenProfile: (userId: string, anchor: Element) => void;
}) {
  const who = () => {
    const { body, subject } = props.content;
    return subject && body.startsWith(subject.text) ? subject : null;
  };
  // The sentence after the person's name, with its message link if any.
  const rest = () => {
    const { body, link } = props.content;
    const s = who();
    const text = s ? body.slice(s.text.length) : body;
    const at = link ? text.indexOf(link.text) : -1;
    if (!link || at < 0) return null;
    return { before: text.slice(0, at), link, after: text.slice(at + link.text.length) };
  };
  const plainRest = () => {
    const s = who();
    return s ? props.content.body.slice(s.text.length) : props.content.body;
  };
  return (
    <div class="state-event">
      <Show when={who()}>
        {(s) => (
          <button class="user-link" title={s().user_id} onClick={(e) => props.onOpenProfile(s().user_id, e.currentTarget)}>
            {s().text}
          </button>
        )}
      </Show>
      <Show when={rest()} fallback={plainRest()}>
        {(p) => (
          <>
            {p().before}
            <button class="user-link" onClick={() => props.onJump(p().link.event_id)}>
              {p().link.text}
            </button>
            {p().after}
          </>
        )}
      </Show>
    </div>
  );
}

export default function Message(props: {
  event: EventItem;
  showSender: boolean;
  actions: MessageActions;
  /** Show preview cards for links (the room and the settings decide). */
  linkPreviews: boolean;
}) {
  const ev = () => props.event;
  const kind = () => ev().content.kind;
  // The three most used emoji, refreshed whenever the pointer enters a message.
  const [quick, setQuick] = createSignal(frequentEmoji(3));
  const canDelete = () =>
    !["redacted", "state"].includes(kind()) &&
    !!ev().item_ref &&
    (ev().is_own || (props.actions.permissions().can_redact_others && !!ev().event_id));
  const canReport = () =>
    !ev().is_own && !!ev().event_id && !["redacted", "state"].includes(kind());
  const [reporting, setReporting] = createSignal(false);
  const may = () => props.actions.permissions();
  const canReact = () =>
    !props.actions.readOnly && may().can_react && !!ev().item_ref && !["redacted", "utd"].includes(kind());
  const canReply = () => may().can_send && ev().can_reply && !!props.actions.onReply;
  const canEdit = () => may().can_send && ev().can_edit;
  const canThread = () =>
    // One that exists can still be read.
    (may().can_send || !!ev().thread) &&
    !!props.actions.onOpenThread &&
    !!ev().event_id &&
    !["redacted", "utd", "state"].includes(kind());

  const userSubject = () => ({
    userId: ev().sender,
    roomId: props.actions.roomId,
    name: ev().sender_name ?? undefined,
  });
  const isPinned = () => !!ev().event_id && props.actions.pinned().includes(ev().event_id!);
  const canPin = () =>
    props.actions.permissions().can_pin &&
    !!ev().event_id &&
    !["redacted", "utd", "state"].includes(kind());

  const failed = () => ev().send_state === "failed";
  /** The server has it: it can be linked to, forwarded and looked up. */
  const sent = () => !!ev().event_id && ev().send_state !== "sending" && !failed();
  const react = (key: string): MenuAction => ({
    label: `React with ${key}`,
    icon: () => key,
    checked: ev().reactions.some((r) => r.key === key && r.mine),
    onClick: () => props.actions.onReact(ev(), key),
  });

  /**
   * What can be done with the message, in groups. `at` is where the menu goes,
   * for the emoji picker; `link` and `selection` are what is under the pointer.
   */
  function menuItems(at: DOMRect, link: string | null = null, selection = ""): MenuItem[] {
    const { actions } = props;
    const { body, media } = ev().content;
    const entry = (on: boolean, Icon: typeof LinkIcon, item: MenuAction): MenuItem[] =>
      on ? [{ icon: () => <Icon size={18} />, ...item }] : [];
    const copy = "Could not copy";
    const groups: MenuItem[][] = [
      canReact()
        ? [
            {
              row: "React",
              entries: [
                ...frequentEmoji(5).map(react),
                { label: "More reactions", icon: () => <SmileIcon size={18} />, onClick: () => actions.onPickReaction(ev(), at) },
              ],
            },
          ]
        : [],
      [
        ...entry(failed(), RetryIcon, {
          label: "Retry",
          failed: "Could not retry",
          onClick: () => retrySend(actions.roomId, ev().item_ref!, actions.threadId ?? null),
        }),
        ...entry(canReply(), ReplyIcon, { label: "Reply", onClick: () => actions.onReply?.(ev()) }),
        ...entry(canThread(), ThreadIcon, { label: "Reply in thread", onClick: () => actions.onOpenThread?.(ev()) }),
        ...entry(canEdit(), PencilIcon, { label: "Edit", onClick: () => actions.onEdit(ev()) }),
      ],
      [
        ...entry(!!selection, CopyIcon, {
          label: "Copy selection",
          failed: copy,
          onClick: () => copyAndSay(selection, "Selection copied"),
        }),
        ...entry(!selection && !!body && COPYABLE_KINDS.includes(kind()), CopyIcon, {
          label: "Copy text",
          failed: copy,
          onClick: () => copyAndSay(body, "Text copied"),
        }),
        ...entry(!!link, LinkIcon, {
          label: "Copy link",
          failed: copy,
          onClick: () => copyAndSay(link!, "Link copied"),
        }),
        ...entry(sent(), ShareIcon, {
          label: "Copy message link",
          failed: "Could not copy the link",
          onClick: () => messageLink(actions.roomId, ev().event_id!).then((url) => copyAndSay(url, "Link copied")),
        }),
      ],
      [
        ...entry(canPin(), PinIcon, {
          label: isPinned() ? "Unpin" : "Pin",
          onClick: () => actions.onTogglePin(ev(), !isPinned()),
        }),
        ...entry(sent() && FORWARDABLE_KINDS.includes(kind()), ForwardIcon, {
          label: "Forward",
          onClick: () => openForward(actions.roomId, ev(), actions.threadId ?? null),
        }),
        ...entry(sent() && !!actions.onMarkUnread, EyeOffIcon, {
          label: "Mark as unread",
          onClick: () => actions.onMarkUnread?.(ev()),
        }),
      ],
      media && MEDIA_KINDS.includes(kind())
        ? [
            ...entry(true, DownloadIcon, {
              label: kind() === "image" || kind() === "sticker" ? "Save image" : "Save file",
              failed: "Could not save it",
              onClick: () => saveMedia(media.src, media.filename),
            }),
            ...entry(true, OpenOutsideIcon, {
              label: "Open externally",
              failed: "Could not open it",
              onClick: () => openMedia(media.src, media.filename),
            }),
          ]
        : [],
      [
        ...entry(sent(), CodeIcon, {
          label: "View source",
          onClick: () => openSource(actions.roomId, ev().event_id!, actions.threadId ?? null),
        }),
        ...entry(canReport(), AlertIcon, { label: "Report", onClick: () => setReporting(true) }),
      ],
      entry(canDelete() && !!actions.onDelete, TrashIcon, {
        label: "Delete",
        danger: true,
        onClick: () => actions.onDelete?.(ev()),
      }),
    ];
    return groups.filter((g) => g.length > 0).flatMap((g, i): MenuItem[] => (i > 0 ? ["separator", ...g] : g));
  }

  /** Right-click on the message. */
  function onContextMenu(e: MouseEvent) {
    const target = e.target as Element;
    // The webview's own menu can do more in a text field, such as pasting.
    if (target.closest("input, textarea, [contenteditable]")) return;
    const link = target.closest<HTMLAnchorElement>("a[href]");
    const { x, y } = menuPoint(e);
    const items = menuItems(new DOMRect(x, y, 0, 0), link?.href ?? null, selectedIn(e.currentTarget as Element));
    // No hover to show the time of a follow-up message: the sheet says when it was sent.
    if (isNarrow() || isTouch()) items.unshift({ heading: `${formatDay(ev().timestamp)}, ${formatTime(ev().timestamp)}` });
    if (isNarrow()) navigator.vibrate?.(10);
    openContextMenu(e, items);
  }

  /** The "More" button keeps the bar it is in on screen while its menu is open. */
  const [menuOpen, setMenuOpen] = createSignal(false);
  /**
   * So does the keyboard, anywhere in the message. Not with CSS: between two
   * elements nothing has the focus, and the bar would go before Tab gets to it.
   */
  const [keyboardIn, setKeyboardIn] = createSignal(false);
  function openMore(e: MouseEvent & { currentTarget: HTMLElement }) {
    const rect = e.currentTarget.getBoundingClientRect();
    setMenuOpen(true);
    openContextMenuAt(rect.left, rect.bottom + 4, menuItems(rect), {
      keyboard: e.detail === 0,
      onClose: () => setMenuOpen(false),
    });
  }

  /** Phones: drag a message sideways to reply to it. */
  let stopReplySwipe: (() => void) | undefined;
  onCleanup(() => stopReplySwipe?.());
  function watchReplySwipe(el: HTMLElement) {
    const REPLY_AT = 56;
    stopReplySwipe = swipe(el, {
        direction: "left",
        canStart: () => isNarrow() && canReply(),
        onMove: (d) => {
          el.style.setProperty("--swipe", `${-Math.min(d, 88)}px`);
          el.classList.toggle("swipe-armed", d >= REPLY_AT);
        },
        onEnd: (d, _v, cancelled) => {
          el.style.removeProperty("--swipe");
          el.classList.remove("swipe-armed");
          // Checked again: the rights can change while the finger is down.
          if (!cancelled && d >= REPLY_AT && canReply()) {
            navigator.vibrate?.(10);
            props.actions.onReply?.(ev());
          }
        },
      });
  }

  return (
    <Show
      when={kind() !== "state"}
      fallback={<StateEvent content={ev().content} onJump={props.actions.onJumpToEvent} onOpenProfile={props.actions.onOpenProfile} />}
    >
      <article
        ref={watchReplySwipe}
        // On a phone the actions bar is hidden until the keyboard reaches the message: give Tab a stop.
        tabindex={isNarrow() ? 0 : undefined}
        class={["message", { "group-start": props.showSender, "mentions-me": ev().mentions_me, own: ev().is_own }]}
        data-event-id={ev().event_id ?? undefined}
        onPointerEnter={() => setQuick(frequentEmoji(3))}
        onContextMenu={onContextMenu}
        onFocusIn={(e) => e.target.matches(":focus-visible") && setKeyboardIn(true)}
        onFocusOut={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeyboardIn(false);
        }}
      >
        <Show when={ev().in_reply_to}>
          {(reply) => (
            <ReplyQuote
              reply={reply()}
              onOpenProfile={props.actions.onOpenProfile}
              onJump={props.actions.onJumpToEvent}
            />
          )}
        </Show>
        <div class="message-row">
          <Show
            when={props.showSender}
            fallback={
              <time class="gutter-time" title={formatDay(ev().timestamp)}>
                {formatTime(ev().timestamp)}
              </time>
            }
          >
            <button
              class="avatar-button message-avatar"
              title={ev().sender}
              onContextMenu={(e) => {
                e.stopPropagation();
                openUserMenu(e, userSubject());
              }}
              onClick={(e) =>
                props.actions.onOpenProfile(ev().sender, e.currentTarget)
              }
            >
              <UserAvatar userId={ev().sender} name={ev().sender_name} src={ev().sender_avatar} size={40} />
            </button>
          </Show>
          <div class="message-content">
            <Show when={props.showSender}>
              <div class="message-meta">
                <button
                  class="sender user-link"
                  title={ev().sender}
                  onContextMenu={(e) => {
                    e.stopPropagation();
                    openUserMenu(e, userSubject());
                  }}
                  onClick={(e) =>
                    props.actions.onOpenProfile(ev().sender, e.currentTarget)
                  }
                >
                  {displayName(ev())}
                </button>
                <time title={formatDay(ev().timestamp)}>
                  {formatStamp(ev().timestamp)}
                </time>
                <Show when={ev().shield}>
                  {(shield) => (
                    <span class={`shield-badge ${shield().level}`} title={shield().text}>
                      <ShieldAlertIcon size={14} />
                    </span>
                  )}
                </Show>
                <Show when={isPinned()}>
                  <span class="pin-badge" title="Pinned message">
                    <PinIcon size={13} />
                  </span>
                </Show>
              </div>
            </Show>

            <div
              class={["message-body", {
                muted: ["redacted", "utd", "other"].includes(kind()),
                "is-notice": kind() === "notice",
                pending: ev().send_state === "sending",
                failed: ev().send_state === "failed",
              }]}
            >
              <Show when={ev().content.media && MEDIA_KINDS.includes(kind())}>
                <MediaContent
                  kind={kind()}
                  media={ev().content.media!}
                  onOpenImage={props.actions.onOpenImage}
                />
              </Show>
              <Show when={kind() === "poll" && ev().content.poll}>
                {(poll) => (
                  <PollCard poll={poll()} eventId={ev().event_id} isOwn={ev().is_own} actions={props.actions} />
                )}
              </Show>
              <Show when={kind() === "live_location" && ev().content.live}>
                {(live) => <LiveLocationCard place={ev().content.location} live={live()} title={ev().content.body} />}
              </Show>
              <Show when={kind() === "location" && ev().content.location}>
                {(place) => <LocationCard place={place()} title={ev().content.body} />}
              </Show>
              <Show when={ev().content.body && kind() !== "poll" && kind() !== "live_location" && !(kind() === "location" && ev().content.location)}>
                <div class="text-bubble">
                  <Show
                    when={kind() === "emote"}
                    fallback={
                      <MessageText
                        body={ev().content.body}
                        html={ev().content.html}
                        mentions={ev().mentions}
                        onOpenProfile={props.actions.onOpenProfile}
                      />
                    }
                  >
                    <em>
                      * {displayName(ev())}{" "}
                      <MessageText
                        body={ev().content.body}
                        html={ev().content.html}
                        mentions={ev().mentions}
                        onOpenProfile={props.actions.onOpenProfile}
                      />
                    </em>
                  </Show>
                  <Show when={ev().edited}>
                    <span class="muted small"> (edited)</span>
                  </Show>
                </div>
              </Show>
              <Show when={props.linkPreviews && kind() === "text" && ev().content.body}>
                <For each={firstLinks(ev().content.body)}>
                  {(url) => <LinkPreviewCard url={url} eventKey={ev().id} />}
                </For>
              </Show>
              <Show when={ev().send_state === "failed"}>
                <NotSent event={ev()} actions={props.actions} />
              </Show>
              <Show when={kind() === "utd"}>
                <RetryDecryption roomId={props.actions.roomId} />
              </Show>
            </div>

            <Show when={ev().read_by.length > 0}>
              <ReadBy roomId={props.actions.roomId} ids={ev().read_by} />
            </Show>

            <Show when={ev().thread}>
              {(t) => (
                <button
                  class="thread-chip"
                  title="Open thread"
                  onClick={() => props.actions.onOpenThread?.(ev())}
                >
                  <ThreadIcon size={14} />
                  <strong>
                    {t().reply_count} {t().reply_count === 1 ? "reply" : "replies"}
                  </strong>
                  <Show when={t().latest_body}>
                    <span class="thread-chip-latest">
                      {t().latest_sender
                        ? userName(t().latest_sender!, t().latest_sender_name)
                        : ""}
                      : {t().latest_body}
                    </span>
                  </Show>
                </button>
              )}
            </Show>

            <Show when={ev().reactions.length > 0}>
              <div class="reactions">
                <For each={ev().reactions}>
                  {(r) => (
                    <button
                      class={["reaction", { mine: r.mine }]}
                      disabled={props.actions.readOnly || (!may().can_react && !r.mine)}
                      title={r.senders.map((id) => userName(id)).join(", ")}
                      onClick={() => props.actions.onReact(ev(), r.key)}
                    >
                      {r.key} <span class="small">{r.count}</span>
                    </button>
                  )}
                </For>
                <Show when={canReact()}>
                  <button
                    class="reaction add-reaction"
                    title="Add a reaction"
                    onClick={(e) =>
                      props.actions.onPickReaction(
                        ev(),
                        e.currentTarget.getBoundingClientRect(),
                      )
                    }
                  >
                    +
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </div>

        <div class={["message-actions", { open: menuOpen() || keyboardIn() }]}>
          <Show when={canReact()}>
            <For each={quick()}>
              {(key) => (
                <button
                  class="quick-emoji"
                  title={`React with ${key}`}
                  onClick={() => props.actions.onReact(ev(), key)}
                >
                  {key}
                </button>
              )}
            </For>
            <button
              title="Add reaction"
              onClick={(e) =>
                props.actions.onPickReaction(
                  ev(),
                  e.currentTarget.getBoundingClientRect(),
                )
              }
            >
              <SmileIcon />
            </button>
          </Show>
          <Show when={canThread()}>
            <button
              title={ev().thread ? "Open thread" : "Create thread"}
              onClick={() => props.actions.onOpenThread?.(ev())}
            >
              <ThreadIcon />
            </button>
          </Show>
          <Show when={canReply()}>
            <button title="Reply" onClick={() => props.actions.onReply?.(ev())}>
              <ReplyIcon />
            </button>
          </Show>
          <Show when={canEdit()}>
            <button title="Edit" onClick={() => props.actions.onEdit(ev())}>
              <PencilIcon />
            </button>
          </Show>
          <Show when={canDelete() && props.actions.onDelete}>
            <button
              class="danger"
              title="Delete"
              onClick={() => props.actions.onDelete?.(ev())}
            >
              <TrashIcon />
            </button>
          </Show>
          <button title="More" aria-haspopup="menu" aria-expanded={menuOpen() ? "true" : "false"} onClick={openMore}>
            <MoreIcon />
          </button>
        </div>
        <Show when={reporting()}>
          <Portal>
            <ReportDialog
              roomId={props.actions.roomId}
              event={ev()}
              onClose={() => setReporting(false)}
            />
          </Portal>
        </Show>
      </article>
    </Show>
  );
}
