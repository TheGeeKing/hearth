/** Finding links in text a sender typed: with a scheme, with `www.`, or a bare domain. */

import { TLDS } from "./tlds";

/**
 * TLDs a bare `name.tld` is NOT linked for, because the same text is far more
 * often a file name or similar. They still link with a scheme or `www.`.
 * Remove an entry to start linking that TLD.
 */
export const EXCLUDED_TLDS: ReadonlySet<string> = new Set([
  "cc", // C++ source
  "java", // Java source
  "map", // source maps
  "md", // Markdown
  "ml", // OCaml source
  "mov", // QuickTime video
  "pl", // Perl source
  "pm", // Perl module
  "ps", // PostScript
  "py", // Python source
  "rs", // Rust source
  "sh", // shell script
  "so", // shared library
  "zip", // archive
]);

const SCHEME = String.raw`https?:\/\/[^\s<>"]+`;
// The server of a Matrix ID (`@alice:example.org`, `#room:example.org`) is not a link.
const NOT_ID_SERVER = String.raw`(?<![@#!][^\s:]*:)`;
const WWW = String.raw`(?<![\w.@/-])${NOT_ID_SERVER}www\.[^\s<>"]+`;
const BARE = String.raw`(?<![\w.@/-])${NOT_ID_SERVER}(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?(?:[/?#][^\s<>"]*)?(?![\w@-])`;
// Only the forms a Matrix link can have: "matrix:" alone is a word.
const MATRIX = String.raw`(?<![\w.@/-])matrix:(?:u|user|r|room|roomid)\/[^\s<>"]+`;
// A room address written as such: `#room:example.org`.
const ROOM = String.raw`(?<![\w.@#/-])#[^\s:#<>"%?/]+:(?:[a-z0-9-]+\.)+[a-z]{2,24}(?::\d{1,5})?(?![\w-])`;
const URL_RE = new RegExp(`${SCHEME}|${MATRIX}|${ROOM}|${WWW}|${BARE}`, "gi");

/** Where a link found in text leads: one without a scheme is https. */
export function hrefOf(url: string): string {
  if (url.startsWith("#")) return `https://matrix.to/#/${url}`;
  return /^(https?:\/\/|matrix:)/i.test(url) ? url : `https://${url}`;
}

/** The host of a link with no scheme, to look its TLD up. */
function tldOf(url: string): string {
  const host = url.split(/[/?#:]/, 1)[0];
  return host.slice(host.lastIndexOf(".") + 1).toLowerCase();
}

/** Whether a bare domain ending in this TLD is linked. */
function isLinkableTld(tld: string): boolean {
  return TLDS.has(tld) && !EXCLUDED_TLDS.has(tld);
}

/** Split plain text into text and links, leaving trailing punctuation out of the link. */
export function splitLinks(text: string): (string | { url: string })[] {
  const out: (string | { url: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    let url = m[0];
    // Sentence punctuation, and a closing bracket with no opening one inside the link.
    for (;;) {
      const c = url[url.length - 1];
      if (/[.,;:!?'"]/.test(c) || (c === ")" && !url.includes("("))) {
        url = url.slice(0, -1);
      } else break;
    }
    const schemed = /^(https?:\/\/|matrix:)/i.test(url);
    if (schemed) {
      if (url.length <= "https://".length) continue;
    } else if (url.startsWith("#")) {
      // A room address: its server is not looked up in the TLD list.
    } else if (/^www\./i.test(url)) {
      if (url.length <= "www.x".length) continue;
    } else if (!isLinkableTld(tldOf(url))) {
      continue;
    }
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ url });
    last = m.index + url.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
