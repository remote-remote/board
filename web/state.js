// What the page remembers: the view the server last sent, and what the user has open, picked, or typed. Renderers read
// it and event handlers change it. Nothing here touches the DOM, so renderers run in Node tests.
/** @import { BlockSegment, Draft, View, ViewTab, WorkUi } from "./types.d.ts" */

/** Every key the page keeps in this browser's storage. `index.html` reads `theme` before first paint. */
export const KEYS = { tab: "board-tab", tabOrder: "board-tab-order", views: "board-views", theme: "board-theme" };

/** @type {Map<string, string>} */
const memory = new Map();
/** The browser's storage, or memory where there is none, as in a Node test. */
export const storage =
  typeof localStorage === "object" && localStorage
    ? localStorage
    : {
        getItem: (/** @type {string} */ k) => memory.get(k) ?? null,
        setItem: (/** @type {string} */ k, /** @type {string} */ v) => void memory.set(k, v),
        removeItem: (/** @type {string} */ k) => void memory.delete(k),
      };

export const ui = {
  /** @type {View | null} */
  view: null,
  /** The board id whose tab is shown. Set by a click, a `#board-<id>` link, or `pickTab` when it is not on the page. @type {string | null} */
  selected: null,
  /** A linked board whose tab has not reached the page yet, as when the link is opened right after `board ask`. @type {string | null} */
  wanted: null,
  /** Per-block drafts the user has not queued yet, keyed board/block. @type {Map<string, Draft>} */
  drafts: new Map(),
  /** Rows and pointers the user opened or closed, by their `data-details` key, so a re-render keeps them. @type {Set<string>} */
  openDetails: new Set(),
  /** @type {Set<string>} */
  closedDetails: new Set(),
  /** The view the user last picked on each board. @type {Record<string, string>} */
  pickedViews: JSON.parse(storage.getItem(KEYS.views) ?? "{}"),
  /** The answer block the keys act on, as `<board>/<block id>`. Set by J, K, or a click in a block. @type {string | null} */
  cursor: null,
  /** @type {string} */
  theme: "light",
  /** Each work item's controls, by `<board>/<block line>/<item id>`. @type {Map<string, WorkUi>} */
  work: new Map(),
  /** The copy button that copied last, while it still says so. @type {{ key: string, ok: boolean } | null} */
  copied: null,
};

/** @param {string} key */
export function draft(key) {
  let d = ui.drafts.get(key);
  if (!d) ui.drafts.set(key, (d = { note: undefined, text: undefined, checks: undefined, editing: false }));
  return d;
}

/** The tabs the page shows: every tab whose session has not ended. @returns {ViewTab[]} */
export const liveTabs = () => (ui.view?.tabs ?? []).filter((t) => !t.ended);

/** The live tab with this name, which a work item's `task:` header points at. @param {string | undefined} name */
export const liveTabNamed = (name) => (name ? liveTabs().find((t) => t.name === name) : undefined);

/**
 * The board and block segment a `<board>/<block id>` key names.
 * @param {string} key
 * @returns {{ bd?: ViewTab, seg?: BlockSegment }}
 */
export function findSeg(key) {
  const [boardId, blockId] = key.split("/");
  for (const bd of ui.view?.tabs ?? []) {
    if (bd.id !== boardId) continue;
    const seg = bd.segments.find((x) => x.kind === "block" && x.block.id === blockId);
    return { bd, seg: seg?.kind === "block" ? seg : undefined };
  }
  return {};
}
