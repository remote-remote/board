// The `html` block: a mockup in a sandboxed frame. Its scripts run in an opaque origin, and its CSP blocks the
// network, so the mockup and the page cannot reach each other's styles, scripts, or storage. The frame gets the
// page's fonts, tokens, and theme, and its font-src admits only the bundled fonts. Frames outlive the innerHTML
// rebuild on each push (moveBefore keeps their state where the browser has it), so they do not reload.
/** @import { Renderer } from "../types.d.ts" */
import { esc, replies } from "../markup.js";
import { ui } from "../state.js";

const FRAME_MAX = 2400;
const frameCsp = () => `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: ${location.origin}/vendor/fonts/; media-src data: blob:`;
/** @type {Map<string, HTMLIFrameElement>} */
const frames = new Map();
// Heights are remembered per block, not per content hash, so an edited mockup's new frame
// opens at the old height instead of jumping to the default while it loads.
/** @type {Map<string, number>} */
const frameHeights = new Map();
/** Where frames wait while the page is rebuilt. @type {HTMLElement | undefined} */
let parked;
/** The fonts and tokens every frame inlines. Undefined until they are fetched. @type {string | undefined} */
let frameCss;

// Runs inside the frame. Posts the content height so the page can size the frame to it.
const FRAME_SIZER = `(() => {
  let last;
  const post = () => {
    // While the page parks this frame in a hidden holder during a re-render, the document has no
    // layout box and measures 0. The ResizeObserver posts again once the frame is shown.
    if (!document.documentElement.getClientRects().length) return;
    const h = Math.max(document.documentElement.getBoundingClientRect().height, document.body?.scrollHeight ?? 0);
    if (h !== last) parent.postMessage({ boardFrameHeight: (last = h) }, "*");
  };
  // Observing from <head> would report the unparsed document's 0 height and collapse the frame.
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(post).observe(document.documentElement);
    new MutationObserver(post).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  addEventListener("load", post);
})();`;

/** @param {string} html @param {string} theme */
function frameDoc(html, theme) {
  return `<!DOCTYPE html><html data-theme="${theme}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${frameCsp()}">
<base target="_blank">
<style>${frameCss}</style>
<style>body { margin: 0; background: transparent; color: var(--ink); font: 14px/21px var(--font-sans); }</style>
<script>${FRAME_SIZER}</script></head><body>${html}</body></html>`;
}

/**
 * Draws the slot a frame goes in. `placeFrames` fills it after the page is rebuilt, finding the block again by its
 * board and index. The content hash in the slot's key gives an edited mockup a new frame.
 * @type {Renderer<"html">}
 */
export const html = (seg, at) => {
  const b = seg.block;
  const sizeKey = `${at.boardId}/${b.id ?? b.path ?? "#" + at.index}`;
  const body = seg.error
    ? `<div class="ptr-err">Cannot show the mockup: ${esc(seg.error)}</div>`
    : frameCss === undefined
      ? `<div class="diagram-wait muted">Loading mockup…</div>`
      : `<div class="mockup-frame" data-mockup="${esc(`${at.boardId}/${at.index}/${b.hash}`)}" data-board="${esc(at.boardId)}" data-index="${at.index}" data-size="${esc(sizeKey)}"></div>`;
  return `<figure class="block diagram mockup">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ""}${body}${replies(b)}</figure>`;
};

/** Fetches what frames inline, and listens for the height each frame reports. @param {() => void} render */
export function initFrames(render) {
  parked = document.createElement("div");
  parked.hidden = true;
  document.body.append(parked);
  const sheet = (/** @type {string} */ href) =>
    fetch(href)
      .then((r) => (r.ok ? r.text() : ""))
      .catch(() => "");
  Promise.all([sheet("/vendor/fonts.css"), sheet("tokens.css")]).then((css) => {
    frameCss = css.join("\n");
    render();
  });
  addEventListener("message", (e) => {
    const h = e.data?.boardFrameHeight;
    if (typeof h !== "number") return;
    for (const f of frames.values()) {
      if (f.contentWindow !== e.source) continue;
      const px = Math.min(Math.ceil(h), FRAME_MAX);
      frameHeights.set(f.dataset.size ?? "", px);
      f.style.height = `${px}px`;
    }
  });
}

/** Moves every frame out of the page before it is rebuilt, so the rebuild does not destroy them. */
export function parkFrames() {
  if (!parked?.moveBefore) return;
  for (const f of frames.values()) if (f.isConnected) parked.moveBefore(f, null);
}

/** Puts each mockup's frame in its slot, reusing the frame from the last render when there is one. @param {HTMLElement} root */
export function placeFrames(root) {
  const theme = ui.theme;
  const used = new Set();
  for (const slot of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll("[data-mockup]"))) {
    const key = `${theme}\n${slot.dataset.mockup}`;
    used.add(key);
    let f = frames.get(key);
    if (f?.isConnected && slot.moveBefore) {
      slot.moveBefore(f, null);
      continue;
    }
    if (!f) {
      const seg = ui.view?.tabs.find((t) => t.id === slot.dataset.board)?.segments[Number(slot.dataset.index)];
      if (seg?.kind !== "block" || seg.block.type !== "html") continue;
      f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-scripts");
      f.title = seg.block.title ?? "Mockup";
      f.dataset.size = slot.dataset.size;
      f.style.height = `${frameHeights.get(slot.dataset.size ?? "") ?? 120}px`;
      f.srcdoc = frameDoc(seg.block.html, theme);
      frames.set(key, f);
    }
    slot.append(f);
  }
  for (const [key, f] of frames) if (!used.has(key)) (f.remove(), frames.delete(key));
}
