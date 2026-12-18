import { appendFileSync, readFileSync } from "node:fs";
import type { Loc, Text, Ui } from "./ui-types";

/**
 * The driver of the Linux app. WebKitGTK is not something Playwright can attach to, so the
 * window is driven through WebKitWebDriver (W3C WebDriver): `Session` talks to it, and
 * `WebDriverUi` / `WebDriverLocator` give the specs the same words Playwright's page does
 * (`ui-types.ts`). Finding elements is `engine.js`, which runs in the page.
 */

const ENGINE = readFileSync(new URL("engine.js", import.meta.url), "utf8");

/** How long an action waits for its element to be there and ready (Playwright waits as long as the test). */
const ACTION_TIMEOUT = 30_000;
const POLL = 60;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** An error the driver answered with. */
export class WebDriverError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

/** W3C key names of the keys the specs press. */
const KEYS: Record<string, string> = {
  Enter: "\uE007",
  Escape: "\uE00C",
  Tab: "\uE004",
  Backspace: "\uE003",
  Delete: "\uE017",
  ArrowUp: "\uE013",
  ArrowDown: "\uE015",
  ArrowLeft: "\uE012",
  ArrowRight: "\uE014",
  Home: "\uE011",
  End: "\uE010",
  PageUp: "\uE00E",
  PageDown: "\uE00F",
  Shift: "\uE008",
  Control: "\uE009",
  Alt: "\uE00A",
  Meta: "\uE03D",
};

export class Session {
  private constructor(
    readonly port: number,
    readonly id: string,
  ) {}

  /** Open a session: WebKitWebDriver starts `binary` and waits for it to be ready to be driven. */
  static async start(port: number, binary: string, timeout = 120_000): Promise<Session> {
    const value = await call<{ sessionId: string }>(port, "POST", "/session", {
      capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary, args: [] } } },
    }, timeout);
    const session = new Session(port, value.sessionId);
    await session.request("POST", "/timeouts", { script: 30_000, pageLoad: 60_000, implicit: 0 });
    return session;
  }

  private request<T>(method: string, path: string, body?: unknown, timeout = 60_000): Promise<T> {
    return call<T>(this.port, method, `/session/${this.id}${path}`, body, timeout);
  }

  /** Run a script in the page. `arguments` are `args`; `return` what is wanted back. */
  execute<T>(script: string, args: unknown[] = []): Promise<T> {
    return this.request<T>("POST", "/execute/sync", { script, args });
  }

  /** Run a script that answers by calling the last of its `arguments`. */
  executeAsync<T>(script: string, args: unknown[] = [], timeout = 60_000): Promise<T> {
    return this.request<T>("POST", "/execute/async", { script, args }, timeout);
  }

  /** Ask the finder of `engine.js` about the element(s) of a locator. */
  ask(chain: Step[], what: string, arg?: unknown): Promise<Answer> {
    const script = `${ENGINE}\nreturn window.__e2e.ask(arguments[0], arguments[1], arguments[2]);`;
    return this.request<Answer>("POST", "/execute/sync", { script, args: [chain, what, arg ?? null] }, 10_000);
  }

  /** A real pointer click at a point of the page. */
  async click(x: number, y: number, button: "left" | "right" | "middle", count = 1): Promise<void> {
    if (button === "right") return this.rightClick(x, y);
    const b = { left: 0, middle: 1, right: 2 }[button];
    await this.request("POST", "/actions", {
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", duration: 0, origin: "viewport", x: Math.round(x), y: Math.round(y) },
            ...Array.from({ length: count }, () => [
              { type: "pointerDown", button: b },
              { type: "pointerUp", button: b },
            ]).flat(),
          ],
        },
      ],
    });
    await this.request("DELETE", "/actions");
  }

  /**
   * A right click. WebKitGTK's own right button is followed by a left `mouseup` and a `click`, which
   * the app answers as it does a left click (it opens the profile card): so the page is sent the
   * events a right click makes, in order.
   */
  private async rightClick(x: number, y: number): Promise<void> {
    await this.execute(
      `const [x, y] = arguments;
       const target = document.elementFromPoint(x, y);
       const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 2, buttons: 2 };
       target.dispatchEvent(new PointerEvent("pointerdown", init));
       target.dispatchEvent(new MouseEvent("mousedown", init));
       target.dispatchEvent(new MouseEvent("contextmenu", init));
       const up = { ...init, buttons: 0 };
       target.dispatchEvent(new PointerEvent("pointerup", up));
       target.dispatchEvent(new MouseEvent("mouseup", up));`,
      [Math.round(x), Math.round(y)],
    );
  }

  /** Press a key (`Enter`, `Control+a`, `a`) in what has the focus. */
  async press(key: string): Promise<void> {
    const parts = key.split("+").map((k) => KEYS[k] ?? k);
    const down = parts.map((value) => ({ type: "keyDown", value }));
    const up = [...parts].reverse().map((value) => ({ type: "keyUp", value }));
    await this.request("POST", "/actions", { actions: [{ type: "key", id: "keyboard", actions: [...down, ...up] }] });
    await this.request("DELETE", "/actions");
  }

  async close(): Promise<void> {
    await this.request("DELETE", "", undefined, 10_000).catch(() => {});
  }
}

