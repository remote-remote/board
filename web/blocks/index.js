// Every block type's renderer, by the type's name in `BLOCKS` in src/blocks/index.ts. `test/page.test.js` fails when
// a type has a definition but no renderer. A module here may also export `actions` (clicks on `data-action`) and
// `inputs` (typing in `data-field`), which app.js collects below.
/** @import { Action, BlockSegment, BlockType, InputHandler, Place } from "../types.d.ts" */
import * as answers from "./answers.js";
import { evidence } from "./evidence.js";
import { html } from "./html.js";
import { mermaid } from "./mermaid.js";
import { pointer } from "./pointers.js";
import * as work from "./work.js";

/**
 * One entry per block type. A family's renderer takes any of its types, so the entries are typed loosely here, and
 * each renderer declares the types it draws.
 * @type {Record<BlockType, (seg: any, at: Place) => string>}
 */
export const RENDERERS = {
  decision: answers.answer,
  checklist: answers.answer,
  question: answers.answer,
  approve: answers.answer,
  diff: pointer,
  file: pointer,
  log: pointer,
  evidence,
  mermaid,
  html,
  timeline: work.timeline,
  cards: work.cards,
  // Shown on its message's row, by board.js.
  reply: () => "",
  // Drawn as the board's inner tabs, by board.js.
  view: () => "",
};

/** @param {BlockSegment} seg @param {Place} at */
export const renderBlock = (seg, at) => RENDERERS[seg.block.type](seg, at);

/** @type {Record<string, Action>} */
export const blockActions = { ...answers.actions, ...work.actions };

/** @type {Record<string, InputHandler>} */
export const blockInputs = { ...answers.inputs };
