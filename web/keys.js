// Keys for answering a board without the mouse. One answer block at a time is the cursor: J and K move it, and a key
// acts on that block by clicking the control the user would have clicked, so a key and a click can never differ.
// `answers.js` draws the cursor and the hint beside each control it has a key for. Single keys are off while the
// user types in a field, and Escape leaves the field.
import { ui } from "./state.js";

/** The keys that click one control of the cursor's block, and how to find it there. @type {Record<string, string>} */
const CONTROLS = {
  y: '[data-action="approve"][data-value="yes"]',
  c: '[data-action="approve"][data-value="change"]',
  x: '[data-action="approve"][data-value="no"]',
  s: '.skip, [data-action="queue-text"][data-skips]',
};

/** @param {EventTarget | null} t */
const typing = (t) => t instanceof HTMLElement && (t.isContentEditable || /^(TEXTAREA|INPUT|SELECT)$/.test(t.tagName));

/**
 * @param {HTMLElement} root  Where the boards are drawn.
 * @param {HTMLElement} sheet  The list of keys, shown on `?`.
 * @param {() => void} render
 */
export function initKeys(root, sheet, render) {
  /** The open answer blocks of the shown board, in the order the page shows them. Folded rows and hidden views are left out. */
  const blocks = () => /** @type {HTMLElement[]} */ ([...root.querySelectorAll(".board:not([hidden]) section.block.answer")]).filter((b) => !b.closest("section.view[hidden]"));
  const cursor = () => blocks().find((b) => b.id === `b-${ui.cursor}`);
  const click = (/** @type {Element | null | undefined} */ el) => el instanceof HTMLElement && !(/** @type {HTMLButtonElement} */ (el).disabled) && (el.click(), true);

  /** Moves the cursor a block forward or back. With no cursor, J takes the first block and K the last. @param {1 | -1} step */
  function move(step) {
    const all = blocks();
    if (!all.length) return;
    const at = all.findIndex((b) => b.id === `b-${ui.cursor}`);
    const next = all[at < 0 ? (step > 0 ? 0 : all.length - 1) : Math.min(all.length - 1, Math.max(0, at + step))];
    ui.cursor = next.id.slice(2);
    render();
    root.querySelector(`[id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  // A click in a block makes it the cursor, so the keys follow the mouse. The render waits for the click to finish,
  // since redrawing under it would lose a label's click on its checkbox.
  root.addEventListener("click", (e) => {
    const block = /** @type {HTMLElement} */ (e.target).closest?.("section.block.answer");
    if (!block || block.id === `b-${ui.cursor}`) return;
    ui.cursor = block.id.slice(2);
    setTimeout(render);
  }, true);

  sheet.addEventListener("click", (e) => {
    if (e.target === sheet || /** @type {HTMLElement} */ (e.target).closest("[data-close]")) sheet.hidden = true;
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!sheet.hidden) sheet.hidden = true;
      else if (typing(e.target)) /** @type {HTMLElement} */ (e.target).blur();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === "?") return void (sheet.hidden = !sheet.hidden);
    if (!sheet.hidden) return;

    // An open menu of work item changes takes the letter of one of its items.
    const menu = root.querySelector(".wk-menu");
    if (menu) return void (click(menu.querySelector(`[data-hot="${CSS.escape(key)}"]`)) && e.preventDefault());

    if (key === "j" || key === "k") return void (e.preventDefault(), move(key === "j" ? 1 : -1));
    if (key === "m") {
      const box = /** @type {HTMLElement | null} */ (root.querySelector(".board:not([hidden]) .message-box"));
      return void (box && (e.preventDefault(), box.focus()));
    }

    const block = cursor();
    if (!block) return;
    let done = false;
    if (/^[1-9]$/.test(key)) {
      // A decision's option is a button, and a checklist's is a label over its checkbox.
      const opt = block.querySelectorAll(".opt")[Number(key) - 1];
      done = click(opt?.matches("label") ? opt.querySelector("input") : opt);
    } else if (CONTROLS[key]) {
      done = click(block.querySelector(CONTROLS[key]));
    } else if (key === "n") {
      const note = /** @type {HTMLElement | null} */ (block.querySelector("textarea.note"));
      done = note ? (note.focus(), true) : click(block.querySelector('[data-action="note-open"]'));
    } else if (key === "Enter" && e.target === document.body) {
      // Enter queues a checklist's picks, and puts the caret in a question's box.
      const text = /** @type {HTMLElement | null} */ (block.querySelector("textarea.answer-text"));
      done = text ? (text.focus(), true) : click(block.querySelector('[data-action="queue-checks"]'));
    }
    if (done) e.preventDefault();
  });
}
