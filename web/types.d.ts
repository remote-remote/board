// The page's view of the wire. Every shape comes from src/protocol.ts, so `pnpm typecheck` fails when the page reads
// a field the server does not send.
import type { Block } from "../src/blocks/index.ts";
import type { TimelineItem, WorkVerb } from "../src/blocks/work.ts";
import type { Evidence, Option } from "../src/format/fields.ts";
import type { View, ViewBoard, ViewMessage, ViewSegment, ViewTab, BlockState, QueueRequest, WorkRequest } from "../src/protocol.ts";

export type { Block, BlockState, Evidence, Option, QueueRequest, TimelineItem, View, ViewBoard, ViewMessage, ViewSegment, ViewTab, WorkRequest, WorkVerb };

export type BlockType = Block["type"];
export type BlockSegment = Extract<ViewSegment, { kind: "block" }>;
/** A block segment whose block is one of the given types. */
export type SegmentOf<T extends BlockType> = BlockSegment & { block: Extract<Block, { type: T }> };
export type AnswerSegment = SegmentOf<"decision" | "checklist" | "question" | "approve">;
export type BlockOf<T extends BlockType> = Extract<Block, { type: T }>;

/** Where a block sits: its board, its place among the board's segments, and the key its page state hangs on. */
export interface Place {
  boardId: string;
  index: number;
  /** `<board>/<block id>`, or `<board>/#<index>` for a block with no id. */
  key: string;
}

/** Draws one block type. Pure: the same view and page state give the same HTML, so it runs in Node tests. */
export type Renderer<T extends BlockType = BlockType> = (seg: SegmentOf<T>, at: Place) => string;

/** What the user has typed or picked on a block but not queued. */
export interface Draft {
  note?: string;
  text?: string;
  message?: string;
  checks?: Set<string>;
  editing: boolean;
  /** Whether the user opened the block's note box. A block with a note shows it either way. */
  noteOpen?: boolean;
  /** What the block last asked of the user, such as a note before requesting changes. */
  hint?: string;
  /** The text of a work item's open form: a title, note, or reason. */
  work?: string;
}

/** One work item's controls on the page: whether its menu is open, the form open on it, a change in flight, and the last change's error. */
export interface WorkUi {
  menu?: boolean;
  form?: WorkVerb;
  busy?: boolean;
  error?: string;
}

export interface ActionContext {
  /** The `data-key` of the element: usually `<board>/<block id>`. */
  key: string;
  /** The element with `data-action`. */
  el: HTMLElement;
  root: HTMLElement;
}

/** Handles a click on an element with `data-action`. The page re-renders after it, unless it returns false. */
export type Action = (ctx: ActionContext) => void | false | Promise<void | false>;

/** Handles typing in an element with `data-field`, after the draft is updated. */
export type InputHandler = (el: HTMLTextAreaElement, key: string) => void;

declare global {
  interface Window {
    mermaid?: { initialize(config: object): void; render(id: string, source: string): Promise<{ svg: string }> };
  }
  interface Element {
    /** Moves a node without resetting its state, where the browser has it. */
    moveBefore?(node: Node, child: Node | null): void;
  }
}
