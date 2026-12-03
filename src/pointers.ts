import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { networkLoad, type PointerSpec } from "./blocks.ts";

export type Resolved =
  | { ok: true; title: string; text: string; firstLine: number; truncated: boolean }
  | { ok: false; error: string };

const MAX_LINES = { file: 400, log: 400, diff: 2000 };

/** Reads what a pointer names. Paths and repos resolve against the board file's directory. */
export function resolvePointer(p: PointerSpec, baseDir: string): Resolved {
  try {
    if (p.kind === "diff") return resolveDiff(p, baseDir);
    const path = resolve(baseDir, p.path!);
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

/** Reads an `html` block's `path=` file and refuses markup that loads from the network. The page and `board ask` both read it, so it is never cached, and an edit after `ask` shows the same message on the page. */
export function readHtml(path: string, baseDir: string): { ok: true; html: string } | { ok: false; error: string } {
  const full = resolve(baseDir, path);
  try {
    if (!existsSync(full)) return { ok: false, error: `no such file: ${full}` };
    if (!statSync(full).isFile()) return { ok: false, error: `not a file: ${full}` };
    const html = readFileSync(full, "utf8").trim();
    if (!html) return { ok: false, error: `${path} is empty; write the mockup's markup in it` };
    const load = networkLoad(html);
    return load ? { ok: false, error: `${path} ${load}` } : { ok: true, html };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

function resolveDiff(p: PointerSpec, baseDir: string): Resolved {
  const repo = resolve(baseDir, p.repo ?? ".");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
  try {
    git("rev-parse", "--show-toplevel");
  } catch {
    return { ok: false, error: `not a git repository: ${repo} (set repo: on the block)` };
  }
  const args = ["diff", "--no-color", "--no-ext-diff"];
  if (p.range) args.push(p.range);
  args.push("--", ...(p.paths ?? []));
  let out: string;
  try {
    out = git(...args);
  } catch (e) {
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
