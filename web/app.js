// The page's entry. Agents never write any of this; they write markdown blocks. This module wires the pieces: it
// holds the one `render`, routes clicks and typing to the handlers each module exports, and listens to the server.
//
// Every push re-renders the whole page from `ui.view`. That measured 12 ms for 13,000 nodes, so nothing is patched
// in place. `render` carries what a rebuild would lose: focus and selection, each column's scroll, and mockup frames.
/** @import { Action, InputHandler } from "./types.d.ts" */
import { connect, sendQueued } from "./api.js";
import { parkFrames, placeFrames, initFrames } from "./blocks/html.js";
import { blockActions, blockInputs } from "./blocks/index.js";
import { initWork } from "./blocks/work.js";
import { drawDiagrams } from "./blocks/mermaid.js";
import * as board from "./board.js";
import * as copy from "./copy.js";
import { emptyState } from "./markup.js";
import { draft, liveTabs, ui } from "./state.js";
import { initTabs, ordered, pickTab, tabButton } from "./tabs.js";
import { initKeys } from "./keys.js";
import { initTheme } from "./theme.js";

const el = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const root = el("root");
const sendBtn = /** @type {HTMLButtonElement} */ (el("send"));
const conn = el("conn");
const summary = el("summary");
const connText = el("conn-text");
const tabBar = el("tabs");
const strip = el("strip");
/** Whether the event stream is up. While it is down nothing can be sent, so Send is off and a strip says so. */
let live = true;

/** Clicks on `data-action`, by action name. A block's actions live in its module under blocks/. @type {Record<string, Action>} */
const ACTIONS = { ...blockActions, ...board.actions, ...copy.actions };
/** Typing in `data-field`, by field name. @type {Record<string, InputHandler>} */
const INPUTS = { ...blockInputs, ...board.inputs };

// The page does not scroll; each tab's columns do, and neither a re-render nor a tab switch may reset them.
// A hidden column reads as 0, so only the shown tab's columns are recorded.
/** @type {Map<string, number>} */
const scrolls = new Map();
const scrollers = () => /** @type {HTMLElement[]} */ ([...root.querySelectorAll("[data-scroll]")]);

/** @param {HTMLElement} t */
function autosize(t) {
  t.style.height = "auto";
  t.style.height = t.scrollHeight + 2 + "px";
}

/** @param {string} [pick] A tab the user just chose; render scrolls the board list to it. */
function render(pick) {
  if (!ui.view) return;
  // An element with `data-focus` keeps focus across the render, and a text box its selection too.
  const focused = /** @type {HTMLElement | null} */ (document.activeElement);
  const active = focused?.dataset?.focus;
  const sel = active && focused instanceof HTMLTextAreaElement ? [focused.selectionStart, focused.selectionEnd] : null;
  for (const s of scrollers()) if (!s.closest("[hidden]")) scrolls.set(s.dataset.scroll ?? "", s.scrollTop);

  const tabs = ordered(liveTabs());
  const open = tabs.reduce((n, t) => n + t.open, 0);
  summary.textContent = tabs.length ? `${open} waiting on you${ui.view.queued ? ` · ${ui.view.queued} queued` : ""}` : "";
  sendBtn.disabled = ui.view.queued === 0 || !live;
  sendBtn.textContent = ui.view.queued ? `Send ${ui.view.queued} queued` : "Nothing queued";
  document.title = open ? `(${open}) Board` : "Board";

  const was = ui.selected;
  if (pick) ui.selected = pick;
  pickTab(tabs);
  tabBar.hidden = !tabs.length;
  tabBar.innerHTML = tabs.map(tabButton).join("");
  if (ui.selected !== was) tabBar.querySelector(".tab.is-selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const html = tabs.length
    ? tabs.map(board.boardView).join("")
    : emptyState("No boards yet", "A session posts one with <code>board ask file.md</code>.");
  parkFrames();
  root.innerHTML = html;
  placeFrames(root);

  for (const t of root.querySelectorAll("textarea")) autosize(t);
  drawDiagrams(root, render);
  if (active) {
    const again = /** @type {HTMLElement | null} */ (root.querySelector(`[data-focus="${CSS.escape(active)}"]`));
    if (again) {
      again.focus();
      if (sel && again instanceof HTMLTextAreaElement) again.setSelectionRange(sel[0], sel[1]);
    }
  }
  for (const s of scrollers()) s.scrollTop = scrolls.get(s.dataset.scroll ?? "") ?? 0;
}

root.addEventListener("click", async (e) => {
  const source = /** @type {HTMLButtonElement | null} */ (/** @type {HTMLElement} */ (e.target).closest("[data-action]"));
  if (!source || source.disabled) return;
  const action = ACTIONS[source.dataset.action ?? ""];
  if (!action) return;
  // A checkbox keeps its own toggle. Every other control is a button whose click means only its action.
  if (!(source instanceof HTMLInputElement)) e.preventDefault();
  if ((await action({ key: source.dataset.key ?? "", el: source, root })) !== false) render();
});

root.addEventListener("input", (e) => {
  const t = /** @type {HTMLTextAreaElement} */ (e.target);
  const field = t.dataset.field;
  if (!field) return;
  autosize(t);
  const key = t.dataset.key ?? "";
  /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (draft(key)))[field] = t.value;
  INPUTS[field]?.(t, key);
});

// A re-render rebuilds every <details>, so what the user opened or closed is remembered by key.
root.addEventListener(
  "toggle",
  (e) => {
    const d = /** @type {HTMLDetailsElement} */ (e.target);
    const k = d.dataset?.details;
    if (!k) return;
    if (d.open) (ui.openDetails.add(k), ui.closedDetails.delete(k));
    else (ui.closedDetails.add(k), ui.openDetails.delete(k));
  },
  true,
);

async function send() {
  if (!ui.view?.queued || !live) return;
  sendBtn.disabled = true;
  await sendQueued();
}
sendBtn.addEventListener("click", send);
document.addEventListener("keydown", async (e) => {
  if (e.key !== "Enter") return;
  // In the message box Enter sends the message and Shift+Enter adds a line. Elsewhere Cmd+Enter sends the queued answers.
  const t = /** @type {HTMLElement} */ (e.target);
  if (t.dataset?.field === "message") {
    if (e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if ((await ACTIONS["send-message"]({ key: t.dataset.key ?? "", el: t, root })) !== false) render();
    return;
  }
  if (e.metaKey || e.ctrlKey) send();
});

root.innerHTML = emptyState("Connecting…", `The server is at <code>${location.host}</code>.`);
initFrames(render);
initWork(root, render);
copy.initCopy(render);
initTabs(tabBar, render);
initTheme(el("theme"), render);
initKeys(root, el("sheet"), render);
el("keys").addEventListener("click", () => (el("sheet").hidden = false));
connect({
  onView(view) {
    ui.view = view;
    render();
  },
  onStatus(up) {
    conn.classList.toggle("up", up);
    conn.title = up ? "Live" : "Disconnected";
    connText.textContent = up ? "Connected" : "Disconnected";
    live = up;
    strip.hidden = up;
    render();
  },
});
// Times such as "5m ago" move on without a push.
setInterval(render, 60_000);
