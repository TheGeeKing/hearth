// Tagging people: matching room members against what follows an `@`, and
// turning the composer text into a body with real names plus the list of
// tagged users. The composer shows the viewer's private alias, but that must
// never leave this machine: `finalizeMentions` swaps it for the real name.
import { createSignal } from "solid-js";
import type { MentionInput, RoomMember } from "./api";
import { aliasOf, localpart } from "./people";

export type Candidate = {
  /** User ID, or null for `@room`. */
  userId: string | null;
  /** Text inserted in the composer (after the `@`): alias if set. */
  label: string;
  /** What others see: display name, else the localpart. */
  realName: string;
  /** Smaller line under the label. */
  detail: string;
  avatar: string | null;
};

/** A mention chosen in the popup and still possibly in the text. */
export type Chosen = { userId: string | null; label: string; realName: string };

export type Token = { start: number; query: string };

/** Ask the room's composer to tag someone (from a profile card or menu). */
export type MentionRequest = { userId: string; label: string; realName: string };
const [mentionRequest, setMentionRequest] = createSignal<MentionRequest | null>(null);
export { mentionRequest };
export const clearMentionRequest = () => setMentionRequest(null);
export const requestMention = (m: MentionRequest) => setMentionRequest({ ...m });

/** The `@word` being typed just before the caret, if any. */
export function tokenAt(text: string, caret: number): Token | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

export function candidateFor(member: RoomMember): Candidate {
  const realName = member.display_name || localpart(member.user_id);
  const alias = aliasOf(member.user_id);
  return {
    userId: member.user_id,
    label: alias || realName,
    realName,
    detail: alias ? `${realName} · ${member.user_id}` : member.user_id,
    avatar: member.avatar,
  };
}

/** Members matching `query` on alias, display name, localpart or user ID. */
export function matchMembers(
  members: RoomMember[],
  query: string,
  canMentionRoom: boolean,
  limit = 8,
): Candidate[] {
  const q = query.toLowerCase();
  const scored: { c: Candidate; score: number }[] = [];
  if (canMentionRoom && "room".startsWith(q)) {
    scored.push({
      c: { userId: null, label: "room", realName: "room", detail: "Notify everyone in this room", avatar: null },
      score: q ? 0 : 5,
    });
  }
  for (const member of members) {
    const names = [
      aliasOf(member.user_id),
      member.display_name,
      localpart(member.user_id),
    ]
      .filter((n): n is string => !!n)
      .map((n) => n.toLowerCase());
    let score = -1;
    if (!q) score = 10;
    else if (names.some((n) => n.startsWith(q))) score = 1;
    else if (names.some((n) => n.split(/[\s._-]+/).some((w) => w.startsWith(q)))) score = 2;
    else if (names.some((n) => n.includes(q)) || member.user_id.toLowerCase().includes(q)) score = 3;
    if (score >= 0) scored.push({ c: candidateFor(member), score });
  }
  scored.sort((a, b) => a.score - b.score || a.c.label.localeCompare(b.c.label));
  return scored.slice(0, limit).map((s) => s.c);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tag = (label: string, flags = "u") => new RegExp(`@${escapeRegExp(label)}(?![\\p{L}\\p{N}_])`, flags);

/** The chosen mentions whose `@label` is still in the text. */
export const stillIn = (text: string, chosen: Chosen[]) => chosen.filter((c) => tag(c.label).test(text));

/** The text with every `@from` turned into `@to`. */
export const relabel = (text: string, from: string, to: string) => text.replace(tag(from, "gu"), `@${to}`);

/**
 * The text to send and who it tags. Chosen mentions whose `@label` is no
 * longer in the text (deleted or edited) are dropped. Aliases are replaced
 * by real names.
 */
export function finalizeMentions(
  text: string,
  chosen: Chosen[],
  canMentionRoom: boolean,
): { body: string; mentions: MentionInput[]; room: boolean } {
  const present = stillIn(text, chosen).filter((c) => c.userId !== null);
  const byLabel = new Map(present.map((c) => [c.label, c]));
  let body = text;
  if (byLabel.size > 0) {
    const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp);
    const re = new RegExp(`@(${labels.join("|")})(?![\\p{L}\\p{N}_])`, "gu");
    body = text.replace(re, (_, label: string) => `@${byLabel.get(label)!.realName}`);
  }
  const seen = new Set<string>();
  const mentions: MentionInput[] = [];
  for (const c of present) {
    if (seen.has(c.userId!)) continue;
    seen.add(c.userId!);
    mentions.push({ user_id: c.userId!, text: `@${c.realName}` });
  }
  const room = canMentionRoom && /(^|\s)@room(?![\p{L}\p{N}_])/u.test(text);
  return { body, mentions, room };
}
