import { options, parseEvidence, parseOptions, requiredText, text, type Evidence, type Option } from "../format/fields.ts";
import type { BlockDef, BuildContext } from "./def.ts";
import { approvePointer, POINTER_TYPES, resolvePointer, type PointerSpec } from "./pointers.ts";

/** The blocks the user answers. Each needs an `id`, and its state on the page comes from the queue, the answers, and the acks. */

export interface Decision {
  type: "decision";
  question: string;
  options: Option[];
  evidence?: Evidence;
}

export interface Checklist {
  type: "checklist";
  question: string;
  items: Option[];
  evidence?: Evidence;
}

export interface Question {
  type: "question";
  question: string;
  placeholder?: string;
  evidence?: Evidence;
}

export interface Approve {
  type: "approve";
  question: string;
  pointer: PointerSpec;
  evidence?: Evidence;
}

const evidence = ({ fields, at }: BuildContext) => (fields.evidence === undefined ? undefined : parseEvidence(fields.evidence, at));

export const decision: BlockDef<Decision> = {
  answer: true,
  fields: { question: requiredText, options, evidence: text },
  build(ctx) {
    const opts = parseOptions(ctx.fields.options, "options", ctx.at);
    if (opts && opts.length < 2) ctx.at("a decision needs at least two options");
    return { question: ctx.text("question")!, options: opts ?? [], evidence: evidence(ctx) };
  },
};

export const checklist: BlockDef<Checklist> = {
  answer: true,
  fields: { question: requiredText, items: options, evidence: text },
  build(ctx) {
    const items = parseOptions(ctx.fields.items, "items", ctx.at);
    if (items && items.length < 1) ctx.at("a checklist needs at least one item");
    return { question: ctx.text("question")!, items: items ?? [], evidence: evidence(ctx) };
  },
};

export const question: BlockDef<Question> = {
  answer: true,
  fields: { question: requiredText, placeholder: text, evidence: text },
  build: (ctx) => ({ question: ctx.text("question")!, placeholder: ctx.text("placeholder"), evidence: evidence(ctx) }),
};

export const approve: BlockDef<Approve> = {
  answer: true,
  fields: { question: requiredText, file: text, diff: text, log: text, repo: text, evidence: text },
  build(ctx) {
    const kinds = POINTER_TYPES.filter((k) => ctx.fields[k] !== undefined);
    if (kinds.length !== 1) {
      ctx.at("`approve` needs exactly one pointer: `file: path[:10-40]`, `diff: <range>`, or `log: path`");
      return undefined;
    }
    const pointer = approvePointer(kinds[0], String(ctx.fields[kinds[0]]), ctx.text("repo"), ctx.at);
    return pointer && { question: ctx.text("question")!, pointer, evidence: evidence(ctx) };
  },
  // The user approves what the pointer shows, so a change to that content reopens the approval.
  load(block, ctx) {
    const pointer = resolvePointer(block.pointer, ctx);
    return pointer.ok ? { data: { pointer }, seen: pointer.text } : { data: { pointer }, error: pointer.error };
  },
};
