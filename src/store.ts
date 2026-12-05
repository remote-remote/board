import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * State layout, all under home():
 *   boards.json             registry, written by `board ask` and by dismiss
 *   queue.json              picked but unsent answers, written by the server, or by `board dismiss` when no server runs
 *   answers/<session>.jsonl sent answers, appended only by the server
 *   cursors/<session>       how many answers `board wait` or the Stop hook has delivered
 *   waits/<session>         the pid of the session's running `board wait`, written and removed by that wait
 *   turns/<session>         `Turn`: whether the session is mid-turn or waiting on the user, written by the plugin's hooks
 *                           and by `board wait`, all in that session's process tree and only for a session with a board
 *   acks.jsonl, ended.jsonl append-only, written by the CLI
 * Each file has one writer at a time, so no locking is needed.
 */
export function home(): string {
  return process.env.BOARD_HOME ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "board");
}

export function port(): number {
  return Number(process.env.BOARD_PORT ?? 4477);
}

export interface BoardEntry {
  id: string;
  session: string;
  file: string;
  cwd: string;
  pid?: number;
  /** The tab's name from `board ask --tab`. Without it, the tab takes the board's title. */
  tab?: string;
  registeredAt: string;
}

export interface Queued {
  board: string;
  block: string;
  value: AnswerValue;
  note?: string;
  hash: string;
  queuedAt: string;
}

export type AnswerValue = string | string[];

export interface Answer {
  id: string;
  session: string;
  board: string;
  file: string;
  block: string;
  type: string;
  value: AnswerValue;
  note?: string;
  /** The block's hash as the user saw it when answering. */
  hash: string;
  sentAt: string;
}

const p = (...parts: string[]) => join(home(), ...parts);

function ensure(dir: string) {
  mkdirSync(dir, { recursive: true });
}

