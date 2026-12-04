import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseRange, requiredText, text, toStringList, words, type At } from "../format/fields.ts";
import type { BlockDef, LoadContext } from "./def.ts";

/** The blocks that show content read from disk or from git: `diff`, `file`, and `log`. An `approve` block carries one too. */

export const POINTER_TYPES = ["diff", "file", "log"] as const;
export type PointerType = (typeof POINTER_TYPES)[number];

export interface PointerSpec {
  kind: PointerType;
  path?: string;
  lines?: [number, number];
  range?: string;
  paths?: string[];
  repo?: string;
  tail?: number;
}

export interface PointerBlock {
  type: PointerType;
  title?: string;
  pointer: PointerSpec;
}

export type Resolved =
  | { ok: true; title: string; text: string; firstLine: number; truncated: boolean }
  | { ok: false; error: string };

const load: BlockDef<PointerBlock>["load"] = (block, ctx) => {
  const pointer = resolvePointer(block.pointer, ctx);
  return { data: { pointer }, error: pointer.ok ? undefined : pointer.error };
};

export const diff: BlockDef<PointerBlock> = {
  fields: { range: text, paths: words, repo: text, title: text },
  build: ({ fields, text, at }) => ({
    title: text("title"),
    pointer: { kind: "diff", range: text("range"), paths: fields.paths === undefined ? undefined : toStringList(fields.paths, "paths", at, true), repo: text("repo") },
  }),
  load,
};

export const file: BlockDef<PointerBlock> = {
  fields: { path: requiredText, lines: text, title: text },
  build: ({ fields, text, at }) => ({
    title: text("title"),
    pointer: { kind: "file", path: text("path"), lines: fields.lines === undefined ? undefined : parseRange(String(fields.lines), at) },
  }),
  load,
};

export const log: BlockDef<PointerBlock> = {
  fields: { path: requiredText, tail: text, title: text },
  build({ fields, text, at }) {
    const tail = fields.tail === undefined ? DEFAULT_TAIL : Number(fields.tail);
    if (!Number.isInteger(tail) || tail < 1) at("`tail` must be a positive whole number");
    return { title: text("title"), pointer: { kind: "log", path: text("path"), tail } };
  },
  load,
};

const DEFAULT_TAIL = 40;

/** An `approve` block's pointer, written as one field: `file: path:10-40`, `diff: <range>`, or `log: path`. */
export function approvePointer(kind: PointerType, value: string, repo: string | undefined, at: At): PointerSpec | undefined {
  if (kind === "diff") return { kind, range: value, repo };
  if (kind === "log") return { kind, path: value, tail: DEFAULT_TAIL };
  const m = /^(.*?):(\d+(?:-\d+)?)$/.exec(value);
  if (!m) return { kind, path: value };
  const lines = parseRange(m[2], at);
  return lines ? { kind, path: m[1], lines } : undefined;
}

const MAX_LINES = { file: 400, log: 400, diff: 2000 };

/** Reads what a pointer names. Paths and repos resolve against the board file's directory. */
export function resolvePointer(p: PointerSpec, ctx: LoadContext): Resolved {
  try {
    if (p.kind === "diff") return recentDiff(p, ctx);
    const path = resolve(ctx.baseDir, p.path!);
    if (!existsSync(path)) return { ok: false, error: `no such file: ${path}` };
    if (!statSync(path).isFile()) return { ok: false, error: `not a file: ${path}` };
    const all = readFileSync(path, "utf8").replace(/\n$/, "").split("\n");
    if (p.kind === "log") {
      const lines = all.slice(-p.tail!);
      return { ok: true, title: `${p.path} (last ${lines.length} lines)`, text: lines.join("\n"), firstLine: all.length - lines.length + 1, truncated: false };
    }
    const [from, to] = p.lines ?? [1, all.length];
    if (from > all.length) return { ok: false, error: `${p.path} has ${all.length} lines, range starts at ${from}` };
    const end = Math.min(to, all.length, from + MAX_LINES.file - 1);
    return {
      ok: true,
      title: p.lines ? `${p.path}:${from}-${end}` : p.path!,
      text: all.slice(from - 1, end).join("\n"),
      firstLine: from,
      truncated: end < Math.min(to, all.length),
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * A diff costs a `git` process, the one read too slow to repeat for every block on every poll. The server asks for
 * results up to `maxAgeMs` old. The CLI passes 0, so `board ask` and `board wait` always read.
 */
const recent = new Map<string, { at: number; result: Resolved }>();
const KEEP_MS = 60_000;

function recentDiff(p: PointerSpec, ctx: LoadContext): Resolved {
  const repo = resolve(ctx.baseDir, p.repo ?? ".");
  if (ctx.maxAgeMs <= 0) return resolveDiff(p, repo);
  const key = JSON.stringify([repo, p.range, p.paths]);
  const now = Date.now();
  const hit = recent.get(key);
  if (hit && now - hit.at < ctx.maxAgeMs) return hit.result;
  for (const [k, v] of recent) if (now - v.at > KEEP_MS) recent.delete(k);
  const result = resolveDiff(p, repo);
  recent.set(key, { at: now, result });
  return result;
}

function resolveDiff(p: PointerSpec, repo: string): Resolved {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
  const args = ["diff", "--no-color", "--no-ext-diff"];
  if (p.range) args.push(p.range);
  args.push("--", ...(p.paths ?? []));
  const noRepo = (): Resolved | undefined => {
    try {
      git("rev-parse", "--show-toplevel");
    } catch {
      return { ok: false, error: `not a git repository: ${repo} (set repo: on the block)` };
    }
  };
  let out: string;
  try {
    out = git(...args);
    // Outside a repository, git compares exactly two paths as plain files, and succeeds when they are the same.
    if (out === "" && !p.range && p.paths?.length === 2) {
      const missing = noRepo();
      if (missing) return missing;
    }
  } catch (e) {
    // Only a failed diff pays for the second process that tells a missing repository from a bad range.
    const missing = noRepo();
    if (missing) return missing;
    const stderr = (e as { stderr?: string }).stderr?.trim().split("\n")[0];
    return { ok: false, error: `git diff ${p.range ?? ""} failed: ${stderr ?? (e as Error).message}` };
  }
  const lines = out.replace(/\n$/, "").split("\n");
  const title = `diff ${p.range ?? "(working tree)"}${p.paths?.length ? " -- " + p.paths.join(" ") : ""}`;
  return {
    ok: true,
    title,
    text: lines.slice(0, MAX_LINES.diff).join("\n"),
    firstLine: 1,
    truncated: lines.length > MAX_LINES.diff,
  };
}
