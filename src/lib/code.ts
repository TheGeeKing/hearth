// Fenced code blocks in message text: finding them, and highlighting them with
// highlight.js (its "common" bundle: the ~40 most used languages).
import hljs from "highlight.js/lib/common";

export type Segment =
  | { kind: "text"; text: string }
  | { kind: "code"; lang: string; code: string };

// ```lang, optional trailing spaces, newline, code, closing ``` on its own line.
const FENCE_RE = /^```([\w+#.-]*)[^\S\n]*\n([\s\S]*?)\n?^```[^\S\n]*$/gm;

/** Split a body into plain text and fenced code blocks. */
export function splitFences(body: string): Segment[] {
  if (!body.includes("```")) return [{ kind: "text", text: body }];
  const out: Segment[] = [];
  let last = 0;
  for (const m of body.matchAll(FENCE_RE)) {
    // The newline before the fence and the one after it belong to the block.
    let before = body.slice(last, m.index);
    if (before.endsWith("\n")) before = before.slice(0, -1);
    if (before) out.push({ kind: "text", text: before });
    out.push({ kind: "code", lang: m[1].toLowerCase(), code: m[2] });
    last = m.index + m[0].length;
    if (body[last] === "\n") last++;
  }
  const rest = body.slice(last);
  if (rest) out.push({ kind: "text", text: rest });
  return out.length > 0 ? out : [{ kind: "text", text: body }];
}

/**
 * HTML of `code` highlighted as `tag`, or null when the language is unknown
 * (the block then shows as plain text). highlight.js escapes its output.
 */
export function highlightHtml(code: string, tag: string): string | null {
  if (!tag || !hljs.getLanguage(tag)) return null;
  try {
    return hljs.highlight(code, { language: tag, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}
