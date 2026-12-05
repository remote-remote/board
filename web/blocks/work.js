// The `timeline` and `cards` blocks, which show a directory of work items. The server's half is src/blocks/work.ts.
// A block with `actions=` gets a ⋯ menu on its queued and active items. Each item runs one verb through the server, which
// runs the block's program. The page shows the result when the server pushes the new view.
/** @import { Action, BlockOf, Renderer, TimelineItem, WorkRequest, WorkUi, WorkVerb } from "../types.d.ts" */
import { runWork } from "../api.js";
import { esc, replies, turnLine } from "../markup.js";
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
  // A click anywhere but inside a menu, or Escape, closes the open menu.
  document.addEventListener("click", (e) => {
    if (!(/** @type {HTMLElement} */ (e.target).closest?.(".wk-more")) && closeMenus()) rerender();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && closeMenus()) rerender();
  });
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

/** Closes every open menu, and says whether one was open. */
function closeMenus() {
  let was = false;
  for (const w of ui.work.values()) if (w.menu) (w.menu = false), (was = true);
  return was;
}

/** The verbs that open a form first: the menu item's label, the text box's placeholder, and the submit label. @type {Partial<Record<WorkVerb, [string, string, string]>>} */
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

/** The key of an item the user may change, or nothing. @param {BlockOf<"timeline" | "cards">} b @param {string} boardId @param {TimelineItem} it */
const changeable = (b, boardId, it) => (b.actions && (it.state === "queued" || it.state === "active") ? `${boardId}/${b.line}/${it.id}` : "");

/**
 * The ⋯ button of one item, and its menu of changes while open.
 * @param {BlockOf<"timeline" | "cards">} b @param {string} boardId @param {TimelineItem} it
 */
function menu(b, boardId, it) {
  const key = changeable(b, boardId, it);
  if (!key) return "";
  /** @type {WorkUi} */
  const w = ui.work.get(key) ?? {};
  // While the menu is open, an item's `hot` letter clicks it (web/keys.js). Cancel has none, so it takes a click.
  const item = (/** @type {string} */ label, /** @type {string} */ attrs, hot = "", cls = "") =>
    `<button type="button" role="menuitem" class="wk-item${cls}" data-key="${esc(key)}" ${attrs} data-focus="${esc(`${key}:menu:${label}`)}"${hot ? ` data-hot="${hot.toLowerCase()}"` : ""}>${esc(label)}${hot ? `<kbd>${hot}</kbd>` : ""}</button>`;
  const open = (/** @type {WorkVerb} */ verb, /** @type {string} */ label, hot = "", cls = "") => item(label, `data-action="work-open" data-verb="${verb}"${verb === "title" ? ` data-title="${esc(it.title)}"` : ""}`, hot, cls);
  const run = (/** @type {WorkVerb} */ verb, /** @type {string} */ label, hot = "") => item(label, `data-action="work-run" data-verb="${verb}"`, hot);
  const items = [
    open("title", "Rename", "R"),
    open("note", "Note", "N"),
    // Pause and Resume share a key, since a menu shows one or the other.
    it.held ? run("unhold", "Resume", "P") : open("hold", "Pause", "P"),
    open("owner", "Owner", "O"),
    it.state === "active" ? run("requeue", "Back to queue", "B") : "",
    `<hr>`,
    open("cancel", "Cancel", "", " danger"),
  ].join("");
  const list = w.menu && !w.busy ? `<div class="wk-menu" role="menu">${items}</div>` : "";
  return `<span class="wk-more"><button type="button" class="wk-dots${w.menu ? " is-on" : ""}" data-action="work-menu" data-key="${esc(key)}" data-focus="${esc(`${key}:menu`)}" aria-label="Actions" title="Actions" aria-haspopup="menu" aria-expanded="${w.menu ? "true" : "false"}"${w.busy ? " disabled" : ""}>⋯</button>${list}</span>`;
}

/**
 * What a menu item opened on one item: its form, and the last change's error.
 * @param {BlockOf<"timeline" | "cards">} b @param {string} boardId @param {TimelineItem} it
 */
