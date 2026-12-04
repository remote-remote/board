import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { formatAnswers } from "../src/cli/answer-lines.ts";
import { readAnswers, registerBoard, sendMessage, sendQueued, setQueued, type AnswerValue, type BoardEntry } from "../src/store.ts";
import { buildView } from "../src/view.ts";

const fence = "```";
let dir: string;
let file: string;
let entry: BoardEntry;

const BOARD = [
  `${fence}decision id=d`,
  "question: Which?",
  "options:",
  "  - a: Option A | recommended",
  "  - b: Option B",
  fence,
  `${fence}checklist id=c`,
  "question: Which ones?",
  "items:",
  "  - x: First",
  "  - y: Second",
  fence,
  `${fence}question id=q`,
  "question: Why?",
  fence,
  `${fence}approve id=ap`,
  "question: Ship?",
  "file: note.txt",
  fence,
  "",
].join("\n");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "board-lines-"));
  process.env.BOARD_HOME = join(dir, "state");
  file = join(dir, "board.md");
  writeFileSync(join(dir, "note.txt"), "one\n");
  writeFileSync(file, BOARD);
  entry = registerBoard(file, "s1", dir);
});

/** Queues and sends one answer per block, as the page would, and returns the lines `board wait` prints for them. */
function answer(values: Record<string, { value: AnswerValue; note?: string }>): string[] {
  const types = new Map<string, string>();
  for (const seg of buildView().tabs[0].segments) {
    if (seg.kind !== "block" || !seg.block.id || !(seg.block.id in values)) continue;
    types.set(`${entry.id}/${seg.block.id}`, seg.block.type);
    setQueued({ board: entry.id, block: seg.block.id, ...values[seg.block.id], hash: seg.block.hash, queuedAt: "" });
  }
  sendQueued([entry], types);
  return formatAnswers(readAnswers("s1"));
}

const ids = () => readAnswers("s1").map((a) => a.id);

describe("the lines that hand answers to a session", () => {
  it("prints one line per answer with its id, file, block, type, and value, then the ack command", () => {
    const lines = answer({ d: { value: "a" }, c: { value: ["x", "y"] }, q: { value: "Because." }, ap: { value: "change", note: "rename it" } });
    const [d, c, q, ap] = ids();
    expect(lines).toEqual([
      `${d} board.md#d decision: a (Option A)`,
      `${c} board.md#c checklist: [x (First), y (Second)]`,
      `${q} board.md#q question: Because.`,
      `${ap} board.md#ap approve: change (note: rename it)`,
      `Apply them, then: board ack ${d} ${c} ${q} ${ap}`,
    ]);
  });

  it("prints a skip as (no answer), and an empty checklist as []", () => {
    const lines = answer({ d: { value: "", note: "later" }, c: { value: [] } });
    const [d, c] = ids();
    expect(lines.slice(0, 2)).toEqual([`${d} board.md#d decision: (no answer) (note: later)`, `${c} board.md#c checklist: []`]);
  });

  it("prints a message with no block", () => {
    const m = sendMessage(entry, "Add a rollback step");
    expect(formatAnswers(readAnswers("s1"))).toEqual([`${m.id} board.md message: Add a rollback step`, `Apply them, then: board ack ${m.id}`]);
  });

  it("marks an answer whose block changed, whose shown content changed, or whose block is gone", () => {
    answer({ d: { value: "a" }, q: { value: "x" }, ap: { value: "yes" } });
    writeFileSync(join(dir, "note.txt"), "two\n");
    writeFileSync(file, BOARD.replace("question: Which?", "question: Which one?").replace(`${fence}question id=q\nquestion: Why?\n${fence}\n`, ""));
    const [d, q, ap] = ids();
    expect(formatAnswers(readAnswers("s1")).slice(0, 3)).toEqual([
      `${d} board.md#d decision: a (Option A) [block changed after this answer]`,
      `${q} board.md#q question: x [block no longer on the board]`,
      `${ap} board.md#ap approve: yes [block changed after this answer]`,
    ]);
  });
});
