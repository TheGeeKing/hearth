// The part of the Linux driver that runs inside the page: it finds elements by what the specs
// ask for (role and name, text, label, placeholder, title, CSS) the way Playwright's locators
// do, and answers what the driver needs to act on them. WebKitGTK cannot be driven by Playwright,
// so `webdriver.ts` sends this file with every script (it defines `window.__e2e` once per page).
//
// A locator is a chain of steps, each narrowing what the one before found (see `Step` in
// webdriver.ts). Texts are `{ s, exact }` (a string) or `{ re, flags }` (a regular expression).
window.__e2e ??= (() => {
  const norm = (s) => s.replace(/\s+/g, " ").trim();

  /** Playwright's rule for a text given as a string: a case-insensitive substring, or the whole text. */
  const matcher = (pat, exact) => {
    if (pat.re !== undefined) {
      const re = new RegExp(pat.re, pat.flags);
      return (text) => re.test(text);
    }
    const want = norm(pat.s);
    return exact ? (text) => text === want : (text) => text.toLowerCase().includes(want.toLowerCase());
  };

  const style = (el) => getComputedStyle(el);

  /** Drawn: it takes room and is not `visibility: hidden`. */
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && style(el).visibility !== "hidden";
  };

  /** Left out of the accessibility tree: `display: none`, `visibility: hidden` or `aria-hidden`. */
  const hiddenFromRoles = (el) => {
    if (style(el).visibility === "hidden") return true;
    for (let e = el; e; e = e.parentElement) {
      if (e.getAttribute("aria-hidden") === "true" || style(e).display === "none") return true;
    }
    return false;
  };

  const IMPLICIT = {
    A: (el) => (el.hasAttribute("href") ? "link" : null),
    AREA: (el) => (el.hasAttribute("href") ? "link" : null),
    ARTICLE: () => "article",
    ASIDE: () => "complementary",
    BUTTON: () => "button",
    DATALIST: () => "listbox",
    DETAILS: () => "group",
    DIALOG: () => "dialog",
    FIELDSET: () => "group",
    FIGURE: () => "figure",
    FOOTER: () => "contentinfo",
    FORM: () => "form",
    H1: () => "heading",
    H2: () => "heading",
    H3: () => "heading",
    H4: () => "heading",
    H5: () => "heading",
    H6: () => "heading",
    HEADER: () => "banner",
    HR: () => "separator",
    IMG: (el) => (el.getAttribute("alt") === "" ? "presentation" : "img"),
    INPUT: (el) => {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (["button", "image", "reset", "submit"].includes(t)) return "button";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "number") return "spinbutton";
      if (t === "search") return el.hasAttribute("list") ? "combobox" : "searchbox";
      if (["email", "tel", "text", "url", ""].includes(t)) return el.hasAttribute("list") ? "combobox" : "textbox";
      return null;
    },
    LI: () => "listitem",
    MAIN: () => "main",
    MENU: () => "list",
    NAV: () => "navigation",
    OL: () => "list",
    OPTION: () => "option",
    OUTPUT: () => "status",
    PROGRESS: () => "progressbar",
    SECTION: (el) => (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : null),
    SELECT: (el) => (el.multiple || el.size > 1 ? "listbox" : "combobox"),
    SUMMARY: () => "button",
    TABLE: () => "table",
    TBODY: () => "rowgroup",
    TD: () => "cell",
    TEXTAREA: () => "textbox",
    TFOOT: () => "rowgroup",
    TH: () => "columnheader",
    THEAD: () => "rowgroup",
    TR: () => "row",
    UL: () => "list",
  };

  const roleOf = (el) => {
    const explicit = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
    if (explicit) return explicit;
    return (IMPLICIT[el.tagName] || (() => null))(el);
  };

  /** Roles whose name may come from what is inside them. */
  const NAME_FROM_CONTENT = new Set([
    "button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link", "menuitem",
    "menuitemcheckbox", "menuitemradio", "option", "radio", "row", "rowheader", "switch", "tab",
    "tooltip", "treeitem",
  ]);

  const BLOCK = (el) => {
    const d = style(el).display;
    return d !== "inline" && d !== "contents" && d !== "inline-block" && d !== "inline-flex";
  };

  /** The text of what is inside an element, as a screen reader would read it. */
  const contentName = (el, seen) => {
    let out = "";
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) out += node.textContent;
      else if (node.nodeType === Node.ELEMENT_NODE) {
        if (hiddenFromRoles(node)) continue;
        const inner = nameOf(node, seen, true);
        out += BLOCK(node) ? ` ${inner} ` : inner;
      }
    }
    return out;
  };

  /** The accessible name, simplified from the W3C algorithm: what the specs' roles need. */
  const nameOf = (el, seen = new Set(), inside = false) => {
    if (seen.has(el)) return "";
    seen.add(el);
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby && !inside) {
      const text = labelledby
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .map((e) => nameOf(e, seen, true))
        .join(" ");
      if (norm(text)) return norm(text);
    }
    const aria = el.getAttribute("aria-label");
    if (aria && norm(aria)) return norm(aria);
    const tag = el.tagName;
    if (tag === "IMG" || (tag === "INPUT" && el.type === "image")) {
      if (norm(el.getAttribute("alt") || "")) return norm(el.getAttribute("alt"));
    }
    if (el.labels && el.labels.length && !inside) {
      const text = [...el.labels].map((l) => contentName(l, seen)).join(" ");
      if (norm(text)) return norm(text);
    }
    if (tag === "INPUT" && ["button", "submit", "reset"].includes(el.type)) {
      return norm(el.value || (el.type === "submit" ? "Submit" : el.type === "reset" ? "Reset" : ""));
    }
    if (tag === "INPUT" || tag === "TEXTAREA") {
      if (inside) return "";
    } else {
      const role = roleOf(el);
      if (inside || (role && NAME_FROM_CONTENT.has(role)) || tag === "LABEL") {
        const text = norm(contentName(el, seen));
        if (text) return text;
      }
    }
    const title = el.getAttribute("title");
    if (title && norm(title)) return norm(title);
    const placeholder = el.getAttribute("placeholder");
    if (placeholder && !inside) return norm(placeholder);
    return "";
  };

  /** The text of an element as `getByText` reads it. */
  const textOf = (el) => {
    if (el.tagName === "INPUT" && ["button", "submit"].includes(el.type)) return norm(el.value);
    return norm(el.textContent || "");
  };

  const labelTexts = (el) => {
    const out = [];
    if (el.labels) for (const l of el.labels) out.push(norm(l.textContent || ""));
    const aria = el.getAttribute("aria-label");
    if (aria) out.push(norm(aria));
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      for (const id of by.split(/\s+/)) {
        const e = document.getElementById(id);
        if (e) out.push(norm(e.textContent || ""));
      }
    }
    return out;
  };

  const all = (root) => [...root.querySelectorAll("*")];

  /** The elements under `root` a step finds, in document order. */
  const step = (root, s) => {
    switch (s.k) {
      case "css": {
        let found = [...root.querySelectorAll(s.css)];
        if (s.has) found = found.filter((el) => query(s.has, [el]).length > 0);
        if (s.hasText) {
          const m = matcher(s.hasText, false);
          found = found.filter((el) => m(norm(el.textContent || "")));
        }
        return found;
      }
      case "role": {
        const m = s.name ? matcher(s.name, s.exact) : null;
        return all(root).filter(
          (el) => roleOf(el) === s.role && !hiddenFromRoles(el) && (!m || m(nameOf(el))),
        );
      }
      case "text": {
        const m = matcher(s.text, s.exact);
        const has = (el) => !["SCRIPT", "STYLE", "HEAD", "TITLE", "NOSCRIPT"].includes(el.tagName) && m(textOf(el));
        // The innermost: an element whose text matches, but no element in it does.
        return all(root).filter((el) => has(el) && ![...el.children].some(has));
      }
      case "title":
        return all(root).filter((el) => el.hasAttribute("title") && matcher(s.text, s.exact)(norm(el.getAttribute("title"))));
      case "placeholder":
        return all(root).filter(
          (el) => el.hasAttribute("placeholder") && matcher(s.text, s.exact)(norm(el.getAttribute("placeholder"))),
        );
      case "label":
        return all(root).filter((el) => labelTexts(el).some(matcher(s.text, s.exact)));
      case "first":
        return [];
      default:
        throw new Error(`unknown locator step ${s.k}`);
    }
  };

  /** What a chain of steps finds, starting from `roots` (the document when omitted). */
  const query = (chain, roots = [document]) => {
    let current = roots;
    for (const s of chain) {
      if (s.k === "first") {
        current = current.slice(0, 1);
        continue;
      }
      const next = new Set();
      for (const root of current) for (const el of step(root, s)) next.add(el);
      current = [...next];
      // Document order, whatever roots they came from.
      current.sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    }
    return current;
  };

  const checked = (el) => {
    if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) return el.checked;
    const a = el.getAttribute("aria-checked");
    if (a === "true") return true;
    if (a === "false" || a === null) return false;
    return a;
  };

  const disabled = (el) => {
    for (let e = el; e; e = e.parentElement) {
      if (e.matches(":disabled") || e.getAttribute("aria-disabled") === "true") return true;
    }
    return false;
  };

  /** What was seen of an element the last time it was asked about: its box and when. */
  const seenAt = new WeakMap();

  const target = (el, position) => {
    const r = el.getBoundingClientRect();
    return position ? [r.left + position.x, r.top + position.y] : [r.left + r.width / 2, r.top + r.height / 2];
  };

  /** Is the element ready to be clicked, and where? Not-ready answers say why, to be tried again. */
  const aim = (el, position) => {
    if (!visible(el)) return { ready: false, why: "it is not visible" };
    if (disabled(el)) return { ready: false, why: "it is disabled" };
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    const box = [r.left, r.top, r.width, r.height].join();
    const before = seenAt.get(el);
    seenAt.set(el, { box, at: performance.now() });
    // Not moving: the same box as 50 ms ago.
    if (!before || before.box !== box || performance.now() - before.at < 50) {
      return { ready: false, why: "it is moving" };
    }
    const [x, y] = target(el, position);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(el === hit || el.contains(hit))) {
      const what = hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).split(" ").join(".")}` : "nothing";
      return { ready: false, why: `${what} is in the way` };
    }
    return { ready: true, x, y };
  };

  /** Put text in a field as typing it all at once does. */
  const fill = (el, value) => {
    if (!visible(el)) return { ok: false, why: "it is not visible" };
    if (disabled(el) || el.readOnly) return { ok: false, why: "it is not editable" };
    el.focus();
    if (el.isContentEditable) {
      document.execCommand("selectAll");
      document.execCommand("insertText", false, value);
      return { ok: true };
    }
    if (!("value" in el)) return { ok: false, why: "it is not a field" };
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  };

  /** Choose the option of a `select` by its value or its label. */
  const select = (el, want) => {
    if (el.tagName !== "SELECT") return { ok: false, why: "it is not a select" };
    if (disabled(el)) return { ok: false, why: "it is disabled" };
    const wanted = typeof want === "string" ? { value: want, label: want } : want;
    const option = [...el.options].find(
      (o) => (wanted.value !== undefined && o.value === wanted.value) || (wanted.label !== undefined && norm(o.label) === norm(wanted.label)),
    );
    if (!option) return { ok: false, why: "it has no such option" };
    el.value = option.value;
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  };

  const strict = (els) => ({ strict: els.length });

  /** One question about a chain's element. The answer says how many elements matched. */
  const ask = (chain, what, arg) => {
    const els = query(chain);
    if (what === "count") return { n: els.length };
    if (what === "texts") return { n: els.length, v: els.map((el) => el.innerText) };
    if (els.length === 0) return { n: 0 };
    if (els.length > 1) return { n: els.length, ...strict(els) };
    const el = els[0];
    switch (what) {
      case "visible":
        return { n: 1, v: visible(el) };
      case "attribute":
        return { n: 1, v: el.getAttribute(arg) };
      case "text":
        return { n: 1, v: norm(el.textContent || "") };
      case "value":
        return { n: 1, v: "value" in el ? el.value : null };
      case "checked":
        return { n: 1, v: checked(el) };
      case "aim":
        return { n: 1, ...aim(el, arg) };
      case "fill":
        return { n: 1, ...fill(el, arg) };
      case "select":
        return { n: 1, ...select(el, arg) };
      case "focus":
        el.focus();
        return { n: 1, v: document.activeElement === el };
      default:
        throw new Error(`unknown question ${what}`);
    }
  };

  return { ask, query };
})();
