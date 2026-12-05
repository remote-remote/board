// One board's tab panel: its head, its blocks laid out in views, the sidebar of answered blocks and sent messages,
// and the box to message the board's session.
/** @import { Action, AnswerSegment, BlockState, InputHandler, ViewSegment, ViewTab } from "./types.d.ts" */
import { sendMessage } from "./api.js";
import { isAnsweredRow, STATE_BADGE, STATE_LABEL, STATE_TONE } from "./blocks/answers.js";
import { renderBlock } from "./blocks/index.js";
import { ago, esc, foldEarlier, replies, turnLine } from "./markup.js";
import { draft, KEYS, storage, ui } from "./state.js";

// The sidebar shows the newest answers and messages; older ones fold behind a toggle, as a timeline's do.
const ASIDE_RECENT = 5;

/** Newest-first rows with all past the first few folded. @param {string} key @param {string[]} rows */
const foldOld = (key, rows) => rows.slice(0, ASIDE_RECENT).join("") + (rows.length > ASIDE_RECENT ? foldEarlier(key, rows.slice(ASIDE_RECENT), "aside-earlier") : "");

/** @param {ViewSegment} seg @returns {seg is AnswerSegment} */
const isAnswer = (seg) => seg.kind === "block" && seg.state !== undefined;

/** Lays out a board's segments: what comes before its first view marker shows above the inner tabs, and each view runs to the next marker. @param {ViewTab} bd @param {string[]} parts */
function viewsBody(bd, parts) {
  const marks = bd.segments.flatMap((s, i) => (s.kind === "block" && s.block.type === "view" ? [{ at: i, name: s.block.name }] : []));
  if (!marks.length) return parts.join("");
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
  return parts.slice(0, marks[0].at).join("") + bar + sections.join("");
}

/** Messages the user sent from this tab, newest first and folded like answered blocks, then the box to send another. @param {ViewTab} bd */
function messagesView(bd) {
  const key = `${bd.id}/:message`;
  const d = draft(key);
  // Messages arrive in the order they were sent, and two sent in one millisecond tie on sentAt.
  const rows = [...bd.messages]
    .reverse()
    .map((m) => {
      const dk = `${bd.id}/:message/${m.id}`;
      const state = m.acked ? "applied" : "sent";
      return `<details class="block answer answered-row message-row" data-details="${esc(dk)}" ${ui.openDetails.has(dk) ? "open" : ""}>
        <summary><span class="done-mark ${state}" title="${STATE_BADGE[state]}"></span>
          <span class="row-q row-outcome message-q" title="${esc(m.text)}">${esc(m.text)}</span>
          ${m.replies.length ? `<span class="muted row-when">${m.replies.length} ${m.replies.length === 1 ? "reply" : "replies"}</span>` : ""}
          <span class="muted row-when">${state} ${ago(m.sentAt)}</span></summary>
        <div class="row-body"><div class="row-full-a message-text">${esc(m.text)}</div>${replies(m)}</div></details>`;
    });
  return { rows: foldOld(`${bd.id}/:message/earlier`, rows), composer: `
    <div class="composer">
      <textarea class="message-box" rows="1" placeholder="Message the agent about this board" data-field="message" data-key="${esc(key)}" data-focus="${esc(key)}">${esc(d.message ?? "")}</textarea>
      <button class="btn primary sm" data-action="send-message" data-key="${esc(key)}" ${d.message?.trim() ? "" : "disabled"}>Send</button>
    </div>` };
}

/** @param {ViewTab} bd */
export function boardView(bd) {
  const counts = /** @type {[BlockState, number][]} */ (Object.entries(bd.counts))
    .filter(([, n]) => n)
    .map(([k, n]) => `<span class="count ${STATE_TONE[k]}"><span class="dot"></span>${n} ${STATE_LABEL[k]}</span>`)
    .join("");
  const issues = bd.issues.length
    ? `<div class="banner err">The board file has problems the agent must fix: <ul>${bd.issues.map((i) => `<li>line ${i.line}: ${esc(i.message)}</li>`).join("")}</ul></div>`
    : "";
  // Answered blocks leave the flow for the sidebar, so the main column holds only what still needs the user.
  /** @type {{ html: string, at: string }[]} */
  const aside = [];
  const parts = bd.missing
    ? []
    : bd.segments.map((seg, i) => {
        if (seg.kind === "prose") return `<div class="prose">${seg.html}</div>`;
        const html = renderBlock(seg, { boardId: bd.id, index: i, key: `${bd.id}/${seg.block.id ?? "#" + i}` });
        if (!isAnswer(seg) || !isAnsweredRow(bd.id, seg)) return html;
        aside.push({ html, at: seg.answer?.sentAt ?? "" });
        return "";
      });
  const body = bd.missing ? `<p class="muted">The board file is gone: ${esc(bd.file)}</p>` : viewsBody(bd, parts);
  const msgs = messagesView(bd);
  const newest = aside.sort((a, b) => b.at.localeCompare(a.at)).map((a) => a.html);
  const answered = aside.length ? `<h3>Answered <span class="muted">${aside.length}</span></h3>${foldOld(`${bd.id}/:answered/earlier`, newest)}` : "";
  const sent = bd.messages.length ? `<h3>Your messages <span class="muted">${bd.messages.length}</span></h3>${msgs.rows}` : "";
  const side = answered || sent ? `<aside class="board-aside" data-scroll="${esc(bd.id)}/aside">${answered}${sent}</aside>` : "";
  return `<article class="board ${side ? "has-aside" : ""}" id="board-${esc(bd.id)}" role="tabpanel" ${bd.id === ui.selected ? "" : "hidden"}>
    <header class="board-head"><div><div class="board-title">${esc(bd.title)}</div>${bd.headline ? `<div class="board-headline">${esc(bd.headline)}</div>` : ""}${turnLine(bd.turn, "div", "board-turn")}<div class="path">${esc(bd.file)} · posted ${ago(bd.registeredAt)}</div></div>
      <div class="counts">${counts}</div></header>
    <div class="board-cols"><div class="board-scroll" data-scroll="${esc(bd.id)}/main">${issues}${body}</div>${side}</div>${msgs.composer}</article>`;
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