function panel(b, boardId, it) {
  const key = changeable(b, boardId, it);
  if (!key) return "";
  /** @type {WorkUi} */
  const w = ui.work.get(key) ?? {};
  const button = (/** @type {string} */ label, /** @type {string} */ attrs) =>
    `<button type="button" class="wk-btn" data-key="${esc(key)}" ${attrs}${w.busy ? " disabled" : ""}>${esc(label)}</button>`;
  const run = (/** @type {WorkVerb} */ verb, /** @type {string} */ label, extra = "") => button(label, `data-action="work-run" data-verb="${verb}"${extra}`);
  const close = button("Close", `data-action="work-close"`);
  const form = !w.form
    ? ""
    : w.form === "owner"
      ? `<div class="wk-form wk-owners">${OWNERS.map(([o, label]) => (o === (it.owner ?? "agent") ? `<span class="wk-current">${esc(label)}</span>` : run("owner", label, ` data-owner="${o}"`))).join("")}${close}</div>`
      : `<div class="wk-form"><textarea rows="1" placeholder="${esc(FORMS[w.form]?.[1] ?? "")}" data-field="work" data-key="${esc(key)}" data-focus="${esc(key)}:work"${w.busy ? " disabled" : ""}>${esc(draft(key).work ?? "")}</textarea>${run(w.form, FORMS[w.form]?.[2] ?? w.form)}${close}</div>`;
  const error = w.error ? `<p class="wk-error" role="alert">${esc(w.error)}</p>` : "";
  return form || error ? `<div class="wk">${form}${error}</div>` : "";
}

