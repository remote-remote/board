import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseBoard, type Issue, type ParsedBoard } from "./blocks.ts";
import { resolvePointer } from "./pointers.ts";

/** Parses a board and checks that every pointer resolves. These issues go to the agent, never the user. */
export function checkBoard(src: string, file: string): ParsedBoard {
  const board = parseBoard(src);
  const baseDir = dirname(resolve(file));
  for (const seg of board.segments) {
    if (seg.kind !== "block" || !("pointer" in seg.block)) continue;
    const r = resolvePointer(seg.block.pointer, baseDir);
    if (!r.ok) board.issues.push({ line: seg.block.line, block: seg.block.id, message: r.error });
  }
  board.issues.sort((a, b) => a.line - b.line);
  return board;
}

export function checkFile(file: string): ParsedBoard {
  return checkBoard(readFileSync(file, "utf8"), file);
}

export function formatIssues(file: string, issues: Issue[]): string {
  return issues.map((i) => `${file}:${i.line}: ${i.block ? `[${i.block}] ` : ""}${i.message}`).join("\n");
}
