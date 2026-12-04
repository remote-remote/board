import { isAnswerType } from "../blocks/index.ts";
import { FRONTMATTER, parseBoard, scanBoard } from "./parse.ts";
import { ATTR, type RawBlock } from "./scan.ts";

/**
 * Edits to a board file that leave every other byte as it was. Lines keep their own terminators, so a file with CRLF
 * or mixed endings round-trips. Line numbers match `scanBoard`, which splits the same way.
 */
const splitLines = (src: string) => src.split(/(?<=\n)/);
const isBlank = (line: string | undefined) => line !== undefined && line.trim() === "";

function findBlock(src: string, id: string): RawBlock {
  const found = scanBoard(src).flatMap((s) => (s.kind === "block" && s.raw.attrs.id === id ? [s.raw] : []));
  if (!found.length) throw new Error(`no block \`${id}\` in the file`);
  if (found.length > 1) throw new Error(`block id \`${id}\` is used more than once; fix the file first`);
  if (!found[0].closed) throw new Error(`block \`${id}\` is never closed; fix the file first`);
  return found[0];
}

/** Writes `outcome: <text>` into an answer block's body, replacing any outcome it has. Outcome stays out of the hash, so this reopens nothing. */
export function setOutcome(src: string, id: string, outcome: string): string {
  const text = outcome.trim();
  if (!text) throw new Error(`outcome for \`${id}\` is empty`);
  if (/[\r\n]/.test(text)) throw new Error(`outcome for \`${id}\` must be one line`);
  const raw = findBlock(src, id);
  if (!isAnswerType(raw.type)) throw new Error(`block \`${id}\` is a \`${raw.type}\`, which takes no answer`);

  const lines = splitLines(src);
  const open = raw.line - 1;
  const close = raw.end - 1;
  const ending = (l: string) => /\r?\n$/.exec(l)?.[0] ?? "";

  if ("outcome" in raw.attrs) lines[open] = dropAttr(lines[open], "outcome");
  const existing = lines.findIndex((l, i) => i > open && i < close && /^outcome:(\s|$)/.test(l));
  if (existing >= 0) lines[existing] = `outcome: ${text}${ending(lines[existing])}`;
  else lines.splice(close, 0, `outcome: ${text}${ending(lines[close - 1])}`);
  const out = lines.join("");

  const before = issuesFor(src, id);
  const parsed = parseBoard(out);
  const block = parsed.segments.find((s) => s.kind === "block" && s.block.id === id);
  if (parsed.issues.filter((i) => i.block === id).length > before || block?.kind !== "block" || block.block.outcome !== text) {
    throw new Error(`outcome for \`${id}\` would not parse back as written; edit the file by hand`);
  }
  return out;
}

/** Sets the frontmatter's `headline:`, adding the frontmatter when the file has none. Blocks never read it, so this reopens nothing. */
export function setHeadline(src: string, headline: string): string {
  const text = headline.trim();
  if (!text) throw new Error("the headline is empty");
  if (/[\r\n]/.test(text)) throw new Error("the headline must be one line");
  const eol = /\r?\n/.exec(src)?.[0] ?? "\n";
  const m = src.startsWith("---") ? FRONTMATTER.exec(src) : null;
  let out: string;
  if (!m || m.index !== 0) out = `---${eol}headline: ${text}${eol}---${eol}${src}`;
  else {
    const lines = splitLines(m[0]);
    const at = lines.findIndex((l, i) => i > 0 && /^headline:(\s|$)/.test(l));
    const line = `headline: ${text}${eol}`;
    if (at >= 0) lines[at] = line;
    else lines.splice(lines.length - 1, 0, line);
    out = lines.join("") + src.slice(m[0].length);
  }
  if (parseBoard(out).headline !== text) throw new Error("the headline would not parse back as written; edit the file by hand");
  return out;
}

/** Deletes each block, fences included. Where that would leave two blank lines in a row, one goes with it. */
export function removeBlocks(src: string, ids: string[]): string {
  const raws = [...new Set(ids)].map((id) => findBlock(src, id)).sort((a, b) => b.line - a.line);
  const lines = splitLines(src);
  for (const raw of raws) {
    let from = raw.line - 1;
    let to = raw.end; // exclusive
    const blankBefore = from === 0 || isBlank(lines[from - 1]);
    if (blankBefore && isBlank(lines[to])) to++;
    else if (blankBefore && to >= lines.length && from > 0) from--;
    lines.splice(from, to - from);
  }
  return lines.join("");
}

function issuesFor(src: string, id: string): number {
  return parseBoard(src).issues.filter((i) => i.block === id).length;
}

/** Removes one `key=value` attribute from a fence line, matching attributes the way `parseAttrs` does. */
function dropAttr(fenceLine: string, key: string): string {
  for (const m of fenceLine.matchAll(ATTR)) {
    if (m[1] !== key) continue;
    let start = m.index;
    while (start > 0 && (fenceLine[start - 1] === " " || fenceLine[start - 1] === "\t")) start--;
    return fenceLine.slice(0, start) + fenceLine.slice(m.index + m[0].length);
  }
  return fenceLine;
}
