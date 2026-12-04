import { createHash } from "node:crypto";
import { defOf, isBlockType, type Block, type BlockType } from "../blocks/index.ts";
import { ID_RE, parseBody, text, toStringList, words, type At, type FieldSpec, type Issue } from "./fields.ts";
import { scan, type RawBlock } from "./scan.ts";

export type ParsedSegment = { kind: "prose"; text: string; line: number } | { kind: "block"; block: Block };

export interface ParsedBoard {
  title?: string;
  /** What the board's session is doing now, from the frontmatter. */
  headline?: string;
  segments: ParsedSegment[];
  issues: Issue[];
}

/** Splits a board into prose and its blocks, as written. The edits in `edit.ts` work on this, so they keep every other byte. */
export const scanBoard = (src: string) => scan(src, isBlockType);

/** Fields every block with a `key: value` body takes. */
export const COMMON_FIELDS: Record<string, FieldSpec> = { replies: words };

/** Fields every answer block takes besides its own. */
export const ANSWER_FIELDS: Record<string, FieldSpec> = { outcome: text };

/**
 * The block hash. Sent and queued answers carry it, and an answer whose hash no longer matches its block reopens, so
 * the same source must keep giving the same hash. `withSeen` is the only other place a hash is made.
 */
const blockHash = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);

/** Folds content the user sees but the board file does not hold, such as an approval's diff, into a block's hash. */
export const withSeen = (hash: string, seen: string) => createHash("sha256").update(hash + seen).digest("hex").slice(0, 12);

/** Checks each field against the type's table: known name, right kind, and required ones present. */
function checkFields(type: BlockType, fields: Record<string, unknown>, lineOf: (k: string) => number, at: At): void {
  const def = defOf(type);
  const all: Record<string, FieldSpec> = def.raw ? def.fields : { ...def.fields, ...(def.answer ? ANSWER_FIELDS : {}), ...COMMON_FIELDS };
  for (const [k, v] of Object.entries(fields)) {
    const field = all[k];
    if (!field) {
      const where = def.raw ? "allowed on the fence line: id, " : "allowed: ";
      at(`unknown field \`${k}\` in \`${type}\`; ${where}${Object.keys(all).join(", ")}`, lineOf(k));
    } else if (field.kind === "text" && Array.isArray(v)) at(`\`${k}\` takes one line of text, not a list`, lineOf(k));
    else if (field.kind === "options" && v !== "" && !Array.isArray(v)) at(`\`${k}\` must be a list of \`- key: Label\` lines`, lineOf(k));
  }
  for (const [k, field] of Object.entries(def.fields)) {
    if (field.required && (fields[k] === undefined || fields[k] === null || fields[k] === "")) at(`\`${type}\` needs \`${k}\``);
  }
}

/** Frontmatter: `---` on the first line, `key: value` lines, then `---`. */
export const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;
const FRONT_KEYS = new Set(["headline"]);

function readFrontmatter(src: string, issues: Issue[]): { fields: Record<string, string>; rest: string } {
  const m = src.startsWith("---") ? FRONTMATTER.exec(src) : null;
  if (!m || m.index !== 0) return { fields: {}, rest: src };
  const fields: Record<string, string> = {};
  m[1].split(/\r?\n/).forEach((l, k) => {
    if (!l.trim()) return;
    const line = k + 2;
    const kv = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(l);
    if (!kv) issues.push({ line, message: "frontmatter lines are `key: value`" });
    else if (!FRONT_KEYS.has(kv[1])) issues.push({ line, message: `unknown frontmatter key \`${kv[1]}\`; the known one is \`headline\`` });
    else fields[kv[1]] = (kv[2] ?? "").trim();
  });
  // Blank lines keep the frontmatter's place, so every line number below it stays true.
  return { fields, rest: "\n".repeat(m[0].split("\n").length - 1) + src.slice(m[0].length) };
}

export function parseBoard(text: string): ParsedBoard {
  const issues: Issue[] = [];
  const { fields: front, rest: src } = readFrontmatter(text, issues);
  const segments: ParsedSegment[] = [];
  const seen = new Map<string, number>();
  const views = new Map<string, number>();
  let title: string | undefined;

  for (const seg of scanBoard(src)) {
    if (seg.kind === "prose") {
      title ??= /^#\s+(.+)$/m.exec(seg.text)?.[1].trim();
      segments.push(seg);
      continue;
    }
    const { block, issues: blockIssues } = parseBlock(seg.raw);
    issues.push(...blockIssues);
    if (!block) continue;
    if (block.id) {
      const prev = seen.get(block.id);
      if (prev !== undefined) {
        issues.push({ line: block.line, block: block.id, message: `duplicate id \`${block.id}\`, first used on line ${prev}` });
        continue;
      }
      seen.set(block.id, block.line);
    }
    if (block.type === "view") {
      const prev = views.get(block.name);
      if (prev !== undefined) {
        issues.push({ line: block.line, message: `duplicate view \`${block.name}\`, first used on line ${prev}` });
        continue;
      }
      views.set(block.name, block.line);
    }
    segments.push({ kind: "block", block });
  }
  return { title, headline: front.headline || undefined, segments, issues };
}

/** Builds one block through its definition in `BLOCKS`. A block with any issue is left off the board. */
export function parseBlock(raw: RawBlock): { block?: Block; issues: Issue[] } {
  const issues: Issue[] = [];
  const id = raw.attrs.id;
  const at: At = (message, line = raw.line) => issues.push({ line, block: id, message });
  const type = raw.type as BlockType;
  const def = defOf(type);

  if (!raw.closed) at(`\`${type}\` block is never closed`);
  for (const s of raw.stray) at(`unexpected \`${s}\` in the fence line; write key=value`);
  if (def.answer && !id) at(`\`${type}\` block needs an id: \`\`\`${type} id=some-id`);
  if (id !== undefined && !ID_RE.test(id)) at(`id \`${id}\` may use only letters, digits, ".", "_" and "-"`);

  const { id: _id, ...attrFields } = raw.attrs;
  let fields: Record<string, string | string[]> = attrFields;
  let body = "";
  let bodyLine = raw.line + 1;
  let hash: string;
  if (def.raw) {
    // The body is written for another parser, so it is kept as source.
    checkFields(type, fields, () => raw.line, at);
    const leading = /^(\s*\n)*/.exec(raw.body)![0];
    body = raw.body.slice(leading.length).trimEnd();
    bodyLine = raw.line + leading.split("\n").length;
    hash = blockHash([type, fields, body]);
  } else {
    const bodyLines: Record<string, number> = {};
    const parsed = parseBody(raw.body, raw.line + 1, at, bodyLines);
    for (const k of Object.keys(parsed)) if (k in attrFields) at(`\`${k}\` is already set on the fence line; set it once`, bodyLines[k]);
    fields = { ...attrFields, ...parsed };
    checkFields(type, fields, (k) => bodyLines[k] ?? raw.line, at);
    if (issues.length) return { issues };
  }
  const replies = fields.replies === undefined ? [] : toStringList(fields.replies, "replies", at);
  const outcome = fields.outcome === undefined ? undefined : String(fields.outcome);
  if (!def.raw) {
    // Replies and the outcome stay out of the hash, so neither reopens an answer.
    delete fields.replies;
    delete fields.outcome;
    hash = blockHash([type, fields]);
  }

  const text = (k: string) => (fields[k] === undefined ? undefined : String(fields[k]));
  const part = def.build({ fields, text, at, replies, body, bodyLine });
  if (issues.length || !part) return { issues };
  return { block: { ...part, id, line: raw.line, hash: hash!, replies, outcome, type } as Block, issues };
}

