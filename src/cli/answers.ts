import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fail, type Command, type Invocation } from "./command.ts";
import { setOutcome } from "../format/edit.ts";
import { markTurn, sessionFrom } from "../sessions.ts";
import { ack as ackIds, clearWaitPid, readAcks, readAnswers, readCursor, readTurn, setWaitPid, writeCursor, type Answer } from "../store.ts";
import { formatAnswers } from "./answer-lines.ts";

/** `board wait` and `board ack`: how a session hears answers and marks them applied. */

export const wait: Command = async ({ values }) => {
  const session = sessionFrom(values.session);
  const deadline = values.timeout ? Date.now() + duration(values.timeout) : Infinity;
  setWaitPid(session, process.pid);
  try {
    for (;;) {
      const answers = readAnswers(session);
      const cursor = readCursor(session);
      if (answers.length > cursor) {
        console.log(formatAnswers(answers.slice(cursor)).join("\n"));
        writeCursor(session, answers.length);
        // The session wakes on this output with no prompt, so no prompt hook marks it working. A turn already
        // working keeps its start, which is how a long or stale turn shows.
        if (readTurn(session)?.state !== "working") markTurn(session, "working");
        return;
      }
      if (Date.now() > deadline) {
        console.log("no new answers");
        process.exitCode = 2;
        return;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  } finally {
    clearWaitPid(session, process.pid);
  }
};

function duration(s: string): number {
  const m = /^(\d+)(s|m|h)?$/.exec(s);
  if (!m) throw new Error(`bad duration ${s}; use 90s, 30m, or 4h`);
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 3.6e6 }[(m[2] ?? "s") as "s" | "m" | "h"];
}

export const ack: Command = ({ args, values, tokens }) => {
  const session = sessionFrom(values.session);
  const answers = readAnswers(session);
  if (values.all && values.outcome) return fail("--outcome needs the id it settles; it does not go with --all");
  const outcomes = values.all ? new Map<string, string>() : pairOutcomes(tokens);
  if (!outcomes) return fail("each --outcome must follow the id it settles, once: board ack <id> --outcome <text> <id>...");
  const ids = values.all ? answers.slice(0, readCursor(session)).map((a) => a.id) : args;
  if (!ids.length) return fail("usage: board ack <id> [--outcome <text>]... | --all");
  const byId = new Map(answers.map((a) => [a.id, a]));
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length) return fail(`not answers for this session: ${unknown.join(", ")}`);
  const [messages, blocks] = partition([...outcomes].map(([id, text]) => ({ answer: byId.get(id)!, text })), (e) => e.answer.type === "message");
  const edits = editOutcomes(blocks);
  if (typeof edits === "string") return fail(edits);
  for (const [file, src] of edits) writeFileSync(file, src);
  const acked = readAcks();
  ackIds(ids.filter((id) => !acked.has(id)));
  const wrote = blocks.length ? `, wrote ${blocks.length} outcome(s)` : "";
  console.log(`acked ${ids.length}${wrote}${messages.length ? "; a message keeps no outcome, so its --outcome was dropped" : ""}`);
};

/** Pairs each `--outcome` with the id just before it. Undefined when one has no id before it, or an id has two. */
function pairOutcomes(tokens: Invocation["tokens"]): Map<string, string> | undefined {
  const out = new Map<string, string>();
  let last: string | undefined;
  let cmd = false;
  for (const t of tokens) {
    if (t.kind === "positional") [last, cmd] = cmd ? [t.value, true] : [undefined, true];
    else if (t.kind === "option" && t.name === "outcome") {
      if (last === undefined || out.has(last)) return undefined;
      out.set(last, t.value ?? "");
    }
  }
  return out;
}

const partition = <T>(xs: T[], pick: (x: T) => boolean): [T[], T[]] => [xs.filter(pick), xs.filter((x) => !pick(x))];

/** Applies every outcome in memory and returns each file's new text, or the first problem, so a bad id writes nothing. */
function editOutcomes(edits: { answer: Answer; text: string }[]): Map<string, string> | string {
  const files = new Map<string, string>();
  for (const { answer: a, text } of edits) {
    try {
      files.set(a.file, setOutcome(files.get(a.file) ?? readFileSync(a.file, "utf8"), a.block, text));
    } catch (e) {
      return `${a.id}: ${basename(a.file)}: ${(e as Error).message}; nothing written or acked`;
    }
  }
  return files;
}
