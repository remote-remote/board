// One board's tab panel: its head, its blocks laid out in views, and at its foot the thread of messages the user sent
// with the box to send another.
/** @import { Action, InputHandler, ViewTab } from "./types.d.ts" */
import { sendMessage } from "./api.js";
import { stateIcon } from "./blocks/answers.js";
import { renderBlock } from "./blocks/index.js";
import { ago, esc, foldEarlier, replies, turnLine } from "./markup.js";
import { draft, KEYS, storage, ui } from "./state.js";

// The thread shows the newest messages; older ones fold behind a toggle, as a work list's closed items do.
const THREAD_RECENT = 5;

/** Lays out a board's segments: what comes before its first view marker shows on every view, and each view runs to the next marker. The view tabs go in the board's head. @param {ViewTab} bd @param {string[]} parts @returns {{ bar: string, body: string }} */
function viewsBody(bd, parts) {
  const marks = bd.segments.flatMap((s, i) => (s.kind === "block" && s.block.type === "view" ? [{ at: i, name: s.block.name }] : []));
  if (!marks.length) return { bar: "", body: parts.join("") };
  const views = marks.map((m, k) => {
    const [from, to] = [m.at + 1, marks[k + 1]?.at ?? parts.length];
    const waiting = bd.segments.slice(from, to).filter((s) => s.kind === "block" && (s.state === "open" || s.state === "changed")).length;
    return { name: m.name, from, to, waiting };
  });
  const shown = views.some((v) => v.name === ui.pickedViews[bd.id]) ? ui.pickedViews[bd.id] : views[0].name;
  const bar = `<nav class="views" role="tablist">${views
    .map((v) => {
      const on = v.name === shown;
      const count = v.waiting ? `<span class="tab-count" title="${v.waiting} waiting on you">${v.waiting}</span>` : "";
      return `<button class="view-pick ${on ? "is-selected" : ""}" role="tab" aria-selected="${on}" data-action="pick-view" data-key="${esc(bd.id)}" data-value="${esc(v.name)}">${esc(v.name)}${count}</button>`;
    })
    .join("")}</nav>`;
  const sections = views.map((v) => `<section class="view" role="tabpanel" ${v.name === shown ? "" : "hidden"}>${parts.slice(v.from, v.to).join("")}</section>`);
  return { bar, body: parts.slice(0, marks[0].at).join("") + sections.join("") };
}

/**
 * The messages the user sent from this tab, each with the agent's replies under it, then the box to send another.
 * The thread reads oldest to newest, so the latest sits next to the box. Its rows are written newest first and the
 * stylesheet reverses them, which also keeps the thread scrolled to its end. Older messages fold at its top.
 * @param {ViewTab} bd
 */
function messagesView(bd) {
  const key = `${bd.id}/:message`;
  const d = draft(key);
  // Messages arrive in the order they were sent, and two sent in one millisecond tie on sentAt.
  const rows = bd.messages.map((m) => {
    const state = m.acked ? "applied" : "sent";
    return `<div class="message-row" data-message="${esc(m.id)}">
        <div class="message-line">${stateIcon(state)}<span class="who">you</span><span class="message-q message-text">${esc(m.text)}</span><span class="muted row-when">${state} ${ago(m.sentAt)}</span></div>${replies(m)}</div>`;
  });
  const recent = rows.slice(-THREAD_RECENT).reverse().join("");
  const earlier = rows.length > THREAD_RECENT ? foldEarlier(`${key}/earlier`, rows.slice(0, -THREAD_RECENT), "thread-earlier") : "";
  const thread = rows.length
    ? `<section class="thread" aria-label="Your messages"><h3>Messages <span class="muted">${rows.length}</span></h3><div class="thread-rows" data-scroll="${esc(bd.id)}/thread">${recent}${earlier}</div></section>`
    : "";
  return `${thread}
    <div class="composer">
      <textarea class="message-box" rows="1" placeholder="Message the agent about this board" data-field="message" data-key="${esc(key)}" data-focus="${esc(key)}">${esc(d.message ?? "")}</textarea>
      <button class="btn primary sm" data-action="send-message" data-key="${esc(key)}" ${d.message?.trim() ? "" : "disabled"}>Send</button>
    </div>`;
}

/** @param {ViewTab} bd */
export function boardView(bd) {
  const issues = bd.issues.length
    ? `<div class="banner err">The board file has problems the agent must fix: <ul>${bd.issues.map((i) => `<li>line ${i.line}: ${esc(i.message)}</li>`).join("")}</ul></div>`
    : "";
  // An answered block folds to one row where it stands, so a board reads in the order its agent wrote it.
  const parts = bd.missing
    ? []
    : bd.segments.map((seg, i) => {
        if (seg.kind === "prose") return `<div class="prose">${seg.html}</div>`;
        return renderBlock(seg, { boardId: bd.id, index: i, key: `${bd.id}/${seg.block.id ?? "#" + i}` });
      });
  const views = bd.missing ? { bar: "", body: `<p class="muted">The board file is gone: ${esc(bd.file)}</p>` } : viewsBody(bd, parts);
  return `<article class="board" id="board-${esc(bd.id)}" role="tabpanel" ${bd.id === ui.selected ? "" : "hidden"}>
    <header class="board-head"><div class="board-title" title="${esc(bd.file)} · posted ${ago(bd.registeredAt)}">${esc(bd.title)}</div>${turnLine(bd.turn, "div", "board-turn")}${bd.headline ? `<div class="board-headline" title="${esc(bd.headline)}">${esc(bd.headline)}</div>` : ""}${views.bar}</header>
    <div class="board-scroll" data-scroll="${esc(bd.id)}/main">${issues}${views.body}</div>${messagesView(bd)}</article>`;
}

/** @type {Record<string, Action>} */
export const actions = {
  "pick-view"({ key, el }) {
    ui.pickedViews[key] = el.dataset.value ?? "";
    storage.setItem(KEYS.views, JSON.stringify(ui.pickedViews));
  },
  // The key is `<board>/:message`. The draft is cleared only when the server took the message.
  async "send-message"({ key }) {
    const d = draft(key);
    const text = d.message?.trim();
    if (!text) return false;
    if (await sendMessage(key.split("/")[0], text)) d.message = "";
  },
};

/** @type {Record<string, InputHandler>} */
export const inputs = {
  message(el) {
    const btn = /** @type {HTMLButtonElement | null} */ (el.parentElement?.querySelector('[data-action="send-message"]'));
    if (btn) btn.disabled = !el.value.trim();
  },
};
