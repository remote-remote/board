/** A problem in a board file, which `board ask` prints as `file:line: message` and the page lists for the agent. */
export interface Issue {
  line: number;
  block?: string;
  message: string;
}

/** Reports an issue on the block being parsed, at the block's first line unless a line is given. */
export type At = (message: string, line?: number) => void;

/**
 * How a field's value is written. `text` is one `key: value` line or a fence `key=value`.
 * `options` is `- key: Label` lines. `words` is either, as `paths=a b` or `- a` lines.
 */
export type FieldKind = "text" | "options" | "words";
export interface FieldSpec {
  kind: FieldKind;
  required?: boolean;
}

export const text: FieldSpec = { kind: "text" };
export const requiredText: FieldSpec = { kind: "text", required: true };
export const options: FieldSpec = { kind: "options", required: true };
export const words: FieldSpec = { kind: "words" };

export const ID_RE = /^[A-Za-z0-9][\w.-]*$/;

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

export function toStringList(v: unknown, name: string, at: At, splitSpaces = false): string[] {
  if (typeof v === "string") return splitSpaces ? v.split(/\s+/).filter(Boolean) : [v];
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) return v.map(String);
  at(`\`${name}\` must be a string or a list of strings`);
  return [];
}

export interface Option {
  key: string;
  label: string;
  recommended: boolean;
  note?: string;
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

export const EVIDENCE_KINDS = ["measured", "cited", "inferred", "guess"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface Evidence {
  kind: EvidenceKind;
  source?: string;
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

export function parseRange(s: string, at: At): [number, number] | undefined {
  const m = /^(\d+)(?:-(\d+))?$/.exec(s.trim());
  if (!m || Number(m[1]) < 1 || (m[2] !== undefined && Number(m[2]) < Number(m[1]))) {
    at(`line range must look like 10-40, got \`${s}\``);
    return undefined;
  }
  return [Number(m[1]), Number(m[2] ?? m[1])];
}
