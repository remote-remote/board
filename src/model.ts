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
      /** A timeline block's items, or a cards block's active and review items, read from the directory on every build, which keeps the page live. */
      timeline?: TimelineResult;
      /** Why an html block's `path=` file cannot be shown: it is missing or empty, or it loads from the network. */
      error?: string;
      state?: BlockState;
      queued?: Queued;
      /** The latest sent answer, kept when the block changed since so the page can show it. */
      answer?: Answer & { acked: boolean };
    };

export interface ViewMessage {
  id: string;
  text: string;
  sentAt: string;
  acked: boolean;
  /** From the board's `reply to=<id>` block. */
  replies: string[];
}

export interface ViewBoard {
  id: string;
  file: string;
  title: string;
  headline?: string;
  registeredAt: string;
  missing: boolean;
  issues: Issue[];
  segments: ViewSegment[];
  counts: Record<BlockState, number>;
  /** Messages the user sent from this tab to its current session, oldest first. */
  messages: ViewMessage[];
}

/** One board file. Tabs keep the order their files were first posted. */
export interface ViewTab extends ViewBoard {
  name: string;
  session: string;
  cwd: string;
  /** The page hides an ended session's tab: whatever is left on it, nobody will act on. */
  ended: boolean;
  /** Blocks waiting on the user: open or changed since answered. */
  open: number;
}

export interface View {
  tabs: ViewTab[];
  /** Answers queued on live tabs: what Send would send. */
  queued: number;
}

/** Hash of the block as the user sees it. For approve it includes the content the pointer shows. */
function viewHash(block: Block, pointer?: Resolved): string {
  if (block.type !== "approve" || !pointer?.ok) return block.hash;
  return createHash("sha256").update(block.hash + pointer.text).digest("hex").slice(0, 12);
}

export function buildBoard(entry: BoardEntry, queue: Record<string, Queued>, answers: Answer[], acks: Set<string>): ViewBoard {
  const counts: Record<BlockState, number> = { open: 0, queued: 0, sent: 0, applied: 0, changed: 0 };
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

  const segments: ViewSegment[] = parsed.segments.map((seg) => {
    if (seg.kind === "prose") return { kind: "prose", html: renderProse(seg.text) };
    const block = seg.block;
    const pointer = "pointer" in block ? resolvePointer(block.pointer, dirname(entry.file)) : undefined;
    if (block.type === "timeline") return { kind: "block", block, timeline: readTimeline(block.path, dirname(entry.file)) };
    if (block.type === "cards") return { kind: "block", block, timeline: openItems(readTimeline(block.path, dirname(entry.file))) };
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

  return { ...base, title: parsed.title ?? basename(entry.file), headline: parsed.headline, missing: false, issues: parsed.issues, segments, messages: sent.map(message(replies)) };
}

export function buildView(): View {
  const queue = readQueue();
  const acks = readAcks();
  const ended = readEnded();
  const answers = new Map<string, Answer[]>();
  const tabs = listBoards().map((e): ViewTab => {
    if (!answers.has(e.session)) answers.set(e.session, readAnswers(e.session));
    const bd = buildBoard(e, queue, answers.get(e.session)!, acks);
    return {
      ...bd,
      name: e.tab ?? bd.title,
      session: e.session,
      cwd: e.cwd,
      ended: ended.has(e.session) || (e.pid !== undefined && !pidAlive(e.pid)),
      open: bd.counts.open + bd.counts.changed,
    };
  });
  const live = new Set(tabs.filter((t) => !t.ended).map((t) => t.id));
  return { tabs, queued: Object.values(queue).filter((q) => live.has(q.board)).length };
}

/** The shown tab, from another file, that already has this name. A file is one tab, so `board ask` refuses the name. */
export function tabTaken(name: string, id: string): ViewTab | undefined {
  return buildView().tabs.find((t) => t.id !== id && !t.ended && t.name === name);
}

function openItems(t: TimelineResult): TimelineResult {
  return t.ok ? { ok: true, items: t.items.filter((it) => it.state === "review" || it.state === "active") } : t;
}
