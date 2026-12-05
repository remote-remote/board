// The `timeline` and `cards` blocks, which show a directory of work items. The server's half is src/blocks/work.ts.
// A block with `actions=` gets controls on its queued and active items. Each runs one verb through the server, which
// runs the block's program. The page shows the result when the server pushes the new view.
/** @import { Action, BlockOf, Renderer, TimelineItem, WorkRequest, WorkUi, WorkVerb } from "../types.d.ts" */
import { runWork } from "../api.js";
import { esc, foldEarlier, replies, turnLine } from "../markup.js";
import { draft, liveTabNamed, ui } from "../state.js";

/** @type {() => void} */
let rerender = () => {};

/**
 * Sends one change, marking the item busy while it runs. A change finishes after its click has rendered, so it renders again itself.
 * @param {string} key @param {Omit<WorkRequest, "board" | "line" | "id">} request
 * @param {string} [row] The `data-details` of a row to open when the change fails, so its error shows.
 */
function change(key, request, row) {
  const [board, line, id] = key.split("/");
  const w = workUi(key);
  w.busy = true;
  w.error = undefined;
  void runWork({ board, line: Number(line), id, ...request }).then((error) => {
    w.busy = false;
    w.error = error;
    if (error && row) (ui.openDetails.add(row), ui.closedDetails.delete(row));
    if (!error) (w.form = undefined), (draft(key).work = undefined);
    rerender();
  });
}

/**
 * Keeps the render, and wires dragging a queued row onto another queued row of the same block: the upper half of
 * the row it lands on puts it before that row, the lower half after.
 * @param {HTMLElement} root @param {() => void} render
 */
export function initWork(root, render) {
  rerender = render;
  /** @type {string | null} */
  let dragging = null;
  const rowOf = (/** @type {Event} */ e) => /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.("[data-drag]"));
  const block = (/** @type {string} */ key) => key.slice(0, key.lastIndexOf("/"));
  /** The row a drop would land on, and on which side, or nothing when the drag cannot land there. @param {DragEvent} e */
  const landing = (e) => {
    const row = rowOf(e);
    const key = row?.dataset.drag;
    if (!dragging || !row || !key || key === dragging || block(key) !== block(dragging)) return undefined;
    const box = row.getBoundingClientRect();
    return { row, id: key.slice(key.lastIndexOf("/") + 1), where: /** @type {"before" | "after"} */ (e.clientY < box.top + box.height / 2 ? "before" : "after") };
  };
  const clear = () => root.querySelectorAll(".drop-before, .drop-after").forEach((r) => r.classList.remove("drop-before", "drop-after"));
  root.addEventListener("dragstart", (e) => {
    dragging = rowOf(e)?.dataset.drag ?? null;
    if (dragging && e.dataTransfer) (e.dataTransfer.effectAllowed = "move"), e.dataTransfer.setData("text/plain", dragging);
  });
  root.addEventListener("dragover", (e) => {
    const at = landing(e);
    clear();
    if (!at) return;
    e.preventDefault();
    at.row.classList.add(`drop-${at.where}`);
  });
  root.addEventListener("dragend", () => ((dragging = null), clear()));
  root.addEventListener("drop", (e) => {
    const at = landing(e);
    const key = dragging;
    clear();
    dragging = null;
    if (!at || !key) return;
    e.preventDefault();
    const row = /** @type {HTMLElement | null} */ (root.querySelector(`[data-drag="${CSS.escape(key)}"]`)?.closest("[data-details]") ?? null);
    change(key, { verb: "move", where: at.where, other: at.id }, row?.dataset.details);
    rerender();
  });
}

/** The verbs that open a form first: the button's label, the text box's placeholder, and the submit label. @type {Partial<Record<WorkVerb, [string, string, string]>>} */
const FORMS = {
  title: ["Rename", "New title", "Rename"],
  note: ["Note", "Added to the item's note, dated", "Add note"],
  hold: ["Pause", "Why it waits", "Pause"],
  cancel: ["Cancel", "Why it is dropped (optional)", "Cancel item"],
};
const OWNERS = /** @type {const} */ ([["user", "you"], ["agent", "agent"], ["retro", "retro"]]);

/** @param {string} key */
const workUi = (key) => {
  let w = ui.work.get(key);
  if (!w) ui.work.set(key, (w = {}));
  return w;
};

/**
 * The controls of one item: a row of buttons, the form one of them opened, and the last change's error.
 * @param {BlockOf<"timeline" | "cards">} b @param {string} boardId @param {TimelineItem} it
 */
