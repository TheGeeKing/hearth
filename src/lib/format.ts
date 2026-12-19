const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const DRAWABLE = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

/**
 * Up to two letters for an avatar placeholder. An emoji or an accented letter
 * counts as one, however many code points it has; punctuation doesn't count.
 */
export function initials(name: string): string {
  const words = name
    .split(/\s+/)
    .map((word) => [...graphemes.segment(word)].map((g) => g.segment).filter((g) => DRAWABLE.test(g)))
    .filter((word) => word.length > 0);
  const letters = words.length > 1 ? [words[0][0], words[1][0]] : (words[0]?.slice(0, 2) ?? []);
  return letters.join("").toUpperCase() || "?";
}

/** Stable color derived from an ID, so a user or room keeps the same color. */
export function avatarColor(id: string): string {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} ${SATURATION}% ${lightnessFor(hue)}%)`;
}

const SATURATION = 55;

/** Relative luminance of an HSL colour, as WCAG defines it. */
function luminance(hue: number, saturation: number, lightness: number): number {
  const s = saturation / 100;
  const l = lightness / 100;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}

/**
 * The lightest colour of this hue that the white initials on it can still be read
 * on (4.5 to 1): a yellow or a green is far lighter than a blue at the same lightness.
 */
function lightnessFor(hue: number): number {
  let lightness = 45;
  while (lightness > 28 && 1.05 / (luminance(hue, SATURATION, lightness) + 0.05) < 4.5) lightness--;
  return lightness;
}

/**
 * Accept "alice", "@alice" or "@alice:server.org". Short forms get the
 * server of our own user ID.
 */
export function normalizeUserId(input: string, ownUserId: string): string {
  const value = input.trim();
  if (value.includes(":")) return value.startsWith("@") ? value : `@${value}`;
  const server = ownUserId.split(":").slice(1).join(":");
  return `@${value.replace(/^@/, "")}:${server}`;
}

export function formatSize(bytes: number | null): string {
  if (bytes == null) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/** Discord-style header stamp: "Today at 14:32", "Yesterday at …", or a date. */
export function formatStamp(ms: number): string {
  const date = new Date(ms);
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(new Date()) - dayStart(date)) / 86_400_000);
  if (days === 0) return `Today at ${formatTime(ms)}`;
  if (days === 1) return `Yesterday at ${formatTime(ms)}`;
  return `${date.toLocaleDateString()} ${formatTime(ms)}`;
}

/** Room-list stamp: the time today, "Yesterday", the weekday this week, else a short date. */
export function formatShort(ms: number): string {
  const date = new Date(ms);
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(new Date()) - dayStart(date)) / 86_400_000);
  if (days <= 0) return formatTime(ms);
  if (days === 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString(undefined, { weekday: "short" });
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