function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function writeJson(file: string, value: unknown) {
  ensure(join(file, ".."));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function appendJsonl(file: string, rows: unknown[]) {
  if (!rows.length) return;
  ensure(join(file, ".."));
  appendFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
}

export function boardId(file: string): string {
  return createHash("sha256").update(resolve(file)).digest("hex").slice(0, 10);
}

export function listBoards(): BoardEntry[] {
  return readJson<BoardEntry[]>(p("boards.json"), []);
}

/** Re-posting a file replaces its entry in place, so its tab keeps its position, and its name unless a new one is given. */
export function registerBoard(file: string, session: string, cwd: string, pid?: number, tab?: string): BoardEntry {
  const abs = resolve(file);
  const id = boardId(abs);
  const boards = listBoards();
  const i = boards.findIndex((b) => b.id === id);
  const entry: BoardEntry = { id, session, file: abs, cwd, pid, tab: tab ?? boards[i]?.tab, registeredAt: new Date().toISOString() };
  if (i < 0) boards.push(entry);
  else boards[i] = entry;
  writeJson(p("boards.json"), boards);
  return entry;
}

/** Removes a board from the page, with any answers queued on it, which could never be sent. */
export function dismissBoard(id: string): boolean {
  const boards = listBoards();
  const kept = boards.filter((b) => b.id !== id);
  writeJson(p("boards.json"), kept);
  const queue = readQueue();
  const left = Object.fromEntries(Object.entries(queue).filter(([, q]) => q.board !== id));
  if (Object.keys(left).length < Object.keys(queue).length) writeJson(p("queue.json"), left);
  return kept.length < boards.length;
}

export function readQueue(): Record<string, Queued> {
  return readJson<Record<string, Queued>>(p("queue.json"), {});
}

export function queueKey(board: string, block: string) {
  return `${board}/${block}`;
}

export function setQueued(q: Queued | { board: string; block: string; value: null }) {
  const queue = readQueue();
  if (q.value === null) delete queue[queueKey(q.board, q.block)];
  else queue[queueKey(q.board, q.block)] = q as Queued;
  writeJson(p("queue.json"), queue);
}

/**
 * Moves each answer queued on one of `boards` into its session's answers file, and keeps the rest queued: an ended
 * session's answers wait for a session that re-posts the board. Returns what was sent.
 */
export function sendQueued(boards: BoardEntry[], types: Map<string, string>): Answer[] {
  const queue = readQueue();
  const byId = new Map(boards.map((b) => [b.id, b]));
  const sent: Answer[] = [];
  const kept: Record<string, Queued> = {};
  for (const [k, q] of Object.entries(queue)) {
    const b = byId.get(q.board);
    if (!b) {
      kept[k] = q;
      continue;
    }
    sent.push({
      id: randomBytes(3).toString("hex"),
      session: b.session,
      board: b.id,
      file: b.file,
      block: q.block,
      type: types.get(queueKey(q.board, q.block)) ?? "unknown",
      value: q.value,
      note: q.note || undefined,
      hash: q.hash,
      sentAt: new Date().toISOString(),
    });
  }
  const bySession = Map.groupBy(sent, (a) => a.session);
  for (const [session, rows] of bySession) appendJsonl(p("answers", `${session}.jsonl`), rows);
  writeJson(p("queue.json"), kept);
  return sent;
}

/** A message the user typed on a board's tab. It skips the queue and goes to the board's session at once. */
export function sendMessage(entry: BoardEntry, text: string): Answer {
  const a: Answer = {
    id: randomBytes(3).toString("hex"),
    session: entry.session,
    board: entry.id,
    file: entry.file,
    block: "",
    type: "message",
    value: text,
    hash: "",
    sentAt: new Date().toISOString(),
  };
  appendJsonl(p("answers", `${entry.session}.jsonl`), [a]);
  return a;
}

export function readAnswers(session: string): Answer[] {
  return readJsonl<Answer>(p("answers", `${session}.jsonl`));
}

export function readCursor(session: string): number {
  const f = p("cursors", session);
  return existsSync(f) ? Number(readFileSync(f, "utf8")) : 0;
}

export function writeCursor(session: string, n: number) {
  ensure(p("cursors"));
  writeFileSync(p("cursors", session), String(n));
}

export function setWaitPid(session: string, pid: number) {
  ensure(p("waits"));
  writeFileSync(p("waits", session), String(pid));
}

/** Removes the pid file only if it still names `pid`, so an older wait's exit leaves a newer wait's file alone. */
export function clearWaitPid(session: string, pid: number) {
  const f = p("waits", session);
  if (existsSync(f) && readFileSync(f, "utf8") === String(pid)) rmSync(f, { force: true });
}

/** A killed wait leaves its file behind, so a pid that is not running counts as no wait. */
export function liveWait(session: string): boolean {
  const f = p("waits", session);
  const pid = existsSync(f) ? Number(readFileSync(f, "utf8")) : 0;
  return pid > 0 && pidAlive(pid);
}

/** Working: mid-turn. Waiting: the turn ended and the session waits on the user. */
export type TurnState = "working" | "waiting";

export interface Turn {
  state: TurnState;
  /** When the session entered this state. */
  at: string;
}

export function readTurn(session: string): Turn | undefined {
  return readJson<Turn | undefined>(p("turns", session), undefined);
}

export function setTurn(session: string, state: TurnState) {
  writeJson(p("turns", session), { state, at: new Date().toISOString() } satisfies Turn);
}

export function readAcks(): Set<string> {
  return new Set(readJsonl<{ id: string }>(p("acks.jsonl")).map((a) => a.id));
}

export function ack(ids: string[]) {
  appendJsonl(p("acks.jsonl"), ids.map((id) => ({ id, at: new Date().toISOString() })));
}

export function readEnded(): Set<string> {
  return new Set(readJsonl<{ session: string }>(p("ended.jsonl")).map((e) => e.session));
}

export function endSession(session: string) {
  appendJsonl(p("ended.jsonl"), [{ session, at: new Date().toISOString() }]);
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

