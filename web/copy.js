// The copy button on blocks that show text: a listing's lines without their numbers, a diff, a diagram's source.
/** @import { Action } from "./types.d.ts" */
import { esc } from "./markup.js";
import { ui } from "./state.js";

/** How long the button says what happened. */
const SHOWN_MS = 1500;

/** What each button copies, by its key. Filled as the page renders, because file and log blocks have no id to look up. @type {Map<string, string>} */
const texts = new Map();
let rerender = () => {};

/** @param {() => void} render */
export function initCopy(render) {
  rerender = render;
}

/** @param {string} key @param {string} text @param {string} hint what the copy holds, shown on hover */
export function copyButton(key, text, hint) {
  texts.set(key, text);
  const said = ui.copied?.key === key ? (ui.copied.ok ? "Copied" : "Copy failed") : "Copy";
  return `<button class="btn ghost copy" data-action="copy" data-key="${esc(key)}" title="${esc(hint)}">${said}</button>`;
}

/** @type {Record<string, Action>} */
export const actions = {
  async copy({ key }) {
    const text = texts.get(key);
    if (text === undefined) return false;
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    const said = (ui.copied = { key, ok });
    setTimeout(() => {
      if (ui.copied !== said) return;
      ui.copied = null;
      rerender();
    }, SHOWN_MS);
  },
};
