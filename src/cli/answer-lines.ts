import { basename } from "node:path";
import type { ViewBoard } from "../protocol.ts";
import { listBoards, readAcks, readQueue, type Answer } from "../store.ts";
import { buildBoard } from "../view.ts";

/**
 * The lines that hand answers to a session. `board wait` prints them and the Stop hook gives them as its reason, and
 * agents read them as `skills/board/SKILL.md` describes, so the format is a contract:
 *
 *   <answer-id> <file>#<block-id> <type>: <value>[ (note: <note>)][ [block changed after this answer]]
 *   <answer-id> <file> message: <text>
 *   Apply them, then: board ack <answer-id>...
 *
 * A value is an option key with its label, `[key (Label), ...]` for a checklist, free text, or `(no answer)` for a skip.
 */
export function formatAnswers(answers: Answer[]): string[] {
  const out: string[] = [];
  const queue = readQueue();
  const entries = new Map(listBoards().map((b) => [b.id, b]));
  const acks = readAcks();
  const built = new Map<string, ViewBoard | undefined>();
  const boardOf = (id: string) => {
    if (!built.has(id)) {
      const entry = entries.get(id);
      built.set(id, entry && buildBoard(entry, queue, [], acks));
    }
    return built.get(id);
  };
  for (const a of answers) {
    if (a.type === "message") {
      out.push(`${a.id} ${basename(a.file)} message: ${a.value}`);
      continue;
    }
    const board = boardOf(a.board);
    let stale = "";
    let label = (k: string) => k;
    if (board) {
      const seg = board.segments.find((s) => s.kind === "block" && s.block.id === a.block);
      if (!seg || seg.kind !== "block") stale = " [block no longer on the board]";
      else {
        if (seg.block.hash !== a.hash) stale = " [block changed after this answer]";
        const b = seg.block;
        const opts = b.type === "decision" ? b.options : b.type === "checklist" ? b.items : [];
        label = (k) => {
          const o = opts.find((x) => x.key === k);
          return o ? `${k} (${o.label})` : k;
        };
      }
    }
    const value = Array.isArray(a.value) ? `[${a.value.map(label).join(", ")}]` : a.value === "" ? "(no answer)" : label(a.value);
    out.push(`${a.id} ${basename(a.file)}#${a.block} ${a.type}: ${value}${a.note ? ` (note: ${a.note})` : ""}${stale}`);
  }
  out.push(`Apply them, then: board ack ${answers.map((a) => a.id).join(" ")}`);
  return out;
}
