import { createHash } from "node:crypto";

export const ANSWER_TYPES = ["decision", "checklist", "question", "approve"] as const;
export const POINTER_TYPES = ["diff", "file", "log"] as const;
export const EVIDENCE_KINDS = ["measured", "cited", "inferred", "guess"] as const;

export type AnswerType = (typeof ANSWER_TYPES)[number];
export type PointerType = (typeof POINTER_TYPES)[number];
export type BlockType = AnswerType | PointerType | "evidence" | "mermaid" | "html" | "timeline" | "cards" | "reply" | "view";
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

const BLOCK_TYPES = new Set<string>([...ANSWER_TYPES, ...POINTER_TYPES, "evidence", "mermaid", "html", "timeline", "cards", "reply", "view"]);

export function isAnswerType(type: string): type is AnswerType {
  return (ANSWER_TYPES as readonly string[]).includes(type);
}

export interface Issue {
  line: number;
  block?: string;
  message: string;
}

export interface RawBlock {
  type: BlockType;
  attrs: Record<string, string>;
  stray: string[];
  body: string;
  /** 1-based line of the opening fence. */
  line: number;
  /** 1-based line of the closing fence, or the last line when the block is never closed. */
  end: number;
  closed: boolean;
}

export type Segment = { kind: "prose"; text: string; line: number } | { kind: "block"; raw: RawBlock };

export interface Option {
  key: string;
  label: string;
  recommended: boolean;
  note?: string;
}

export interface Evidence {
  kind: EvidenceKind;
  source?: string;
}

export interface PointerSpec {
  kind: PointerType;
  path?: string;
  lines?: [number, number];
  range?: string;
  paths?: string[];
  repo?: string;
  tail?: number;
}

interface Base {
  id?: string;
  line: number;
  /** Hash of everything the user sees except replies and outcome, so neither reopens an answer. */
  hash: string;
  replies: string[];
  /** On an answer block: the agent's one-line statement of what the answer settled, shown when the block folds. */
  outcome?: string;
}

export type Block = Base &
  (
    | { type: "decision"; question: string; options: Option[]; evidence?: Evidence }
    | { type: "checklist"; question: string; items: Option[]; evidence?: Evidence }
    | { type: "question"; question: string; placeholder?: string; evidence?: Evidence }
    | { type: "approve"; question: string; pointer: PointerSpec; evidence?: Evidence }
    | { type: "diff" | "file" | "log"; title?: string; pointer: PointerSpec }
    | { type: "evidence"; claim: string; evidence: Evidence }
    | { type: "mermaid"; title?: string; source: string; /** 1-based line of the source's first line. */ sourceLine: number }
    | { type: "html"; title?: string; html: string; /** A file to read the markup from, in place of a body. The view fills `html` from it. */ path?: string }
    | { type: "timeline"; title?: string; path: string }
    /** The active and review items of a timeline directory, as cards with their task tab's headline. */
    | { type: "cards"; title?: string; path: string }
    /** The agent's replies to a message the user sent from the page, which the page shows on that message's row. */
    | { type: "reply"; to: string }
    /** Starts a view: the page shows a board with views as inner tabs, each running to the next marker. */
    | { type: "view"; name: string }
  );

export type ParsedSegment = { kind: "prose"; text: string; line: number } | { kind: "block"; block: Block };

export interface ParsedBoard {
  title?: string;
  /** What the board's session is doing now, from the frontmatter. */
  headline?: string;
  segments: ParsedSegment[];
  issues: Issue[];
}

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})\s*$/;

