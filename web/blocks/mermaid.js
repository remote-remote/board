// The `mermaid` block. Diagrams are drawn after each render. Every push rebuilds the page, so drawn SVGs are cached
// by theme and source and put back synchronously, which keeps them from flickering.
/** @import { Renderer } from "../types.d.ts" */
import { copyButton } from "../copy.js";
import { esc, replies } from "../markup.js";
import { ui } from "../state.js";

/** @type {Map<string, { svg?: string, error?: string }>} */
const drawn = new Map();
/** @type {Promise<NonNullable<Window["mermaid"]>> | undefined} */
let mermaidReady;
/** @type {string | undefined} */
let mermaidTheme;
/** @type {Promise<void>} */
let drawing = Promise.resolve();
let diagramSeq = 0;

const diagramKey = (/** @type {string} */ source) => `${ui.theme}\n${source}`;

/** @type {Renderer<"mermaid">} */
export const mermaid = ({ block: b }, at) => {
  const hit = drawn.get(diagramKey(b.source));
  const body = !hit
    ? `<div class="diagram-wait muted">Drawing diagram…</div>`
    : hit.svg
      ? `<div class="diagram-svg">${hit.svg}</div>`
      : `<div class="ptr-err">Cannot draw this diagram.<pre>${esc(hit.error)}</pre></div><pre class="diagram-src">${esc(b.source)}</pre>`;
  return `<figure class="block diagram" ${hit ? "" : `data-diagram="${esc(b.source)}"`}>
    <div class="diagram-head">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ""}${copyButton(at.key, b.source, "Copy the diagram's source")}</div>${body}${replies(b)}</figure>`;
};

function loadMermaid() {
  mermaidReady ??= Promise.all([
    /** @type {Promise<NonNullable<Window["mermaid"]>>} */ (
      new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "/vendor/mermaid.min.js";
        s.onload = () => (window.mermaid ? resolve(window.mermaid) : reject(new Error("the Mermaid renderer did not load")));
        s.onerror = () => reject(new Error("could not load the Mermaid renderer"));
        document.head.append(s);
      })
    ),
    // Mermaid sizes each label by measuring its text, so the font has to be in before the first render.
    document.fonts.load(`13px ${getComputedStyle(document.documentElement).getPropertyValue("--font-sans")}`).catch(() => {}),
  ]).then(([mermaid]) => mermaid);
  return mermaidReady;
}

/** Mermaid's base theme, coloured from the page's tokens so diagrams match either theme. @param {NonNullable<Window["mermaid"]>} mermaid */
function themeMermaid(mermaid) {
  const theme = ui.theme;
  if (theme === mermaidTheme) return;
  const css = getComputedStyle(document.documentElement);
  const v = (/** @type {string} */ name) => css.getPropertyValue(name).trim();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    themeVariables: {
      darkMode: theme === "dark",
      fontFamily: v("--font-sans"),
      fontSize: "13px",
      background: v("--surface"),
      primaryColor: v("--surface-2"),
      primaryTextColor: v("--ink"),
      primaryBorderColor: v("--border-strong"),
      secondaryColor: v("--primary-soft"),
      tertiaryColor: v("--surface"),
      lineColor: v("--ink-muted"),
      edgeLabelBackground: v("--surface"),
      textColor: v("--ink"),
      noteBkgColor: v("--warning-soft"),
      noteTextColor: v("--ink"),
      noteBorderColor: v("--warning"),
    },
  });
  mermaidTheme = theme;
}

/**
 * Draws each diagram the cache lacks, one at a time, then renders again to show them.
 * @param {HTMLElement} root
 * @param {() => void} render
 */
export function drawDiagrams(root, render) {
  const sources = [...new Set([.../** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll("[data-diagram]"))].map((el) => el.dataset.diagram ?? ""))];
  if (!sources.length) return;
  drawing = drawing.then(async () => {
    let mermaid;
    try {
      mermaid = await loadMermaid();
    } catch (e) {
      for (const src of sources) drawn.set(diagramKey(src), { error: /** @type {Error} */ (e).message });
      return render();
    }
    let added = false;
    for (const src of sources) {
      const key = diagramKey(src);
      if (drawn.has(key)) continue;
      themeMermaid(mermaid);
      try {
        const { svg } = await mermaid.render(`diagram-${++diagramSeq}`, src);
        drawn.set(key, { svg });
      } catch (e) {
        drawn.set(key, { error: String(/** @type {Error} */ (e)?.message ?? e) });
      }
      added = true;
    }
    if (added) render();
  });
}
