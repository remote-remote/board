// The `timeline` and `cards` blocks, which show a directory of work items. The server's half is src/blocks/work.ts.
// Board only reads the directory today. Controls that change an item belong here, with their actions.
/** @import { Renderer, TimelineItem } from "../types.d.ts" */
import { esc, replies } from "../markup.js";
import { liveTabNamed, ui } from "../state.js";

// A timeline shows the latest closed items; older ones fold behind a toggle so the rail stays short.
const TIMELINE_RECENT = 5;

// A link in a summary opens the PR without toggling the row.
/** @param {TimelineItem} it */
function prLabel(it) {
  if (!it.pr) return "";
  return it.prUrl ? `<a class="tl-pr" href="${esc(it.prUrl)}" target="_blank" rel="noopener noreferrer">${esc(it.pr)}</a>` : `<span class="tl-pr">${esc(it.pr)}</span>`;
}

// An open item's title links to its task's tab while that tab is live; the page re-renders as tabs come and go.
/** @param {TimelineItem} it */
function titleLabel(it) {
  const tab = liveTabNamed(it.tab);
  return tab ? `<a class="tl-title" href="#board-${esc(tab.id)}">${esc(it.title)}</a>` : `<span class="tl-title">${esc(it.title)}</span>`;
}

// The cost alone keeps the row short; the whole line shows on hover and in the opened row.
/** @param {TimelineItem} it @param {string} cls */
function usageLabel(it, cls) {
  const u = it.usage;
  if (!u) return "";
  return `<span class="${cls}${u.partial ? " partial" : ""}" title="${esc(u.line)}">${esc(u.partial && u.label !== u.line ? `${u.label}, partial` : u.label)}</span>`;
}

/** @param {string} key @param {TimelineItem} it */
function timelineRow(key, it) {
  const paras = it.note ? it.note.split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join("") : `<p class="muted">No note.</p>`;
  const k = `${key}/${it.state}/${it.id}`;
  return `<details class="tl-row tl-${it.state} ${it.held ? "tl-held" : ""}" data-details="${esc(k)}" ${ui.openDetails.has(k) ? "open" : ""}>
    <summary><span class="tl-dot"></span><span class="tl-when">${esc(it.when)}</span>${titleLabel(it)}${it.tag ? `<span class="tl-tag ${it.tag === "you" || it.tag === "retro" ? it.tag : ""}">${esc(it.tag)}</span>` : ""}${prLabel(it)}${usageLabel(it, "tl-usage")}${it.extra ? `<span class="tl-extra">${esc(it.extra)}</span>` : ""}</summary>
    <div class="tl-note"><code>${esc(it.id)}</code> · ${esc(it.held ? `${it.state}, paused` : it.state)}${it.usage ? `<p class="tl-usage-line">Usage: ${esc(it.usage.line)}</p>` : ""}${paras}</div></details>`;
}

/** @type {Renderer<"timeline">} */
export const timeline = (seg, at) => {
  const b = seg.block;
  const t = seg.timeline;
  const key = `${at.boardId}/${b.id ?? b.path}`;
  const head = b.title ? `<figcaption>${esc(b.title)}</figcaption>` : "";
  if (!t?.ok) return `<figure class="block timeline">${head}<div class="ptr-err">Cannot show the timeline: ${esc(t?.error ?? "not read")}</div>${replies(b)}</figure>`;
  const closed = t.items.filter((it) => it.state === "done" || it.state === "cancelled").length;
  const fold = Math.max(0, closed - TIMELINE_RECENT);
  const ek = `${key}/earlier`;
  const earlier = fold
    ? `<details class="tl-earlier" data-details="${esc(ek)}" ${ui.openDetails.has(ek) ? "open" : ""}><summary><span class="tl-dot"></span><span class="tl-shut">${fold} earlier</span><span class="tl-open">Hide ${fold} earlier</span></summary>${t.items
        .slice(0, fold)
        .map((it) => timelineRow(key, it))
        .join("")}</details>`
    : "";
  const rows = t.items.slice(fold).map((it) => timelineRow(key, it)).join("");
  const body = t.items.length ? `<div class="tl-rail">${earlier}${rows}</div>` : `<p class="muted">No items yet.</p>`;
  return `<figure class="block timeline">${head}${body}${replies(b)}</figure>`;
};

/** Running work as cards: each shows its item's state and its task tab's headline, and links to the tab while it is live. @type {Renderer<"cards">} */
export const cards = (seg) => {
  const b = seg.block;
  const t = seg.timeline;
  const head = b.title ? `<figcaption>${esc(b.title)}</figcaption>` : "";
  if (!t?.ok) return `<figure class="block cards">${head}<div class="ptr-err">Cannot show the cards: ${esc(t?.error ?? "not read")}</div>${replies(b)}</figure>`;
  const card = (/** @type {TimelineItem} */ it) => {
    const tab = liveTabNamed(it.tab);
    const state = it.held ? "paused" : it.state === "review" ? `in review${it.pr ? ` ${it.pr}` : ""}` : "active";
    const line = tab?.headline
      ? `<p class="card-headline">${esc(tab.headline)}</p>`
      : `<p class="card-headline muted">${tab ? "No headline yet." : "No live tab: the session is not running."}</p>`;
    return `<div class="card card-${it.state} ${it.held ? "card-held" : ""}">
      <div class="card-top">${titleLabel(it)}<span class="card-state">${esc(state)}</span></div>
      ${it.tag || it.usage ? `<div class="card-meta">${it.tag ? `<span class="card-tag">${esc(it.tag)}</span>` : ""}${usageLabel(it, "card-usage")}</div>` : ""}${line}${it.extra ? `<p class="card-extra">${esc(it.extra)}</p>` : ""}</div>`;
  };
  const body = t.items.length ? `<div class="card-grid">${t.items.map(card).join("")}</div>` : `<p class="muted">Nothing running.</p>`;
  return `<figure class="block cards">${head}${body}${replies(b)}</figure>`;
};