async function call<T>(port: number, method: string, path: string, body: unknown, timeout: number): Promise<T> {
  const started = Date.now();
  // E2E_TRACE=<file> (relative to the repo) records every call: a worker killed by a timeout loses what it printed.
  const trace = (what: string) => {
    if (process.env.E2E_TRACE) {
      const args = JSON.stringify((body as { args?: unknown } | undefined)?.args ?? body ?? "").slice(0, 200);
      appendFileSync(process.env.E2E_TRACE, `[webdriver] ${started % 1_000_000} ${what} ${method} ${path.replace(/^\/session\/[^/]+/, "")} ${args}\n`);
    }
  };
  trace("->");
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  }).catch((e) => {
    if (e instanceof Error && e.name === "TimeoutError") throw new WebDriverError("timeout", `${method} ${path} took more than ${timeout} ms`);
    throw e;
  });
  const text = await res.text();
  trace(`<- ${Date.now() - started} ms ${text.slice(0, 80)}`);
  const json = text ? (JSON.parse(text) as { value: unknown }) : { value: null };
  if (!res.ok) {
    const e = json.value as { error?: string; message?: string };
    throw new WebDriverError(e?.error ?? String(res.status), e?.message ?? text);
  }
  return json.value as T;
}

/** What a locator is made of; `engine.js` finds the elements of a chain of these. */
type Pattern = { s: string; exact?: boolean } | { re: string; flags: string };
export type Step =
  | { k: "css"; css: string; has?: Step[]; hasText?: Pattern }
  | { k: "role"; role: string; name?: Pattern; exact?: boolean }
  | { k: "text" | "title" | "placeholder" | "label"; text: Pattern; exact?: boolean }
  | { k: "first" };

/** What `engine.js` answers: how many elements matched, and the answer for the one. */
export type Answer = {
  n: number;
  strict?: number;
  v?: unknown;
  ready?: boolean;
  ok?: boolean;
  why?: string;
  x?: number;
  y?: number;
};

const pattern = (text: Text): Pattern => (typeof text === "string" ? { s: text } : { re: text.source, flags: text.flags });

const show = (chain: Step[]): string =>
  chain
    .map((s) => {
      if (s.k === "first") return "first()";
      if (s.k === "css") return `locator(${JSON.stringify(s.css)}${s.has ? ", has" : ""}${s.hasText ? ", hasText" : ""})`;
      const text = (p: Pattern | undefined) => (p ? ("re" in p ? `/${p.re}/${p.flags}` : JSON.stringify(p.s)) : "");
      if (s.k === "role") return `getByRole(${JSON.stringify(s.role)}${s.name ? `, name ${text(s.name)}` : ""}${s.exact ? ", exact" : ""})`;
      return `getBy${s.k[0].toUpperCase()}${s.k.slice(1)}(${text(s.text)})`;
    })
    .join(".");

export class WebDriverLocator implements Loc {
  constructor(
    private readonly session: Session,
    readonly chain: Step[],
  ) {}

  private narrow(step: Step): WebDriverLocator {
    return new WebDriverLocator(this.session, [...this.chain, step]);
  }

  /** The locator as it reads in a message. */
  describe(): string {
    return show(this.chain);
  }

