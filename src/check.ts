import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { networkLoad, parseBoard, type Issue, type ParsedBoard } from "./blocks.ts";
import { mermaidError } from "./mermaid.ts";
import { readHtml, resolvePointer } from "./pointers.ts";
import { proseIssues } from "./prose.ts";
import { readTimeline } from "./timeline.ts";

/** Parses a board and checks that prose holds no raw HTML or unsafe link URL, every pointer, timeline, and mockup file resolves, and every diagram parses. These issues go to the agent, never the user. */
export async function checkBoard(src: string, file: string): Promise<ParsedBoard> {
  const board = parseBoard(src);
  const baseDir = dirname(resolve(file));
  for (const seg of board.segments) {
    if (seg.kind === "prose") {
      board.issues.push(...proseIssues(seg.text, seg.line));
      continue;
    }
    if (seg.block.type === "mermaid") {
      const err = await mermaidError(seg.block.source, seg.block.sourceLine);
      if (err) board.issues.push({ line: err.line, block: seg.block.id, message: `Mermaid: ${err.message}` });
      continue;
    }
    if (seg.block.type === "html") {
      if (seg.block.path === undefined) continue;
      const r = readHtml(seg.block.path, baseDir);
      const load = r.ok ? networkLoad(r.html) : undefined;
      const message = r.ok ? load && `${seg.block.path} ${load}` : r.error;
      if (message) board.issues.push({ line: seg.block.line, block: seg.block.id, message });
      continue;
    }
    const r = seg.block.type === "timeline" ? readTimeline(seg.block.path, baseDir) : "pointer" in seg.block ? resolvePointer(seg.block.pointer, baseDir) : undefined;
    if (!r) continue;
    if (!r.ok) board.issues.push({ line: seg.block.line, block: seg.block.id, message: r.error });
  }
  board.issues.sort((a, b) => a.line - b.line);
  return board;
}

export function checkFile(file: string): Promise<ParsedBoard> {
  return checkBoard(readFileSync(file, "utf8"), file);
}

export function formatIssues(file: string, issues: Issue[]): string {
  return issues.map((i) => `${file}:${i.line}: ${i.block ? `[${i.block}] ` : ""}${i.message}`).join("\n");
}
