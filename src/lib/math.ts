// Maths in messages (`data-mx-maths`): LaTeX drawn by KaTeX as MathML, which
// the webview renders itself, so no fonts or stylesheets are needed. KaTeX is
// loaded the first time a message has maths, to keep it out of the startup
// bundle.
import type katex from "katex";

let katexPromise: Promise<typeof katex> | null = null;

/** Longest LaTeX source drawn. The sanitizer enforces the same limit. */
export const MAX_MATH_CHARS = 2000;

/** Draw `latex` into `el`; on a parse error the source stays visible. */
export async function renderMath(el: HTMLElement, latex: string, display: boolean): Promise<void> {
  if (latex.length > MAX_MATH_CHARS) return;
  katexPromise ??= import("katex").then((m) => m.default);
  let k: typeof katex;
  try {
    k = await katexPromise;
  } catch {
    katexPromise = null; // try again next time
    return;
  }
  try {
    k.render(latex, el, {
      output: "mathml",
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: "ignore",
      maxExpand: 500,
      maxSize: 50,
    });
  } catch {
    // Not valid LaTeX: the fallback text stays.
  }
}
