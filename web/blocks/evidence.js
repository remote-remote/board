/** @import { Evidence, Renderer } from "../types.d.ts" */
import { esc, replies } from "../markup.js";

/**
 * How strongly a claim is known: a mark and the kind's word, then the source. The mark fills as the claim firms up,
 * from a dashed ring for a guess to a filled dot for a measurement, so the kinds differ by shape and take no colour.
 * Answer blocks show it under their question.
 * @param {Evidence | undefined} ev
 */
export function evidenceChip(ev) {
  if (!ev) return "";
  return `<span class="ev ev-${esc(ev.kind)}"><span class="ev-mark"></span>${esc(ev.kind)}</span>${ev.source ? `<span class="ev-src">${esc(ev.source)}</span>` : ""}`;
}

/** @type {Renderer<"evidence">} */
export const evidence = ({ block: b }) => `<div class="block evidence">${evidenceChip(b.evidence)} <span class="claim">${esc(b.claim)}</span>${replies(b)}</div>`;
