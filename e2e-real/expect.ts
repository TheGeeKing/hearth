import { expect as base } from "@playwright/test";
import type { Loc, LocAssertions, Text, Timeout } from "./ui-types";
import { WebDriverLocator, type Answer } from "./webdriver";

/** `expect.timeout` of playwright.real.config.ts. */
const EXPECT_TIMEOUT = 20_000;
const POLL = 100;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const isText = (want: Text, got: unknown): boolean =>
  typeof got === "string" && (typeof want === "string" ? got === want : want.test(got));

const say = (want: Text) => (typeof want === "string" ? JSON.stringify(want) : String(want));

/**
 * What a locator of the Linux driver is expected to be, the way Playwright's assertions say it: asked again
 * until it is so (or, with `.not`, until it is not), for up to the timeout.
 */
function locatorAssertions(loc: WebDriverLocator, message: string | undefined, negate = false): LocAssertions {
  const check = async (
    what: string,
    ask: () => Promise<Answer>,
    holds: (a: Answer) => boolean,
    expected: string,
    options: Timeout = {},
  ) => {
    const until = Date.now() + (options.timeout ?? EXPECT_TIMEOUT);
    let last = "";
    for (;;) {
      const answer = await ask();
      if (holds(answer) !== negate) return;
      last = answer.n === 0 ? "no element" : `received ${JSON.stringify(answer.v)}`;
      if (Date.now() > until) {
        throw new Error(
          `${message ? `${message}\n` : ""}expect(${loc.describe()}).${negate ? "not." : ""}${what} failed\n` +
            `Expected${negate ? " not" : ""}: ${expected}\n${last}`,
        );
      }
      await sleep(POLL);
    }
  };
  return {
    get not() {
      return locatorAssertions(loc, message, !negate);
    },
    toBeVisible: (o) => check("toBeVisible", () => loc.probe("visible"), (a) => a.v === true, "visible", o),
    toHaveCount: (n, o) => check("toHaveCount", () => loc.probe("count"), (a) => a.n === n, String(n), o),
    toContainText: (want, o) =>
      check("toContainText", () => loc.probe("text"), (a) => a.n === 1 && typeof a.v === "string" && (typeof want === "string" ? a.v.includes(want.replace(/\s+/g, " ").trim()) : want.test(a.v)), say(want), o),
    toHaveValue: (want, o) => check("toHaveValue", () => loc.probe("value"), (a) => a.n === 1 && isText(want, a.v), say(want), o),
    toHaveAttribute: (name, want, o) =>
      check("toHaveAttribute", () => loc.probe("attribute", name), (a) => a.n === 1 && isText(want, a.v), `${name}=${say(want)}`, o),
    toBeChecked: (o) => check("toBeChecked", () => loc.probe("checked"), (a) => a.v === true, "checked", o),
  };
}

type Expect = {
  <T>(actual: T, message?: string): 0 extends 1 & T ? ReturnType<typeof base<T>> : [T] extends [Loc] ? LocAssertions : ReturnType<typeof base<T>>;
} & typeof base;

/**
 * Playwright's `expect`, which also knows the locators of the Linux driver. The specs use it
 * for what they look at in the window: on Windows those are Playwright's own locators and go
 * to Playwright's assertions, on Linux they are `WebDriverLocator`s.
 */
export const expect: Expect = Object.assign(
  (actual: unknown, message?: string) =>
    actual instanceof WebDriverLocator ? locatorAssertions(actual, message) : base(actual, message),
  base,
) as unknown as Expect;
