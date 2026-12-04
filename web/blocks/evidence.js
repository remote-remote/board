/** @import { Evidence, Renderer } from "../types.d.ts" */
import { esc, replies } from "../markup.js";

// The user's call: evidence strength keeps its own colour scale, an exception to colour-means-state.
const EVIDENCE_TONE = { measured: "success", cited: "primary", inferred: "warning", guess: "danger" };

/** How strongly a claim is known, as a chip. Answer blocks show it next to their question. @param {Evidence | undefined} ev */
export function evidenceChip(ev) {
  if (!ev) return "";
  return `<span class="badge ${EVIDENCE_TONE[ev.kind] ?? "neutral"} ev ev-${ev.kind}">${esc(ev.kind)}</span>${ev.source ? `<span class="ev-src">${esc(ev.source)}</span>` : ""}`;
}

/** @type {Renderer<"evidence">} */
export const evidence = ({ block: b }) => `<div class="block evidence">${evidenceChip(b.evidence)} <span class="claim">${esc(b.claim)}</span>${replies(b)}</div>`;
