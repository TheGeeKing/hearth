import type { Page } from "@playwright/test";

/**
 * What the specs use of a window, and nothing more: on Windows it is Playwright's own `Page`
 * and `Locator` (they have all of it), on Linux the driver of `webdriver.ts` has it. A spec
 * that needs more adds it here and to both.
 */

export type Text = string | RegExp;

export interface Loc {
  getByRole(role: string, options?: { name?: Text; exact?: boolean }): Loc;
  getByText(text: Text): Loc;
  getByTitle(text: Text): Loc;
  getByPlaceholder(text: Text): Loc;
  getByLabel(text: Text): Loc;
  locator(selector: string, options?: { has?: Loc; hasText?: Text }): Loc;
  first(): Loc;
  click(options?: { button?: "left" | "right" | "middle"; position?: { x: number; y: number }; timeout?: number }): Promise<void>;
  dblclick(): Promise<void>;
  check(): Promise<void>;
  selectOption(option: { label?: string; value?: string }): Promise<unknown>;
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  setChecked(checked: boolean): Promise<void>;
  isVisible(): Promise<boolean>;
  count(): Promise<number>;
  allInnerTexts(): Promise<string[]>;
}

/** The window: the places to look for an element. */
export interface Ui {
  getByRole: Loc["getByRole"];
  getByText: Loc["getByText"];
  getByTitle: Loc["getByTitle"];
  getByPlaceholder: Loc["getByPlaceholder"];
  getByLabel: Loc["getByLabel"];
  locator: Loc["locator"];
  keyboard: { press(key: string): Promise<void> };
}

export type Timeout = { timeout?: number };

/** What `expect` says of a `Loc` (see `expect.ts`). */
export interface LocAssertions {
  not: LocAssertions;
  toBeVisible(options?: Timeout): Promise<void>;
  toHaveCount(count: number, options?: Timeout): Promise<void>;
  toContainText(text: Text, options?: Timeout): Promise<void>;
  toHaveValue(value: Text, options?: Timeout): Promise<void>;
  toHaveAttribute(name: string, value: Text, options?: Timeout): Promise<void>;
  toBeChecked(options?: Timeout): Promise<void>;
}

// Playwright's page must be a `Ui`: if its methods change, this stops compiling.
export const playwrightIsUi = (page: Page): Ui => page;
