/** Up to two letters for an avatar placeholder. */
export function initials(name: string): string {
  const clean = name.replace(/^[#@!]/, "").trim();
  const words = clean.split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : clean.slice(0, 2);
  return letters.toUpperCase() || "?";
}

/** Stable color derived from an ID, so a user or room keeps the same color. */
export function avatarColor(id: string): string {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 55% 45%)`;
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