/** Splits markdown into prose and known fenced blocks. Unknown fences stay in the prose. */
export function scan(src: string): Segment[] {
  const lines = src.split(/\r?\n/);
  const out: Segment[] = [];
  let prose: string[] = [];
  let proseStart = 1;
  const flush = (next: number) => {
    if (prose.some((l) => l.trim() !== "")) out.push({ kind: "prose", text: prose.join("\n"), line: proseStart });
    prose = [];
    proseStart = next;
  };

  for (let i = 0; i < lines.length; i++) {
    const m = OPEN_FENCE.exec(lines[i]);
    if (!m || (m[1][0] === "`" && m[2].includes("`"))) {
      prose.push(lines[i]);
      continue;
    }
    const fence = m[1];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const c = CLOSE_FENCE.exec(lines[j]);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) break;
    }
    const [type = "", ...rest] = m[2].trim().split(/\s+/);
    if (BLOCK_TYPES.has(type)) {
      flush(j + 2);
      const { attrs, stray } = parseAttrs(rest.join(" "));
      out.push({
        kind: "block",
        raw: {
          type: type as BlockType,
          attrs,
          stray,
          body: lines.slice(i + 1, j).join("\n"),
          line: i + 1,
          end: Math.min(j + 1, lines.length),
          closed: j < lines.length,
        },
      });
    } else {
      prose.push(...lines.slice(i, j + 1));
    }
    i = j;
  }
  flush(lines.length + 1);
  return out;
}

export function parseAttrs(info: string): { attrs: Record<string, string>; stray: string[] } {
  const attrs: Record<string, string> = {};
  const stray: string[] = [];
  const re = /([A-Za-z][\w-]*)=("([^"]*)"|\S+)|(\S+)/g;
  for (const m of info.matchAll(re)) {
    if (m[4] !== undefined) stray.push(m[4]);
    else attrs[m[1]] = m[3] ?? m[2];
  }
  return { attrs, stray };
}

const ID_RE = /^[A-Za-z0-9][\w.-]*$/;

/**
 * How a field's value is written. `text` is one `key: value` line or a fence `key=value`.
 * `options` is `- key: Label` lines. `words` is either, as `paths=a b` or `- a` lines.
 */
export type FieldKind = "text" | "options" | "words";
export interface FieldSpec {
  kind: FieldKind;
  required?: boolean;
}

const text: FieldSpec = { kind: "text" };
const requiredText: FieldSpec = { kind: "text", required: true };
const options: FieldSpec = { kind: "options", required: true };
const words: FieldSpec = { kind: "words" };

/** Every block type's fields, besides `id`. `raw` types read their body as another language, so their fields come only from the fence line. */
export const BLOCK_FIELDS: Record<BlockType, { raw?: true; fields: Record<string, FieldSpec> }> = {
  decision: { fields: { question: requiredText, options, evidence: text } },
  checklist: { fields: { question: requiredText, items: options, evidence: text } },
  question: { fields: { question: requiredText, placeholder: text, evidence: text } },
  approve: { fields: { question: requiredText, file: text, diff: text, log: text, repo: text, evidence: text } },
  diff: { fields: { range: text, paths: words, repo: text, title: text } },
  file: { fields: { path: requiredText, lines: text, title: text } },
  log: { fields: { path: requiredText, tail: text, title: text } },
  evidence: { fields: { claim: requiredText, kind: requiredText, source: text } },
  mermaid: { raw: true, fields: { title: text } },
  html: { raw: true, fields: { title: text, path: text } },
  timeline: { fields: { path: requiredText, title: text } },
  cards: { fields: { path: requiredText, title: text } },
  reply: { fields: { to: requiredText } },
  view: { fields: { name: requiredText } },
};

/** Fields every non-raw block takes. */
export const COMMON_FIELDS: Record<string, FieldSpec> = { replies: words };

/** Fields every answer block takes besides its own. */
export const ANSWER_FIELDS: Record<string, FieldSpec> = { outcome: text };

