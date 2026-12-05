// Small pieces of markup every renderer shares.
/** @import { ViewTab } from "./types.d.ts" */
import { ui } from "./state.js";

/** @param {unknown} s */
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => /** @type {Record<string, string>} */ ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** @param {string} iso */
export function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A moment as this browser's "HH:MM", with the date before it when it is not today. @param {string} iso @param {Date} [now] */
export function clock(iso, now = new Date()) {
  const d = new Date(iso);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === now.toDateString() ? hm : `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
}

/**
 * Whether a session is mid-turn or waiting on the user, and since when. A turn the user interrupted may never mark
 * waiting, so working shows its start, which makes a stale one visible.
 * @param {ViewTab["turn"]} turn @param {string} tag @param {string} cls
 */
export function turnLine(turn, tag, cls) {
  if (!turn) return "";
  const text = turn.state === "working" ? `Working since ${clock(turn.at)}` : `Waiting on you since ${clock(turn.at)}`;
  return `<${tag} class="${cls} turn-${turn.state}"><span class="dot"></span>${esc(text)}</${tag}>`;
}

/** What the page shows in place of boards: what is so, and under it what the user can do or expect. Both are markup the caller wrote. @param {string} title @param {string} hint */
export const emptyState = (title, hint) => `<div class="empty"><b>${title}</b><span>${hint}</span></div>`;

/** The agent's replies under a block or a message. @param {{ replies: string[] }} block */
export function replies(block) {
  if (!block.replies.length) return "";
  return `<div class="replies">${block.replies.map((r) => `<div class="reply"><span class="who">agent</span> ${esc(r)}</div>`).join("")}</div>`;
}

/** Rows folded behind a toggle that reads "N earlier" while shut and "Hide N earlier" while open. Its key keeps it open across renders. @param {string} key @param {string[]} rows @param {string} cls @param {string} [lead] markup before the label */
export function foldEarlier(key, rows, cls, lead = "") {
  const n = rows.length;
  return `<details class="fold ${cls}" data-details="${esc(key)}" ${ui.openDetails.has(key) ? "open" : ""}><summary>${lead}<span class="fold-shut">${n} earlier</span><span class="fold-open">Hide ${n} earlier</span></summary>${rows.join("")}</details>`;
}
