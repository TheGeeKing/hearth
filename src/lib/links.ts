/** Finding links in text a sender typed: with a scheme, with `www.`, or a bare domain. */

/**
 * Top-level domains a bare `name.tld` is accepted for. A short allowlist, not
 * the whole IANA list: that is what keeps `main.rs`, `setup.py` or `notes.md`
 * from becoming links. Links with a scheme or `www.` are not checked against it.
 */
const TLDS = new Set(
  (
    // Generic
    "com org net edu gov mil int info biz name pro mobi app dev page io ai co xyz online site " +
    "tech store shop blog cloud live news life world today space website link click email " +
    "social media chat group team wiki zone city codes tools systems network digital studio " +
    "design art agency club fun game games money bank fyi gg tv me ws " +
    // Country codes in common use (those that are also file extensions are left out)
    "us uk ca au nz ie de fr es it pt nl be ch at se no dk fi is pl cz sk hu ro bg gr tr ru ua " +
    "by lt lv ee si hr ba mk al jp cn kr tw hk sg in id my th vn ph pk bd lk ir il ae sa qa " +
    "eg za ng ke gh ma dz tn br ar cl pe ve uy mx co cu do pa cr gt eu la to fm ly sc gl cx"
  ).split(" "),
);

const SCHEME = String.raw`https?:\/\/[^\s<>"]+`;
const WWW = String.raw`(?<![\w.@/-])www\.[^\s<>"]+`;
const BARE = String.raw`(?<![\w.@/-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?(?:[/?#][^\s<>"]*)?(?![\w@-])`;
const URL_RE = new RegExp(`${SCHEME}|${WWW}|${BARE}`, "gi");

/** Where a link found in text leads: one without a scheme is https. */
export function hrefOf(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** The host of a link with no scheme, to look its TLD up. */
function tldOf(url: string): string {
  const host = url.split(/[/?#:]/, 1)[0];
  return host.slice(host.lastIndexOf(".") + 1).toLowerCase();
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
    const schemed = /^https?:\/\//i.test(url);
    if (schemed) {
      if (url.length <= "https://".length) continue;
    } else if (/^www\./i.test(url)) {
      if (url.length <= "www.x".length) continue;
    } else if (!TLDS.has(tldOf(url))) {
      continue;
    }
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ url });
    last = m.index + url.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
