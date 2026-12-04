import type { At, FieldSpec, Issue } from "../format/fields.ts";
import type { SegmentData } from "../protocol.ts";

/** What every parsed block carries besides its own type's fields. */
export interface BlockBase {
  id?: string;
  line: number;
  /** Hash of everything the user sees except replies and outcome, so neither reopens an answer. */
  hash: string;
  replies: string[];
  /** On an answer block: the agent's one-line statement of what the answer settled, shown when the block folds. */
  outcome?: string;
}

export interface BuildContext {
  /** The block's fields, already checked against the definition's table, without `id`, `replies`, and `outcome`. */
  fields: Record<string, string | string[]>;
  /** One field as text, or undefined when it is not set. */
  text: (key: string) => string | undefined;
  at: At;
  replies: string[];
  /** A raw type's body with its outer blank lines trimmed, and the board line it starts on. */
  body: string;
  bodyLine: number;
}

export interface LoadContext {
  /** The board file's directory, which paths resolve from. */
  baseDir: string;
  /** A read too slow to repeat on every poll may reuse a result up to this old. 0 always reads. */
  maxAgeMs: number;
}

export interface Loaded<B> {
  /** Goes to the page on the block's view segment. */
  data?: SegmentData;
  /** Why the block cannot show what it names. `board ask` refuses the board with it. */
  error?: string;
  /** Content the user sees that the board file does not hold. It is folded into the block's hash, so a change to it reopens an answer or redraws a frame. */
  seen?: string;
  /** Fields of the block that the read fills in. */
  fill?: Partial<B>;
}

/**
 * One block type, in one place: how it is written, how it is built, and what it reads from outside the board file.
 * The parser, the checker, and the view builder all go through `BLOCKS` in `index.ts`.
 * The page's half is the renderer of the same name under `web/`.
 */
export interface BlockDef<B extends { type: string }> {
  /** The type's fields, besides `id`. */
  fields: Record<string, FieldSpec>;
  /** The body is another language, so fields come only from the fence line. */
  raw?: true;
  /** The user answers it: it needs an `id`, takes `outcome`, and has a state on the page. */
  answer?: true;
  /** The type's own part of the block, or undefined after reporting why not through `at`. */
  build(ctx: BuildContext): Omit<B, "type"> | undefined;
  /** Reads what the block shows from outside the board file. The view builder calls it on every build, and `board ask` once. */
  load?(block: B & BlockBase, ctx: LoadContext): Loaded<B>;
  /** A check only `board ask` runs, because it is too slow for the page. */
  check?(block: B & BlockBase): Promise<Issue[]>;
}
