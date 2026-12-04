import { approve, checklist, decision, question, type Approve, type Checklist, type Decision, type Question } from "./answers.ts";
import type { BlockBase, BlockDef } from "./def.ts";
import { evidence, type EvidenceBlock } from "./evidence.ts";
import { html, type Html } from "./html.ts";
import { mermaid, type MermaidBlock } from "./mermaid.ts";
import { diff, file, log, type PointerBlock } from "./pointers.ts";
import { reply, type Reply } from "./reply.ts";
import { view, type ViewMarker } from "./view.ts";
import { cards, timeline, type Cards, type Timeline } from "./work.ts";

/**
 * Every block type a board can hold. To add one: define it in a file here, list it in `BLOCKS` and `Block`, give it a
 * renderer of the same name under `web/`, and document it under its own `### \`type\`` heading in `skills/board/SKILL.md`.
 * Tests fail when the three disagree.
 */
export const BLOCKS = { decision, checklist, question, approve, diff, file, log, evidence, mermaid, html, timeline, cards, reply, view };

export type BlockType = keyof typeof BLOCKS;

export type Block = BlockBase & (Decision | Checklist | Question | Approve | PointerBlock | EvidenceBlock | MermaidBlock | Html | Timeline | Cards | Reply | ViewMarker);

export type AnswerBlock = Extract<Block, { type: "decision" | "checklist" | "question" | "approve" }>;
export type AnswerType = AnswerBlock["type"];

export const isBlockType = (type: string): type is BlockType => Object.hasOwn(BLOCKS, type);

/** A block's definition, typed loosely for code that handles every type the same way. */
export const defOf = (type: BlockType): BlockDef<Block> => BLOCKS[type] as unknown as BlockDef<Block>;

export const isAnswerType = (type: string): type is AnswerType => isBlockType(type) && defOf(type).answer === true;

export type { BlockBase, BlockDef, LoadContext, Loaded } from "./def.ts";