  getByRole(role: string, options: { name?: Text; exact?: boolean } = {}): Loc {
    return this.narrow({ k: "role", role, name: options.name === undefined ? undefined : pattern(options.name), exact: options.exact });
  }
  getByText(text: Text): Loc {
    return this.narrow({ k: "text", text: pattern(text) });
  }
  getByTitle(text: Text): Loc {
    return this.narrow({ k: "title", text: pattern(text) });
  }
  getByPlaceholder(text: Text): Loc {
    return this.narrow({ k: "placeholder", text: pattern(text) });
  }
  getByLabel(text: Text): Loc {
    return this.narrow({ k: "label", text: pattern(text) });
  }
  locator(selector: string, options: { has?: Loc; hasText?: Text } = {}): Loc {
    if (options.has && !(options.has instanceof WebDriverLocator)) throw new Error("`has` must be a locator of this window");
    return this.narrow({
      k: "css",
      css: selector,
      has: (options.has as WebDriverLocator | undefined)?.chain,
      hasText: options.hasText === undefined ? undefined : pattern(options.hasText),
    });
  }
  first(): Loc {
    return this.narrow({ k: "first" });
  }

  /** Ask the page once. More than one element is an error, as in Playwright. */
  async probe(what: string, arg?: unknown): Promise<Answer> {
    const answer = await this.session.ask(this.chain, what, arg);
    if (answer.strict) {
      throw new Error(`strict mode violation: ${this.describe()} resolved to ${answer.strict} elements`);
    }
    return answer;
  }

  /** Ask until `done` is satisfied by the answer, for an action. */
  private async ready(what: string, arg: unknown, done: (a: Answer) => boolean, action: string, timeout = ACTION_TIMEOUT): Promise<Answer> {
    const until = Date.now() + timeout;
    let why = "no element";
    for (;;) {
      try {
        const answer = await this.probe(what, arg);
        if (answer.n === 1 && done(answer)) return answer;
        why = answer.n === 0 ? "no element" : (answer.why ?? "not ready");
      } catch (e) {
        if (!(e instanceof WebDriverError)) throw e;
        why = e.message;
      }
      if (Date.now() > until) throw new Error(`${action} ${this.describe()}: ${why} after ${timeout} ms`);
      await sleep(POLL);
    }
  }

  async click(options: { button?: "left" | "right" | "middle"; position?: { x: number; y: number }; timeout?: number } = {}): Promise<void> {
    const aim = await this.ready("aim", options.position ?? null, (a) => a.ready === true, "click", options.timeout);
    await this.session.click(aim.x!, aim.y!, options.button ?? "left");
  }

  async dblclick(): Promise<void> {
    const aim = await this.ready("aim", null, (a) => a.ready === true, "dblclick");
    await this.session.click(aim.x!, aim.y!, "left", 2);
  }

  async check(): Promise<void> {
    await this.setChecked(true);
  }

  async selectOption(option: { label?: string; value?: string }): Promise<void> {
    await this.ready("select", option, (a) => a.ok === true, "selectOption");
  }

  async fill(value: string): Promise<void> {
    await this.ready("fill", value, (a) => a.ok === true, "fill");
  }

  async press(key: string): Promise<void> {
    await this.ready("focus", null, (a) => a.v === true, "press");
    await this.session.press(key);
  }

  async setChecked(checked: boolean): Promise<void> {
    const now = (await this.ready("checked", null, () => true, "setChecked")).v;
    if (now === checked) return;
    await this.click();
    const after = (await this.probe("checked")).v;
    if (after !== checked) throw new Error(`setChecked ${this.describe()}: the state did not change`);
  }

  async isVisible(): Promise<boolean> {
    return (await this.probe("visible")).v === true;
  }

  async allInnerTexts(): Promise<string[]> {
    return (await this.probe("texts")).v as string[];
  }

  async count(): Promise<number> {
    return (await this.probe("count")).n;
  }
}

/** The window of a Linux instance. */
export class WebDriverUi implements Ui {
  private readonly top: WebDriverLocator;

  constructor(readonly session: Session) {
    this.top = new WebDriverLocator(session, []);
  }

  getByRole: Ui["getByRole"] = (role, options) => this.top.getByRole(role, options);
  getByText: Ui["getByText"] = (text) => this.top.getByText(text);
  getByTitle: Ui["getByTitle"] = (text) => this.top.getByTitle(text);
  getByPlaceholder: Ui["getByPlaceholder"] = (text) => this.top.getByPlaceholder(text);
  getByLabel: Ui["getByLabel"] = (text) => this.top.getByLabel(text);
  locator: Ui["locator"] = (selector, options) => this.top.locator(selector, options);
  keyboard = { press: (key: string) => this.session.press(key) };
}
