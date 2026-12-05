import { existsSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { defOf, type LoadContext } from "./blocks/index.ts";
import { parseBoard, withSeen } from "./format/parse.ts";
import { renderProse } from "./format/prose.ts";
import type { BlockState, View, ViewBoard, ViewMessage, ViewSegment, ViewTab } from "./protocol.ts";
import { tabEnded } from "./sessions.ts";
import { listBoards, queueKey, readAcks, readAnswers, readEnded, readQueue, readTurn, type Answer, type BoardEntry, type Queued } from "./store.ts";

export interface ViewOptions {
  /** Leave out the content of ended tabs, which the page never shows. The server does, and the CLI's `status` does not. */
  skipEnded?: boolean;
  /** See `LoadContext.maxAgeMs`. The server sets it, and the CLI always reads. */
  maxAgeMs?: number;
}

const noCounts = (): Record<BlockState, number> => ({ open: 0, queued: 0, sent: 0, applied: 0, changed: 0 });

/** Builds one board's part of the view: each block with what it reads from disk, and each answer block's state. */
export function buildBoard(entry: BoardEntry, queue: Record<string, Queued>, answers: Answer[], acks: Set<string>, maxAgeMs = 0): ViewBoard {
  const counts = noCounts();
  const sent = answers.filter((a) => a.board === entry.id && a.type === "message");
  const message = (replies: Map<string, string[]>) => (a: Answer): ViewMessage => ({
    id: a.id,
    text: String(a.value),
    sentAt: a.sentAt,
    acked: acks.has(a.id),
    replies: replies.get(a.id) ?? [],
  });
  const base = { id: entry.id, file: entry.file, registeredAt: entry.registeredAt, counts };
  if (!existsSync(entry.file)) {
    return { ...base, title: basename(entry.file), missing: true, issues: [], segments: [], messages: sent.map(message(new Map())) };
  }
  const parsed = parseBoard(readFileSync(entry.file, "utf8"));
  const replies = new Map<string, string[]>();
  for (const seg of parsed.segments) if (seg.kind === "block" && seg.block.type === "reply") replies.set(seg.block.to, seg.block.replies);
  const latest = new Map<string, Answer>();
  for (const a of answers) if (a.board === entry.id && a.type !== "message") latest.set(a.block, a);
  const ctx: LoadContext = { baseDir: dirname(entry.file), maxAgeMs };

  const segments: ViewSegment[] = parsed.segments.map((seg) => {
    if (seg.kind === "prose") return { kind: "prose", html: renderProse(seg.text) };
    const block = seg.block;
    const def = defOf(block.type);
    const loaded = def.load?.(block, ctx) ?? {};
    Object.assign(block, loaded.fill);
    if (loaded.seen !== undefined) block.hash = withSeen(block.hash, loaded.seen);
    if (!def.answer || !block.id) return { kind: "block", block, ...loaded.data };

    const queued = queue[queueKey(entry.id, block.id)];
    const a = latest.get(block.id);
    const answer = a ? { ...a, acked: acks.has(a.id) } : undefined;
    const state: BlockState = queued ? "queued" : !answer ? "open" : answer.hash !== block.hash ? "changed" : answer.acked ? "applied" : "sent";
    counts[state]++;
    return { kind: "block", block, ...loaded.data, state, queued, answer };
  });

  return { ...base, title: parsed.title ?? basename(entry.file), headline: parsed.headline, missing: false, issues: parsed.issues, segments, messages: sent.map(message(replies)) };
}

/** A tab's name: the one `board ask --tab` gave, else the board's title, else its file name. */
function tabName(entry: BoardEntry): string {
  if (entry.tab) return entry.tab;
  const title = existsSync(entry.file) ? parseBoard(readFileSync(entry.file, "utf8")).title : undefined;
  return title ?? basename(entry.file);
}

export function buildView({ skipEnded = false, maxAgeMs = 0 }: ViewOptions = {}): View {
  const queue = readQueue();
  const acks = readAcks();
  const ended = readEnded();
  const answers = new Map<string, Answer[]>();
  const tabs = listBoards().map((e): ViewTab => {
    const tab = { session: e.session, cwd: e.cwd, ended: tabEnded(e, ended) };
    if (tab.ended && skipEnded) {
      const title = e.tab ?? basename(e.file);
      return { id: e.id, file: e.file, registeredAt: e.registeredAt, title, missing: false, issues: [], segments: [], counts: noCounts(), messages: [], name: title, ...tab, open: 0 };
    }
    if (!answers.has(e.session)) answers.set(e.session, readAnswers(e.session));
    const bd = buildBoard(e, queue, answers.get(e.session)!, acks, maxAgeMs);
    return { ...bd, name: e.tab ?? bd.title, ...tab, open: bd.counts.open + bd.counts.changed, ...(tab.ended ? {} : { turn: readTurn(e.session) }) };
  });
  const live = new Set(tabs.filter((t) => !t.ended).map((t) => t.id));
  return { tabs, queued: Object.values(queue).filter((q) => live.has(q.board)).length };
}

/** The shown tab, from another file, that already has this name. A file is one tab, so `board ask` refuses the name. */
export function tabTaken(name: string, id: string): BoardEntry | undefined {
  const ended = readEnded();
  return listBoards().find((e) => e.id !== id && !tabEnded(e, ended) && tabName(e) === name);
}
