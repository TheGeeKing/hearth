import { afterEach, describe, expect, it, vi } from "vitest";
import { avatarColor, formatSize, formatStamp, initials, normalizeUserId } from "./format";

describe("initials", () => {
  it("uses the first letters of the first two words", () => {
    expect(initials("ada lovelace")).toBe("AL");
    expect(initials("Grace Brewster Hopper")).toBe("GB");
  });
  it("uses two letters of a single word and drops room/user sigils", () => {
    expect(initials("#general")).toBe("GE");
    expect(initials("@bob")).toBe("BO");
  });
  it("falls back to a question mark", () => {
    expect(initials("  ")).toBe("?");
    expect(initials("(…)")).toBe("?");
  });
  it("counts an emoji or a combined character as one", () => {
    expect(initials("\u{1F469}\u200D\u{1F33E} farm")).toBe("\u{1F469}\u200D\u{1F33E}F");
    expect(initials("\u{1F1EB}\u{1F1F7}")).toBe("\u{1F1EB}\u{1F1F7}");
    expect(initials("e\u0301lan")).toBe("E\u0301L");
  });
  it("ignores brackets and punctuation", () => {
    expect(initials("(Maya) Lopez")).toBe("ML");
    expect(initials("[ada] - lovelace")).toBe("AL");
    expect(initials("O'Brien")).toBe("OB");
  });
});

describe("avatarColor", () => {
  it("is stable per id and differs between ids", () => {
    expect(avatarColor("@a:x")).toBe(avatarColor("@a:x"));
    expect(avatarColor("@a:x")).not.toBe(avatarColor("@b:x"));
    expect(avatarColor("@a:x")).toMatch(/^hsl\(\d+ 55% \d+%\)$/);
  });

  it("keeps white initials readable on every hue", () => {
    // Worked out here from the hue and lightness, not with the code under test.
    const contrast = (color: string) => {
      const [hue, , lightness] = color.match(/\d+/g)!.map(Number);
      const s = 0.55;
      const l = lightness / 100;
      const [r, g, b] = [0, 8, 4].map((n) => {
        const k = (n + hue / 30) % 12;
        const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
    };
    const seen = new Set<number>();
    for (let i = 0; seen.size < 300 && i < 20000; i++) {
      const color = avatarColor(`@user${i}:matrix.org`);
      seen.add(Number(color.match(/\d+/)![0]));
      expect(contrast(color), color).toBeGreaterThanOrEqual(4.5);
    }
    expect(seen.size).toBeGreaterThan(200);
  });
});

describe("normalizeUserId", () => {
  it("expands short forms with our own server", () => {
    expect(normalizeUserId("alice", "@me:matrix.org")).toBe("@alice:matrix.org");
    expect(normalizeUserId("@alice", "@me:matrix.org")).toBe("@alice:matrix.org");
  });
  it("keeps a full id, adding a missing @", () => {
    expect(normalizeUserId("alice:other.org", "@me:matrix.org")).toBe("@alice:other.org");
    expect(normalizeUserId(" @alice:other.org ", "@me:matrix.org")).toBe("@alice:other.org");
  });
  it("keeps a server with a port", () => {
    expect(normalizeUserId("alice", "@me:localhost:8008")).toBe("@alice:localhost:8008");
  });
});

describe("formatSize", () => {
  it("scales units", () => {
    expect(formatSize(null)).toBe("");
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(1023)).toBe("1023 B");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatSize(1024 ** 4)).toBe("1024.0 GB");
  });
});

describe("formatStamp", () => {
  afterEach(() => vi.useRealTimers());
  it("says Today, Yesterday, then a date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 10, 15, 0));
    expect(formatStamp(new Date(2026, 5, 10, 9, 5).getTime())).toMatch(/^Today at /);
    expect(formatStamp(new Date(2026, 5, 9, 23, 59).getTime())).toMatch(/^Yesterday at /);
    const older = formatStamp(new Date(2026, 5, 1, 9, 5).getTime());
    expect(older).not.toMatch(/Today|Yesterday/);
  });
});
