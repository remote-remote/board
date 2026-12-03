import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { isAnswerType, parseBoard, type Block, type Issue } from "./blocks.ts";
import { readHtml, resolvePointer, type Resolved } from "./pointers.ts";
import { renderProse } from "./prose.ts";
import { readTimeline, type TimelineResult } from "./timeline.ts";
import {
  listBoards,
  pidAlive,
  queueKey,
  readAcks,
  readAnswers,
  readEnded,
  readQueue,
  type Answer,
  type BoardEntry,
  type Queued,
} from "./store.ts";

export type BlockState = "open" | "queued" | "sent" | "applied" | "changed";

export type ViewSegment =
  | { kind: "prose"; html: string }
  | {
      kind: "block";
      block: Block;
      pointer?: Resolved;
      /** A timeline block's items, read from its directory on every build, which keeps the page live. */
      timeline?: TimelineResult;
      /** Why an html block's `path=` file cannot be shown: it is missing or empty, or it loads from the network. */
      error?: string;
      state?: BlockState;
      queued?: Queued;
      /** The latest sent answer, kept when the block changed since so the page can show it. */
      answer?: Answer & { acked: boolean };
    };

export interface ViewBoard {
  id: string;
  file: string;
  title: string;
  registeredAt: string;
  missing: boolean;
  issues: Issue[];
  segments: ViewSegment[];
  counts: Record<BlockState, number>;
}

export interface ViewSession {
  session: string;
  cwd: string;
  label: string;
  ended: boolean;
  boards: ViewBoard[];
}

export interface View {
  sessions: ViewSession[];
  queued: number;
}

/** Hash of the block as the user sees it. For approve it includes the content the pointer shows. */
function viewHash(block: Block, pointer?: Resolved): string {
  if (block.type !== "approve" || !pointer?.ok) return block.hash;
  return createHash("sha256").update(block.hash + pointer.text).digest("hex").slice(0, 12);
}

export function buildBoard(entry: BoardEntry, queue: Record<string, Queued>, answers: Answer[], acks: Set<string>): ViewBoard {
  const counts: Record<BlockState, number> = { open: 0, queued: 0, sent: 0, applied: 0, changed: 0 };
  const base = { id: entry.id, file: entry.file, registeredAt: entry.registeredAt, counts };
  if (!existsSync(entry.file)) {
    return { ...base, title: basename(entry.file), missing: true, issues: [], segments: [] };
  }
  const parsed = parseBoard(readFileSync(entry.file, "utf8"));
  const latest = new Map<string, Answer>();
  for (const a of answers) if (a.board === entry.id) latest.set(a.block, a);

  const segments: ViewSegment[] = parsed.segments.map((seg) => {
    if (seg.kind === "prose") return { kind: "prose", html: renderProse(seg.text) };
    const block = seg.block;
    const pointer = "pointer" in block ? resolvePointer(block.pointer, dirname(entry.file)) : undefined;
    if (block.type === "timeline") return { kind: "block", block, timeline: readTimeline(block.path, dirname(entry.file)) };
    if (block.type === "html" && block.path !== undefined) {
      const r = readHtml(block.path, dirname(entry.file));
      if (!r.ok) return { kind: "block", block, error: r.error };
      // The hash keys the page's frame, so an edited file gets a new frame. No answer block reads it.
      block.html = r.html;
      block.hash = createHash("sha256").update(block.hash + r.html).digest("hex").slice(0, 12);
      return { kind: "block", block };
    }
    if (!isAnswerType(block.type) || !block.id) return { kind: "block", block, pointer };

    const hash = viewHash(block, pointer);
    block.hash = hash;
    const queued = queue[queueKey(entry.id, block.id)];
    const a = latest.get(block.id);
    const answer = a ? { ...a, acked: acks.has(a.id) } : undefined;
    const state: BlockState = queued ? "queued" : !answer ? "open" : answer.hash !== hash ? "changed" : answer.acked ? "applied" : "sent";
    counts[state]++;
    return { kind: "block", block, pointer, state, queued, answer };
  });

  return { ...base, title: parsed.title ?? basename(entry.file), missing: false, issues: parsed.issues, segments };
}

export function buildView(): View {
  const queue = readQueue();
  const acks = readAcks();
  const ended = readEnded();
  const bySession = Map.groupBy(listBoards(), (b) => b.session);
  const sessions: ViewSession[] = [];
  for (const [session, entries] of bySession) {
    const answers = readAnswers(session);
    const boards = entries
      .map((e) => buildBoard(e, queue, answers, acks))
      .sort((a, b) => a.registeredAt.localeCompare(b.registeredAt));
    const last = entries.at(-1)!;
    sessions.push({
      session,
      cwd: last.cwd,
      label: basename(last.cwd),
      ended: ended.has(session) || (last.pid !== undefined && !pidAlive(last.pid)),
      boards,
    });
  }
  const open = (s: ViewSession) => s.boards.reduce((n, b) => n + b.counts.open + b.counts.changed + b.counts.queued, 0);
  const first = (s: ViewSession) => s.boards[0]?.registeredAt ?? "";
  sessions.sort(
    (a, b) =>
      Number(a.ended) - Number(b.ended) ||
      Number(open(b) > 0) - Number(open(a) > 0) ||
      first(a).localeCompare(first(b)),
  );
  return { sessions, queued: Object.keys(queue).length };
}
