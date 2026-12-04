import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { defOf } from "../blocks/index.ts";
import type { Issue } from "./fields.ts";
import { parseBoard, type ParsedBoard } from "./parse.ts";
import { proseIssues } from "./prose.ts";

/**
 * Parses a board and adds what only `board ask` checks: prose holds no raw HTML or unsafe link URL, every block can
 * read what it names (its definition's `load`), and each block passes its own `check`. These issues go to the agent,
 * never the user.
 */
export async function checkBoard(src: string, file: string): Promise<ParsedBoard> {
  const board = parseBoard(src);
  const ctx = { baseDir: dirname(resolve(file)), maxAgeMs: 0 };
  for (const seg of board.segments) {
    if (seg.kind === "prose") {
      board.issues.push(...proseIssues(seg.text, seg.line));
      continue;
    }
    const def = defOf(seg.block.type);
    const error = def.load?.(seg.block, ctx).error;
    if (error !== undefined) board.issues.push({ line: seg.block.line, block: seg.block.id, message: error });
    if (def.check) board.issues.push(...(await def.check(seg.block)));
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
