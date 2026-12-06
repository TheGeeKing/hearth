// Emoji data for the picker, from emojibase (bundled, loaded on first use),
// plus per-emoji usage counts and the preferred skin tone.

// Bundled as asset files and fetched, not imported as modules: an imported
// module stays in memory for good, while the fetched JSON is freed once
// mapped to the smaller `Emoji` list.
import dataUrl from "emojibase-data/en/data.json?url";
import shortcodesUrl from "emojibase-data/en/shortcodes/emojibase.json?url";
import githubCodesUrl from "emojibase-data/en/shortcodes/github.json?url";

export type Emoji = {
  /** The emoji itself, in the default skin tone. */
  unicode: string;
  label: string;
  /** Shortcodes, most familiar first (`joy`, `rofl`), as typed after `:`. */
  codes: string[];
  /** Lower-case search terms: label words, tags and shortcodes. */
  terms: string[];
  group: number;
  /** Skin tone variants 1-5 (light to dark), when the emoji has them. */
  skins?: string[];
};

export const GROUPS: { id: number; icon: string; name: string }[] = [
  { id: 0, icon: "😀", name: "Smileys & emotion" },
  { id: 1, icon: "👋", name: "People & body" },
  { id: 3, icon: "🐻", name: "Animals & nature" },
  { id: 4, icon: "🍔", name: "Food & drink" },
  { id: 5, icon: "✈️", name: "Travel & places" },
  { id: 6, icon: "⚽", name: "Activities" },
  { id: 7, icon: "💡", name: "Objects" },
  { id: 8, icon: "❤️", name: "Symbols" },
  { id: 9, icon: "🏳️", name: "Flags" },
];

/** A sample emoji per Unicode emoji version, to test what the system draws. */
const VERSION_SAMPLES: [number, string][] = [
  [12, "🥱"],
  [13, "🥲"],
  [14, "🫠"],
  [15, "🫨"],
  [16, "🫩"],
];

/** True if the system font draws this emoji in colour (not a blank box). */
function canDraw(emoji: string): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 24;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return true;
  ctx.font = "20px 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif";
  ctx.textBaseline = "top";
  ctx.fillText(emoji, 0, 0);
  const pixels = ctx.getImageData(0, 0, 24, 24).data;
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b, a] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
    if (a > 0 && (Math.abs(r - g) > 10 || Math.abs(g - b) > 10)) return true;
  }
  return false;
}

/** Newest emoji version the system can display (Windows 10 stops at 12). */
function supportedVersion(): number {
  let supported = 11;
  for (const [version, sample] of VERSION_SAMPLES) {
    if (!canDraw(sample)) break;
    supported = version;
  }
  return supported;
}

type RawEmoji = {
  emoji: string;
  label: string;
  hexcode: string;
  tags?: string[];
  group?: number;
  order?: number;
  version: number;
  skins?: { emoji: string; tone: number | number[]; version: number }[];
};

let cache: Promise<Emoji[]> | null = null;

export function loadEmoji(): Promise<Emoji[]> {
  cache ??= (async () => {
    const fetchJson = (url: string) => fetch(url).then((r) => r.json());
    // Don't cache a failure: reopening the picker retries.
    const retryable = <T,>(p: Promise<T>) =>
      p.catch((e) => {
        cache = null;
        throw e;
      });
    const [data, shortcodes, github] = await retryable(
      Promise.all([fetchJson(dataUrl), fetchJson(shortcodesUrl), fetchJson(githubCodesUrl)]),
    );
    const maxVersion = supportedVersion();
    const codes = shortcodes as Record<string, string | string[]>;
    const ghCodes = github as Record<string, string | string[]>;
    const list = (v: string | string[] | undefined) => (v === undefined ? [] : [v].flat());
    return (data as RawEmoji[])
      .filter((e) => e.group !== undefined && e.group !== 2 && e.version <= maxVersion)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((e) => {
        // GitHub's names first: they're the ones people know from Slack/Discord.
        const sc = [...new Set([...list(ghCodes[e.hexcode]), ...list(codes[e.hexcode])])];
        const skins = e.skins
          ?.filter((s) => typeof s.tone === "number" && s.version <= maxVersion)
          .sort((a, b) => (a.tone as number) - (b.tone as number))
          .map((s) => s.emoji);
        return {
          unicode: e.emoji,
          label: e.label,
          group: e.group!,
          codes: sc,
          terms: [
            ...e.label.toLowerCase().split(/[\s:,]+/),
            ...(e.tags ?? []),
            ...sc,
          ],
          skins: skins?.length === 5 ? skins : undefined,
        };
      });
  })();
  return cache;
}

