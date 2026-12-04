// Small pieces of markup every renderer shares.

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

/** @param {string} tone @param {string} text */
export const badge = (tone, text) => `<span class="badge ${tone}"><span class="dot"></span>${esc(text)}</span>`;

/** The agent's replies under a block or a message. @param {{ replies: string[] }} block */
export function replies(block) {
  if (!block.replies.length) return "";
  return `<div class="replies">${block.replies.map((r) => `<div class="reply"><span class="who">agent</span> ${esc(r)}</div>`).join("")}</div>`;
}