function controls(b, boardId, it) {
  if (!b.actions || (it.state !== "queued" && it.state !== "active")) return "";
  const key = `${boardId}/${b.line}/${it.id}`;
  /** @type {WorkUi} */
  const w = ui.work.get(key) ?? {};
  const button = (/** @type {string} */ label, /** @type {string} */ attrs, on = false) =>
    `<button type="button" class="wk-btn${on ? " is-on" : ""}" data-key="${esc(key)}" ${attrs}${w.busy ? " disabled" : ""}>${esc(label)}</button>`;
  const open = (/** @type {WorkVerb} */ verb, /** @type {string} */ label) => button(label, `data-action="work-open" data-verb="${verb}"${verb === "title" ? ` data-title="${esc(it.title)}"` : ""}`, w.form === verb);
  const run = (/** @type {WorkVerb} */ verb, /** @type {string} */ label, extra = "") => button(label, `data-action="work-run" data-verb="${verb}"${extra}`);
  const bar = [
    open("title", "Rename"),
    open("note", "Note"),
    it.held ? run("unhold", "Resume") : open("hold", "Pause"),
    open("owner", "Owner"),
    it.state === "active" ? run("requeue", "Back to queue") : "",
    open("cancel", "Cancel"),
  ].join("");
  const close = button("Close", `data-action="work-close"`);
  const form = !w.form
    ? ""
    : w.form === "owner"
      ? `<div class="wk-form wk-owners">${OWNERS.map(([o, label]) => (o === (it.owner ?? "agent") ? `<span class="wk-current">${esc(label)}</span>` : run("owner", label, ` data-owner="${o}"`))).join("")}${close}</div>`
      : `<div class="wk-form"><textarea rows="1" placeholder="${esc(FORMS[w.form]?.[1] ?? "")}" data-field="work" data-key="${esc(key)}" data-focus="${esc(key)}:work"${w.busy ? " disabled" : ""}>${esc(draft(key).work ?? "")}</textarea>${run(w.form, FORMS[w.form]?.[2] ?? w.form)}${close}</div>`;
  const error = w.error ? `<p class="wk-error" role="alert">${esc(w.error)}</p>` : "";
  return `<div class="wk">${bar ? `<div class="wk-bar">${bar}</div>` : ""}${form}${error}</div>`;
}

/** @type {Record<string, Action>} */
export const actions = {
  // A second click on the open form's button closes it.
  "work-open"({ key, el, root }) {
    const w = workUi(key);
    const verb = /** @type {WorkVerb} */ (el.dataset.verb);
    w.error = undefined;
    if (w.form === verb) return void (w.form = undefined);
    w.form = verb;
    draft(key).work = verb === "title" ? (el.dataset.title ?? "") : "";
    requestAnimationFrame(() => {
      const box = /** @type {HTMLTextAreaElement | null} */ (root.querySelector(`[data-focus="${CSS.escape(key + ":work")}"]`));
      box?.focus();
      box?.select();
    });
  },
  "work-close"({ key }) {
    const w = workUi(key);
    w.form = undefined;
    w.error = undefined;
  },
  "work-run"({ key, el }) {
    const verb = /** @type {WorkVerb} */ (el.dataset.verb);
    change(key, { verb, text: verb === "owner" ? el.dataset.owner : FORMS[verb] ? (draft(key).work ?? "") : undefined });
  },
};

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

/**
 * @param {string} key @param {TimelineItem} it @param {string} [extra] The item's controls.
 * @param {string} [drag] On a queued row the user may drag, its item's `<board>/<block line>/<id>`.
 */
function timelineRow(key, it, extra = "", drag = "") {
  const paras = it.note ? it.note.split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join("") : `<p class="muted">No note.</p>`;
  const k = `${key}/${it.state}/${it.id}`;
  return `<details class="tl-row tl-${it.state} ${it.held ? "tl-held" : ""}" data-details="${esc(k)}" ${ui.openDetails.has(k) ? "open" : ""}>
    <summary${drag ? ` draggable="true" data-drag="${esc(drag)}" title="Drag to reorder the queue"` : ""}><span class="tl-dot"></span><span class="tl-when">${esc(it.when)}</span>${titleLabel(it)}${it.tag ? `<span class="tl-tag ${it.tag === "you" || it.tag === "retro" ? it.tag : ""}">${esc(it.tag)}</span>` : ""}${prLabel(it)}${usageLabel(it, "tl-usage")}${it.extra ? `<span class="tl-extra">${esc(it.extra)}</span>` : ""}</summary>
    <div class="tl-note"><code>${esc(it.id)}</code> · ${esc(it.held ? `${it.state}, paused` : it.state)}${it.usage ? `<p class="tl-usage-line">Usage: ${esc(it.usage.line)}</p>` : ""}${paras}${extra}</div></details>`;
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
  const earlier = fold ? foldEarlier(`${key}/earlier`, t.items.slice(0, fold).map((it) => timelineRow(key, it)), "tl-earlier", `<span class="tl-dot"></span>`) : "";
  const drag = (/** @type {TimelineItem} */ it) => {
    const k = `${at.boardId}/${b.line}/${it.id}`;
    return b.actions && it.state === "queued" && !ui.work.get(k)?.busy ? k : "";
  };
  const rows = t.items.slice(fold).map((it) => timelineRow(key, it, controls(b, at.boardId, it), drag(it))).join("");
  const body = t.items.length ? `<div class="tl-rail">${earlier}${rows}</div>` : `<p class="muted">No items yet.</p>`;
  return `<figure class="block timeline">${head}${body}${replies(b)}</figure>`;
};

/** Running work as cards: each shows its item's state, its task tab's headline and whether its session works or waits, and links to the tab while it is live. @type {Renderer<"cards">} */
export const cards = (seg, at) => {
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
      ${it.tag || it.usage ? `<div class="card-meta">${it.tag ? `<span class="card-tag">${esc(it.tag)}</span>` : ""}${usageLabel(it, "card-usage")}</div>` : ""}${line}${turnLine(tab?.turn, "p", "card-turn")}${it.extra ? `<p class="card-extra">${esc(it.extra)}</p>` : ""}${controls(b, at.boardId, it)}</div>`;
  };
  const body = t.items.length ? `<div class="card-grid">${t.items.map(card).join("")}</div>` : `<p class="muted">Nothing running.</p>`;
  return `<figure class="block cards">${head}${body}${replies(b)}</figure>`;
};