/** @type {Record<string, Action>} */
export const actions = {
  // One menu is open at a time. Opening one scrolls all of it into view, since the board scrolls, and focuses its
  // first item, so the keyboard can go on from there.
  "work-menu"({ key, root }) {
    const w = workUi(key);
    const open = !w.menu;
    closeMenus();
    w.menu = open;
    if (!open) return;
    requestAnimationFrame(() => {
      const first = /** @type {HTMLElement | null} */ (root.querySelector(`.wk-item[data-key="${CSS.escape(key)}"]`));
      first?.closest(".wk-menu")?.scrollIntoView({ block: "nearest" });
      first?.focus({ preventScroll: true });
    });
  },
  // A form opened from a timeline row shows in the row, so the row opens. Picking the form already open keeps its draft.
  "work-open"({ key, el, root }) {
    const w = workUi(key);
    const verb = /** @type {WorkVerb} */ (el.dataset.verb);
    w.menu = false;
    w.error = undefined;
    const row = /** @type {HTMLElement | null} */ (el.closest(".tl-row"))?.dataset.details;
    if (row) (ui.openDetails.add(row), ui.closedDetails.delete(row));
    if (w.form !== verb) draft(key).work = verb === "title" ? (el.dataset.title ?? "") : "";
    w.form = verb;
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
  // A change run from a shut timeline row opens the row if it fails, so its error shows.
  "work-run"({ key, el }) {
    const verb = /** @type {WorkVerb} */ (el.dataset.verb);
    workUi(key).menu = false;
    const row = /** @type {HTMLElement | null} */ (el.closest(".tl-row"))?.dataset.details;
    change(key, { verb, text: verb === "owner" ? el.dataset.owner : FORMS[verb] ? (draft(key).work ?? "") : undefined }, row);
  },
};

/** What each state's mark is called, for hover and for a reader that cannot see it. */
const STATE_WORD = { done: "Done", cancelled: "Cancelled", review: "In review", active: "Active", queued: "Queued" };

/** A work item's mark: its state's shape, or the pause bars while it is held. @param {TimelineItem} it */
function workIcon(it) {
  const word = it.held ? `${STATE_WORD[it.state]}, paused` : STATE_WORD[it.state];
  return `<span class="wi wi-${it.held ? "held" : it.state}" title="${word}" role="img" aria-label="${word}"></span>`;
}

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

/** @param {TimelineItem} it */
const tagLabel = (it, cls = "tl-tag") => (it.tag ? `<span class="${cls} ${it.tag === "you" || it.tag === "retro" ? it.tag : ""}">${esc(it.tag)}</span>` : "");

/**
 * @param {string} key @param {TimelineItem} it @param {string} [more] The item's ⋯ menu. @param {string} [extra] The form and error it opened.
 * @param {string} [drag] On a queued row the user may drag, its item's `<board>/<block line>/<id>`.
 */
function timelineRow(key, it, more = "", extra = "", drag = "") {
  const paras = it.note ? it.note.split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join("") : `<p class="muted">No note.</p>`;
  const k = `${key}/${it.state}/${it.id}`;
  return `<details class="tl-row tl-${it.state} ${it.held ? "tl-held" : ""}" data-details="${esc(k)}" ${ui.openDetails.has(k) ? "open" : ""}>
    <summary${drag ? ` draggable="true" data-drag="${esc(drag)}" title="Drag to reorder the queue"` : ""}>${workIcon(it)}${titleLabel(it)}${it.extra ? `<span class="tl-extra">${esc(it.extra)}</span>` : ""}<span class="tl-end">${prLabel(it)}${tagLabel(it)}${usageLabel(it, "tl-usage")}<span class="tl-when">${esc(it.when)}</span></span>${more}</summary>
    <div class="tl-note"><code>${esc(it.id)}</code> · ${esc(it.held ? `${it.state}, paused` : it.state)}${it.usage ? `<p class="tl-usage-line">Usage: ${esc(it.usage.line)}</p>` : ""}${paras}${extra}</div></details>`;
}

/** The open states, in the order the work list shows them: what waits on a review first, then what runs, then the queue. */
const GROUPS = /** @type {const} */ (["review", "active", "queued"]);

/**
 * The work list: a group per open state with its count, then closed work, newest first, folded at the foot.
 * @type {Renderer<"timeline">}
 */
export const timeline = (seg, at) => {
  const b = seg.block;
  const t = seg.timeline;
  const key = `${at.boardId}/${b.id ?? b.path}`;
  const head = b.title ? `<figcaption>${esc(b.title)}</figcaption>` : "";
  if (!t?.ok) return `<figure class="block timeline">${head}<div class="ptr-err">Cannot show the timeline: ${esc(t?.error ?? "not read")}</div>${replies(b)}</figure>`;
  const drag = (/** @type {TimelineItem} */ it) => {
    const k = `${at.boardId}/${b.line}/${it.id}`;
    return b.actions && it.state === "queued" && !ui.work.get(k)?.busy ? k : "";
  };
  const groups = GROUPS.map((state) => {
    const items = t.items.filter((it) => it.state === state);
    if (!items.length) return "";
    const rows = items.map((it) => timelineRow(key, it, menu(b, at.boardId, it), panel(b, at.boardId, it), drag(it))).join("");
    return `<div class="tl-group"><div class="tl-group-head"><span class="wi wi-${state}"></span>${STATE_WORD[state]} <span class="muted">${items.length}</span></div>${rows}</div>`;
  }).join("");
  // Closed items arrive in the order they closed, so the latest is last.
  const closed = t.items.filter((it) => it.state === "done" || it.state === "cancelled").reverse();
  const ck = `${key}/closed`;
  const fold = closed.length
    ? `<details class="fold tl-closed" data-details="${esc(ck)}" ${ui.openDetails.has(ck) ? "open" : ""}><summary><span class="tl-group-head">Closed <span class="muted">${closed.length}</span></span></summary>${closed.map((it) => timelineRow(key, it)).join("")}</details>`
    : "";
  const body = t.items.length ? `<div class="tl-list">${groups}${fold}</div>` : `<p class="muted">No items yet.</p>`;
  return `<figure class="block timeline">${head}${body}${replies(b)}</figure>`;
};

/**
 * Running work, a row per active or review item: its title over its task tab's headline, whether its session works
 * or waits, and a link to the tab while it is live.
 * @type {Renderer<"cards">}
 */
export const cards = (seg, at) => {
  const b = seg.block;
  const t = seg.timeline;
  const head = b.title ? `<figcaption>${esc(b.title)}</figcaption>` : "";
  if (!t?.ok) return `<figure class="block cards">${head}<div class="ptr-err">Cannot show the cards: ${esc(t?.error ?? "not read")}</div>${replies(b)}</figure>`;
  const card = (/** @type {TimelineItem} */ it) => {
    const tab = liveTabNamed(it.tab);
    const line = tab?.headline
      ? `<p class="card-headline">${esc(tab.headline)}</p>`
      : `<p class="card-headline">${tab ? "No headline yet." : "No live tab: the session is not running."}</p>`;
    return `<div class="card card-${it.state} ${it.held ? "card-held" : ""}">${workIcon(it)}
      <div class="card-main"><div class="card-top">${titleLabel(it)}</div>${line}${turnLine(tab?.turn, "p", "card-turn")}${it.extra ? `<p class="card-extra">${esc(it.extra)}</p>` : ""}${panel(b, at.boardId, it)}</div>
      <span class="card-end">${prLabel(it)}${tagLabel(it, "card-tag")}${usageLabel(it, "card-usage")}${menu(b, at.boardId, it)}</span></div>`;
  };
  const body = t.items.length ? `<div class="card-grid">${t.items.map(card).join("")}</div>` : `<p class="muted">Nothing running.</p>`;
  return `<figure class="block cards">${head}${body}${replies(b)}</figure>`;
};
