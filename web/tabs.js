// The board list: which tab is shown, the user's drag order, and removing a board from the page.
/** @import { ViewTab } from "./types.d.ts" */
import { dismissBoard } from "./api.js";
import { esc } from "./markup.js";
import { KEYS, liveTabs, storage, ui } from "./state.js";

const hashBoard = () => /^#board-([0-9a-f]+)$/.exec(location.hash)?.[1];

/** Takes a linked board once its tab arrives, else keeps the shown tab, else the last tab picked, the first with open questions, or the first. @param {ViewTab[]} tabs */
export function pickTab(tabs) {
  const shown = (/** @type {string | null} */ id) => !!id && tabs.some((t) => t.id === id);
  if (ui.wanted && shown(ui.wanted)) {
    [ui.selected, ui.wanted] = [ui.wanted, null];
    storage.setItem(KEYS.tab, ui.selected);
  }
  if (shown(ui.selected)) return;
  const remembered = storage.getItem(KEYS.tab);
  ui.selected = (shown(remembered) ? remembered : (tabs.find((t) => t.open) ?? tabs[0])?.id) ?? null;
}

/** The user's drag order, kept in this browser. A tab it does not list keeps its posted place after the listed ones. @param {ViewTab[]} tabs */
export function ordered(tabs) {
  /** @type {string[]} */
  const saved = JSON.parse(storage.getItem(KEYS.tabOrder) ?? "[]");
  const rank = (/** @type {ViewTab} */ t) => {
    const i = saved.indexOf(t.id);
    return i < 0 ? saved.length : i;
  };
  return tabs
    .map((t, i) => /** @type {const} */ ([t, i]))
    .sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j)
    .map(([t]) => t);
}

/** @param {ViewTab} t */
export function tabButton(t) {
  const on = t.id === ui.selected;
  const count = t.open ? `<span class="tab-count" title="${t.open} waiting on you">${t.open}</span>` : "";
  // The mark says whether the tab's session works or waits on the user, once a hook has said. Its shape differs per state.
  const turn = t.turn ? `<span class="tab-dot turn-${t.turn.state}" title="${t.turn.state === "working" ? "Working" : "Waiting on you"}"></span>` : `<span class="tab-dot"></span>`;
  const headline = t.headline ? `<span class="tab-headline">${esc(t.headline)}</span>` : "";
  return `<div class="tab ${on ? "is-selected" : ""}" draggable="true" data-id="${esc(t.id)}">
    <button class="tab-pick" role="tab" aria-selected="${on}" data-tab="${esc(t.id)}" title="${esc(t.file)}">${turn}<span class="tab-text"><span class="tab-name">${esc(t.name)}</span>${headline}</span>${count}</button>
    <button class="tab-close" data-dismiss="${esc(t.id)}" title="Remove from the page" aria-label="Remove ${esc(t.name)} from the page">×</button></div>`;
}

/** The element a click, drag, or key event started on. @param {Event} e */
const target = (e) => /** @type {HTMLElement} */ (e.target);

/**
 * Wires the board list: clicks pick or remove a tab, drags reorder, and a `#board-<id>` link opens its tab.
 * @param {HTMLElement} tabBar
 * @param {(pick?: string) => void} render  `pick` is a tab the user just chose, which render scrolls the bar to.
 */
export function initTabs(tabBar, render) {
  ui.wanted = hashBoard() ?? null;

  const selectTab = (/** @type {string | undefined} */ id) => {
    if (!id) return;
    if (!liveTabs().some((t) => t.id === id)) return void (ui.wanted = id);
    ui.wanted = null;
    if (id === ui.selected) return;
    storage.setItem(KEYS.tab, id);
    history.replaceState(null, "", `#board-${id}`);
    render(id);
  };

  tabBar.addEventListener("click", async (e) => {
    const dismiss = /** @type {HTMLElement | null} */ (target(e).closest("[data-dismiss]"))?.dataset.dismiss;
    if (dismiss) return void (await dismissBoard(dismiss));
    selectTab(/** @type {HTMLElement | null} */ (target(e).closest("[data-tab]"))?.dataset.tab);
  });
  addEventListener("hashchange", () => selectTab(hashBoard()));

  /** @type {string | null} */
  let dragging = null;
  const tabOf = (/** @type {Event} */ e) => /** @type {HTMLElement | null} */ (target(e).closest(".tab"));
  const allTabs = () => /** @type {HTMLElement[]} */ ([...tabBar.querySelectorAll(".tab")]);
  tabBar.addEventListener("dragstart", (e) => {
    dragging = tabOf(e)?.dataset.id ?? null;
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  });
  tabBar.addEventListener("dragover", (e) => {
    if (!dragging) return;
    e.preventDefault();
    const over = tabOf(e);
    for (const t of allTabs()) t.classList.toggle("drop-before", t === over && over.dataset.id !== dragging);
  });
  tabBar.addEventListener("dragend", () => {
    dragging = null;
    for (const t of tabBar.querySelectorAll(".drop-before")) t.classList.remove("drop-before");
  });
  tabBar.addEventListener("drop", (e) => {
    e.preventDefault();
    const over = tabOf(e)?.dataset.id;
    const ids = allTabs().map((t) => t.dataset.id ?? "").filter((id) => id !== dragging);
    if (!dragging) return;
    // Dropped on a tab: the dragged one goes before it. Dropped on the empty end of the bar: it goes last.
    const at = over && over !== dragging ? ids.indexOf(over) : ids.length;
    ids.splice(at, 0, dragging);
    storage.setItem(KEYS.tabOrder, JSON.stringify(ids));
    dragging = null;
    render();
  });
}