/** Checks each field against the type's table: known name, right kind, and required ones present. */
function checkFields(type: BlockType, fields: Record<string, unknown>, lineOf: (k: string) => number, at: At): void {
  const spec = BLOCK_FIELDS[type];
  const all: Record<string, FieldSpec> = spec.raw
    ? spec.fields
    : { ...spec.fields, ...(isAnswerType(type) ? ANSWER_FIELDS : {}), ...COMMON_FIELDS };
  for (const [k, v] of Object.entries(fields)) {
    const field = all[k];
    if (!field) {
      const where = spec.raw ? "allowed on the fence line: id, " : "allowed: ";
      at(`unknown field \`${k}\` in \`${type}\`; ${where}${Object.keys(all).join(", ")}`, lineOf(k));
    } else if (field.kind === "text" && Array.isArray(v)) at(`\`${k}\` takes one line of text, not a list`, lineOf(k));
    else if (field.kind === "options" && v !== "" && !Array.isArray(v)) at(`\`${k}\` must be a list of \`- key: Label\` lines`, lineOf(k));
  }
  for (const [k, field] of Object.entries(spec.fields)) {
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

  for (const seg of scan(src)) {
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

export function parseBlock(raw: RawBlock): { block?: Block; issues: Issue[] } {
  const issues: Issue[] = [];
  const id = raw.attrs.id;
  const at = (message: string, line = raw.line) => issues.push({ line, block: id, message });

  if (!raw.closed) at(`\`${raw.type}\` block is never closed`);
  for (const s of raw.stray) at(`unexpected \`${s}\` in the fence line; write key=value`);
  if (isAnswerType(raw.type) && !id) at(`\`${raw.type}\` block needs an id: \`\`\`${raw.type} id=some-id`);
  if (id !== undefined && !ID_RE.test(id)) at(`id \`${id}\` may use only letters, digits, ".", "_" and "-"`);

  const { id: _id, ...attrFields } = raw.attrs;
  if (BLOCK_FIELDS[raw.type].raw) {
    checkFields(raw.type, attrFields, () => raw.line, at);
    return parseRaw(raw, id, attrFields, issues, at);
  }
  const bodyLines: Record<string, number> = {};
  const body = parseBody(raw.body, raw.line + 1, at, bodyLines);
  for (const k of Object.keys(body)) if (k in attrFields) at(`\`${k}\` is already set on the fence line; set it once`, bodyLines[k]);
  const fields: Record<string, unknown> = { ...attrFields, ...body };
  checkFields(raw.type, fields, (k) => bodyLines[k] ?? raw.line, at);
  if (issues.length) return { issues };
  const replies = fields.replies === undefined ? [] : toStringList(fields.replies, "replies", at);
  delete fields.replies;
  const outcome = fields.outcome === undefined ? undefined : String(fields.outcome);
  delete fields.outcome;

  const str = (k: string) => (fields[k] === undefined ? undefined : String(fields[k]));
  const evidence = () => (fields.evidence === undefined ? undefined : parseEvidence(fields.evidence, at));
  const hash = createHash("sha256").update(JSON.stringify([raw.type, fields])).digest("hex").slice(0, 12);
  const base = { id, line: raw.line, hash, replies, outcome };

  let block: Block | undefined;
  switch (raw.type) {
    case "decision": {
      const options = parseOptions(fields.options, "options", at);
      if (options && options.length < 2) at("a decision needs at least two options");
      block = { ...base, type: "decision", question: str("question")!, options: options ?? [], evidence: evidence() };
      break;
    }
    case "checklist": {
      const items = parseOptions(fields.items, "items", at);
      if (items && items.length < 1) at("a checklist needs at least one item");
      block = { ...base, type: "checklist", question: str("question")!, items: items ?? [], evidence: evidence() };
      break;
    }
    case "question":
      block = { ...base, type: "question", question: str("question")!, placeholder: str("placeholder"), evidence: evidence() };
      break;
    case "approve": {
      const kinds = POINTER_TYPES.filter((k) => fields[k] !== undefined);
      if (kinds.length !== 1) {
        at("`approve` needs exactly one pointer: `file: path[:10-40]`, `diff: <range>`, or `log: path`");
        break;
      }
      const pointer = approvePointer(kinds[0], String(fields[kinds[0]]), str("repo"), at);
      if (pointer) block = { ...base, type: "approve", question: str("question")!, pointer, evidence: evidence() };
      break;
    }
    case "diff":
      block = {
        ...base,
        type: "diff",
        title: str("title"),
        pointer: {
          kind: "diff",
          range: str("range"),
          paths: fields.paths === undefined ? undefined : toStringList(fields.paths, "paths", at, true),
          repo: str("repo"),
        },
      };
      break;
    case "file": {
      const lines = fields.lines === undefined ? undefined : parseRange(String(fields.lines), at);
      block = { ...base, type: "file", title: str("title"), pointer: { kind: "file", path: str("path"), lines } };
      break;
    }
    case "log": {
      const tail = fields.tail === undefined ? 40 : Number(fields.tail);
      if (!Number.isInteger(tail) || tail < 1) at("`tail` must be a positive whole number");
      block = { ...base, type: "log", title: str("title"), pointer: { kind: "log", path: str("path"), tail } };
      break;
    }
    case "evidence": {
      const ev = parseEvidence({ kind: fields.kind, source: fields.source }, at);
      if (ev) block = { ...base, type: "evidence", claim: str("claim")!, evidence: ev };
      break;
    }
    case "timeline":
      block = { ...base, type: "timeline", title: str("title"), path: str("path")! };
      break;
    case "cards":
      block = { ...base, type: "cards", title: str("title"), path: str("path")! };
      break;
    case "reply":
      if (!replies.length) at("`reply` needs `replies:`, the lines to show on the message");
      block = { ...base, type: "reply", to: str("to")! };
      break;
    case "view":
      block = { ...base, type: "view", name: str("name")! };
      break;
  }
  return issues.length ? { issues } : { block, issues };
}

type At = (message: string, line?: number) => void;

/** A `mermaid` or `html` body is written for another parser, so it skips `parseBody`; fields come only from the fence line. */
function parseRaw(raw: RawBlock, id: string | undefined, fields: Record<string, string>, issues: Issue[], at: At): { block?: Block; issues: Issue[] } {
  const leading = /^(\s*\n)*/.exec(raw.body)![0];
  const body = raw.body.slice(leading.length).trimEnd();
  if (raw.type === "html" && fields.path !== undefined) {
    if (body) at("`html` takes either markup between the fences or `path=`, not both");
  } else if (!body) at(raw.type === "mermaid" ? "`mermaid` needs diagram source between the fences" : "`html` needs markup between the fences or a `path=` to a file");
  if (raw.type === "html") {
    const load = networkLoad(body);
    if (load) at(`\`html\` ${load}`);
  }
  if (issues.length) return { issues };
  const hash = createHash("sha256").update(JSON.stringify([raw.type, fields, body])).digest("hex").slice(0, 12);
  const base = { id, line: raw.line, hash, replies: [], title: fields.title };
  if (raw.type === "html") return { block: { ...base, type: "html", html: body, path: fields.path }, issues };
  return { block: { ...base, type: "mermaid", source: body, sourceLine: raw.line + leading.split("\n").length }, issues };
}

/** A resource the browser would fetch: a src, srcset, poster, data, or href on a loading tag, a background attribute, a CSS url(), or an @import. A plain link is not a load. */
const NETWORK_LOAD = /<(?:script|link|img|iframe|source|video|audio|embed|object|image|use|input)\b[^>]*?(?<![\w-])(?:src|srcset|href|data|poster)\s*=\s*["']?(?:https?:)?\/\/[^\s"'>]*|<[a-z][\w-]*\b[^>]*?(?<![\w-])background\s*=\s*["']?(?:https?:)?\/\/[^\s"'>]*|url\(\s*["']?(?:https?:)?\/\/[^\s"')]*|@import\s+(?:url\()?\s*["']?(?:https?:)?\/\/[^\s"';)]*/i;

/** Why `board ask` refuses this markup, or undefined when it loads nothing from the network. */
export function networkLoad(html: string): string | undefined {
  const load = NETWORK_LOAD.exec(html);
  return load ? `loads \`${load[0].trim()}\` from the network, which the page blocks; inline the CSS, scripts, and images (data: URLs)` : undefined;
}

const FIELD_LINE = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/;
const ITEM_LINE = /^\s*-(?:\s+(.*))?$/;

/**
 * Reads a block body: `key: value` lines, and `key:` followed by `- item` lines.
 * Everything after `key: ` is the value, so colons, `#`, and brackets in prose stay literal.
 * Fills `lines` with the line each field starts on.
 */
export function parseBody(body: string, firstLine: number, at: At, lines: Record<string, number> = {}): Record<string, string | string[]> {
  const fields: Record<string, string | string[]> = {};
  let list: string[] | undefined;
  body.split("\n").forEach((text, i) => {
    const line = firstLine + i;
    if (text.trim() === "") return;
    const item = ITEM_LINE.exec(text);
    if (item) {
      if (list) list.push(unquote((item[1] ?? "").trim()));
      else at("a `- item` line must follow a `key:` line with no value", line);
      return;
    }
    list = undefined;
    const field = FIELD_LINE.exec(text);
    if (!field) {
      at(`expected \`key: value\` or \`- item\`, got \`${text.trim()}\`; keep each value on one line`, line);
      return;
    }
    const [, key, value = ""] = field;
    if (key in fields) at(`duplicate field \`${key}\``, line);
    else lines[key] = line;
    if (value.trim() === "") fields[key] = list = [];
    else fields[key] = unquote(value.trim());
  });
  for (const [k, v] of Object.entries(fields)) if (Array.isArray(v) && v.length === 0) fields[k] = "";
  return fields;
}

/** Strips one pair of matching outer quotes, which boards written for the old YAML parser used. */
function unquote(s: string): string {
  const q = s[0];
  if (s.length >= 2 && (q === '"' || q === "'") && s.at(-1) === q && !s.slice(1, -1).includes(q)) return s.slice(1, -1);
  return s;
}

function toStringList(v: unknown, name: string, at: At, splitSpaces = false): string[] {
  if (typeof v === "string") return splitSpaces ? v.split(/\s+/).filter(Boolean) : [v];
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) return v.map(String);
  at(`\`${name}\` must be a string or a list of strings`);
  return [];
}

/**
 * An option is `- key: Label | recommended | note`. Only " | " with spaces splits,
 * so "a|b" stays in the label.
 */
export function parseOptions(v: unknown, name: string, at: At): Option[] | undefined {
  if (!Array.isArray(v)) {
    at(`\`${name}\` must be a list of \`- key: Label\` lines`);
    return undefined;
  }
  const out: Option[] = [];
  const keys = new Set<string>();
  for (const item of v) {
    const m = typeof item === "string" ? /^([^\s:]+):(?:\s+(.*))?$/.exec(item) : null;
    if (!m) {
      at(`each of \`${name}\` must be \`- key: Label | recommended | note\`, got \`${String(item)}\``);
      continue;
    }
    const [, key, value] = m;
    if (!ID_RE.test(key)) at(`option key \`${key}\` may use only letters, digits, ".", "_" and "-"`);
    if (keys.has(key)) at(`duplicate option key \`${key}\``);
    keys.add(key);
    const parts = value === undefined ? [key] : unquote(value.trim()).split(" | ").map((p) => p.trim());
    const label = parts.shift() || key;
    let recommended = false;
    const rest: string[] = [];
    for (const p of parts) {
      if (p === "recommended") recommended = true;
      else if (p) rest.push(p);
    }
    out.push({ key, label, recommended, note: rest.length ? rest.join(" | ") : undefined });
  }
  return out;
}

/** Accepts `kind, source` as one string, or `{ kind, source }`. */
export function parseEvidence(v: unknown, at: At): Evidence | undefined {
  let kind: unknown;
  let source: unknown;
  if (typeof v === "string") {
    const i = v.indexOf(",");
    kind = (i < 0 ? v : v.slice(0, i)).trim();
    source = i < 0 ? undefined : v.slice(i + 1).trim();
  } else if (v && typeof v === "object") {
    ({ kind, source } = v as Record<string, unknown>);
  }
  if (!(EVIDENCE_KINDS as readonly unknown[]).includes(kind)) {
    at(`evidence kind must be one of ${EVIDENCE_KINDS.join(", ")}, got \`${String(kind)}\``);
    return undefined;
  }
  return { kind: kind as EvidenceKind, source: source === undefined || source === "" ? undefined : String(source) };
}

function parseRange(s: string, at: At): [number, number] | undefined {
  const m = /^(\d+)(?:-(\d+))?$/.exec(s.trim());
  if (!m || Number(m[1]) < 1 || (m[2] !== undefined && Number(m[2]) < Number(m[1]))) {
    at(`line range must look like 10-40, got \`${s}\``);
    return undefined;
  }
  return [Number(m[1]), Number(m[2] ?? m[1])];
}

function approvePointer(kind: PointerType, value: string, repo: string | undefined, at: At): PointerSpec | undefined {
  if (kind === "diff") return { kind, range: value, repo };
  if (kind === "log") return { kind, path: value, tail: 40 };
  const m = /^(.*?):(\d+(?:-\d+)?)$/.exec(value);
  if (!m) return { kind, path: value };
  const lines = parseRange(m[2], at);
  return lines ? { kind, path: m[1], lines } : undefined;
}