export function searchEmoji(all: Emoji[], query: string): Emoji[] {
  const words = query.toLowerCase().replace(/:/g, "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return all;
  return all.filter((e) => words.every((w) => e.terms.some((t) => t.startsWith(w))));
}

/** The `:word` being typed just before the caret (2+ letters), if any. */
export function emojiTokenAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s):([a-z0-9_+-]{2,})$/i.exec(text.slice(0, caret));
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2].toLowerCase() };
}

/**
 * Emoji for `:query` completion. Shortcodes rank above label words and tags,
 * so `:joy` gives 😂 and `:rofl` gives 🤣 even though both carry each other's
 * name as a tag.
 */
export function matchEmoji(all: Emoji[], query: string, limit = 8): Emoji[] {
  const scored: { e: Emoji; score: number; len: number }[] = [];
  for (const e of all) {
    let score = -1;
    let len = 0;
    const exact = e.codes.indexOf(query);
    if (exact >= 0) score = exact; // the primary shortcode beats alternates
    else {
      const pre = e.codes.filter((c) => c.startsWith(query));
      if (pre.length > 0) {
        score = 10;
        len = Math.min(...pre.map((c) => c.length));
      } else if (e.terms.includes(query)) score = 20;
      else if (e.terms.some((t) => t.startsWith(query))) score = 21;
      else if (e.codes.some((c) => c.includes(query))) score = 22;
      else if (e.terms.some((t) => t.includes(query))) score = 23;
    }
    if (score >= 0) scored.push({ e, score, len });
  }
  scored.sort((a, b) => a.score - b.score || a.len - b.len);
  return scored.slice(0, limit).map((s) => s.e);
}

/** The emoji whose shortcode is exactly `code` (for `:sob:`). */
export function emojiByShortcode(all: Emoji[], code: string): Emoji | undefined {
  const c = code.toLowerCase();
  return all.find((e) => e.codes.includes(c));
}

// --- Per-device preferences (a convenience: losing them is harmless) ---

const USAGE_KEY = "emoji.usage";
const TONE_KEY = "emoji.skinTone";
/** Forget the least used emoji past this many, so storage stays small. */
const MAX_TRACKED = 200;

/** Shown before there's enough history to fill the "Frequently used" rows. */
const DEFAULT_FREQUENT = [
  "👍", "❤️", "😂", "😮", "😢", "🎉", "🔥", "👀", "🙏", "😊", "😍", "🤔",
  "😅", "😭", "👌", "👏", "💯", "✅", "😎", "🙌", "😉", "🤣", "😁", "🥳",
];

/** Emoji -> [times used, last used (ms)]. */
type Usage = Record<string, [number, number]>;

function loadUsage(): Usage {
  try {
    const raw = JSON.parse(localStorage.getItem(USAGE_KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const usage: Usage = {};
    for (const [emoji, v] of Object.entries(raw)) {
      if (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "number") {
        usage[emoji] = [v[0], v[1]];
      }
    }
    return usage;
  } catch {
    return {};
  }
}

/** Most used first; ties go to the most recently used. */
function ranked(usage: Usage): string[] {
  return Object.keys(usage).sort(
    (a, b) => usage[b][0] - usage[a][0] || usage[b][1] - usage[a][1],
  );
}

/**
 * The `count` most used emoji, padded with common defaults when the history
 * is short.
 */
export function frequentEmoji(count: number): string[] {
  // The same emoji can be stored with and without the U+FE0F variation
  // selector (they render identically), so compare without it.
  const norm = (e: string) => e.replace(/️/g, "");
  const seen = new Set<string>();
  const list: string[] = [];
  for (const e of [...ranked(loadUsage()), ...DEFAULT_FREQUENT]) {
    if (list.length >= count) break;
    const k = norm(e);
    if (seen.has(k)) continue;
    seen.add(k);
    list.push(e);
  }
  return list;
}

/** Count one use of an emoji (sent from the picker or as a reaction). */
export function rememberEmoji(emoji: string) {
  const usage = loadUsage();
  const [n] = usage[emoji] ?? [0, 0];
  usage[emoji] = [n + 1, Date.now()];
  const kept = ranked(usage).slice(0, MAX_TRACKED);
  try {
    localStorage.setItem(
      USAGE_KEY,
      JSON.stringify(Object.fromEntries(kept.map((e) => [e, usage[e]]))),
    );
  } catch {
    // Storage unavailable: counts just won't persist.
  }
}

/** 0 = default yellow, 1-5 = light to dark. */
export function skinTone(): number {
  try {
    const tone = Number(localStorage.getItem(TONE_KEY) ?? 0);
    return tone >= 0 && tone <= 5 ? tone : 0;
  } catch {
    return 0;
  }
}

export function setSkinTone(tone: number) {
  try {
    localStorage.setItem(TONE_KEY, String(tone));
  } catch {
    // Ignored, as above.
  }
}

export function withTone(emoji: Emoji, tone: number): string {
  return tone > 0 && emoji.skins ? emoji.skins[tone - 1] : emoji.unicode;
}
