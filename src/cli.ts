import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { scan } from "./blocks.ts";
import { checkFile, formatIssues } from "./check.ts";
import { removeBlocks, setHeadline, setOutcome } from "./edit.ts";
import { buildBoard, buildView, tabTaken } from "./model.ts";
import { serve } from "./server.ts";
import {
  ack,
  boardId,
  dismissBoard,
  endSession,
  home,
  listBoards,
  liveWait,
  port,
  readAcks,
  readAnswers,
  readCursor,
  readEnded,
  readQueue,
  registerBoard,
  sessionFrom,
  clearWaitPid,
  setWaitPid,
  writeCursor,
  type Answer,
} from "./store.ts";
import { codeVersion, ROOT } from "./version.ts";

const HELP = `board: a decision board for agent sessions

  board ask <file.md> [--tab <name>] [--open]
                                 check a board and post it to the page as its own tab
  board check <file.md>          check a board without posting it
  board wait [--timeout 30m]     block until new answers arrive, print them, exit
  board ack <id> [--outcome <text>]... | --all
                                 mark answers applied; each --outcome writes what the
                                 answer before it settled into its block (a message
                                 keeps none)
  board remove <file.md> <block-id>...
                                 delete blocks from a board file
  board headline <file.md> <text>
                                 set what the board's session is doing now
  board status [--all]           list this session's boards and block states
  board end                      mark this session ended
  board stop-hook                the plugin's Stop hook: reads the hook's JSON on stdin
  board dismiss <file.md>        remove a board from the page
  board serve                    run the server (ask starts it when needed)

Session: --session <id>, BOARD_SESSION, or CLAUDE_CODE_SESSION_ID.
State: BOARD_HOME, default \${XDG_STATE_HOME:-~/.local/state}/board. Port: BOARD_PORT, default 4477.`;

const url = (board?: string) => `http://127.0.0.1:${port()}/${board ? `#board-${board}` : ""}`;

async function main(argv: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args: argv,
    allowPositionals: true,
    tokens: true,
    options: {
      outcome: { type: "string", multiple: true },
      session: { type: "string" },
      open: { type: "boolean" },
      tab: { type: "string" },
      all: { type: "boolean" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, ...args] = positionals;

  switch (cmd) {
    case "check":
    case "ask": {
      if (args.length !== 1) return fail(`usage: board ${cmd} <file.md>`);
      const file = args[0];
      const board = await checkFile(file);
      if (board.issues.length) {
        console.error(formatIssues(file, board.issues));
        // A session testing page code against a bad board still needs the new server.
        if (cmd === "ask") await ensureServer({ start: false });
        return fail(`${board.issues.length} problem(s); fix them and run board ${cmd} again`);
      }
      const blocks = board.segments.filter((s) => s.kind === "block").length;
      if (cmd === "check") return console.log(`ok: ${blocks} block(s)`);
      const session = sessionFrom(values.session);
      const pid = process.env.CLAUDE_PID ? Number(process.env.CLAUDE_PID) : undefined;
      const id = boardId(file);
      const name = values.tab ?? listBoards().find((b) => b.id === id)?.tab ?? board.title ?? basename(file);
      const taken = tabTaken(name, id);
      if (taken) return fail(`tab "${name}" already shows ${taken.file}; dismiss that board, end its session, or pick another name`);
      const entry = registerBoard(file, session, process.cwd(), pid, values.tab);
      await ensureServer();
      console.log(`posted ${basename(file)} (${blocks} blocks) at ${url(entry.id)}`);
      console.log("Edit the file to update the board. Run `board wait` as a background command to hear answers.");
      if (values.open) spawn("open", [url(entry.id)], { stdio: "ignore", detached: true }).unref();
      return;
    }
    case "wait": {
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
    }
    case "stop-hook": {
      const reason = stopReason(await readStdin());
      if (reason) console.log(JSON.stringify({ decision: "block", reason }));
      return;
    }
    case "ack": {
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
      ack(ids.filter((id) => !acked.has(id)));
      const wrote = blocks.length ? `, wrote ${blocks.length} outcome(s)` : "";
      return console.log(`acked ${ids.length}${wrote}${messages.length ? "; a message keeps no outcome, so its --outcome was dropped" : ""}`);
    }
    case "status": {
      const session = values.all ? undefined : sessionFrom(values.session);
      for (const [s, tabs] of Map.groupBy(buildView().tabs, (t) => t.session)) {
        if (session && s !== session) continue;
        console.log(`session ${s.slice(0, 8)} ${tabs.at(-1)!.cwd}${tabs[0].ended ? " (ended)" : ""}`);
        for (const b of tabs) {
          const c = Object.entries(b.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
          console.log(`  [${b.name}] ${b.title} (${relative(process.cwd(), b.file) || b.file})${b.missing ? " MISSING" : ""}: ${c.join(", ") || "no answer blocks"}`);
          for (const seg of b.segments) {
            if (seg.kind === "block" && seg.state) console.log(`    ${seg.block.id}: ${seg.state}`);
          }
          for (const i of b.issues) console.log(`    ! line ${i.line}: ${i.message}`);
        }
      }
      return;
    }
    case "end":
      endSession(sessionFrom(values.session));
      return console.log("session marked ended");
    case "dismiss":
      if (args.length !== 1) return fail("usage: board dismiss <file.md>");
      return console.log((await dismiss(boardId(args[0]))) ? "dismissed" : "not posted");
    case "remove": {
      const [file, ...rest] = args;
      const blocks = [...new Set(rest)];
      if (!file || !blocks.length) return fail("usage: board remove <file.md> <block-id>...");
      let out: string;
      try {
        out = removeBlocks(readFileSync(file, "utf8"), blocks);
      } catch (e) {
        return fail(`${file}: ${(e as Error).message}; nothing removed`);
      }
      writeFileSync(file, out);
      console.log(`removed ${blocks.join(", ")} from ${basename(file)}`);
      if (!scan(out).some((s) => s.kind === "block")) console.log(`No blocks left. Run \`board dismiss ${file}\` when the board is done.`);
      return;
    }
    case "headline": {
      const [file, ...words] = args;
      if (!file || !words.length) return fail("usage: board headline <file.md> <text>");
      try {
        writeFileSync(file, setHeadline(readFileSync(file, "utf8"), words.join(" ")));
      } catch (e) {
        return fail(`${file}: ${(e as Error).message}; nothing written`);
      }
      return console.log(`set the headline of ${basename(file)}`);
    }
    case "serve":
      serve(port()).on("error", (e: NodeJS.ErrnoException) => {
        // Two CLIs that both found a stale server each start one, and the one that loses the port exits here.
        if (e.code !== "EADDRINUSE") throw e;
        console.error(`port ${port()} is already served; exiting`);
        process.exit(0);
      });
      return;
    default:
      console.log(HELP);
      if (cmd && !values.help) process.exitCode = 1;
  }
}

/** Pairs each `--outcome` with the id just before it. Undefined when one has no id before it, or an id has two. */
function pairOutcomes(tokens: ReturnType<typeof parseArgs>["tokens"] = []): Map<string, string> | undefined {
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

const WAIT_HINT = "Run `board wait` as a background command so the user's answers and messages reach you";

/**
 * Why a session's turn should not end yet, or undefined to let it end. A live `board wait` delivers answers itself, so
 * the hook stays out of its way. Unread answers are delivered here and the cursor advanced, as `board wait` does; that
 * cannot loop, because it fires again only on new answers. The reminder to start a wait is skipped when the stop already
 * continues from a hook, so a session that ignores it can still stop.
 */
function stopReason(stdin: string): string | undefined {
  let input: { session_id?: unknown; stop_hook_active?: unknown };
  try {
    input = JSON.parse(stdin);
  } catch {
    return undefined;
  }
  const session = input?.session_id;
  if (typeof session !== "string" || !session) return undefined;
  if (readEnded().has(session)) return undefined;
  const boards = listBoards().filter((b) => b.session === session);
  if (!boards.length || liveWait(session)) return undefined;
  const answers = readAnswers(session);
  const cursor = readCursor(session);
  if (answers.length > cursor) {
    const lines = formatAnswers(answers.slice(cursor));
    writeCursor(session, answers.length);
    return `The user answered on the board while no \`board wait\` was running:\n${lines.join("\n")}\nThen ${WAIT_HINT.replace(/^R/, "r")}.`;
  }
  if (input.stop_hook_active === true) return undefined;
  const tabs = boards
    .map((b) => {
      const rel = relative(process.cwd(), b.file);
      return rel && !rel.startsWith("..") ? rel : b.file;
    })
    .join(", ");
  return `You have a board posted (${tabs}) but no \`board wait\` running. ${WAIT_HINT}. If you are done with the board, run \`board end\` instead.`;
}

async function readStdin(): Promise<string> {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

function formatAnswers(answers: Answer[]): string[] {
  const out: string[] = [];
  const queue = readQueue();
  const boards = new Map(listBoards().map((b) => [b.id, b]));
  const acks = readAcks();
  for (const a of answers) {
    if (a.type === "message") {
      out.push(`${a.id} ${basename(a.file)} message: ${a.value}`);
      continue;
    }
    const entry = boards.get(a.board);
    let stale = "";
    let label = (k: string) => k;
    if (entry) {
      const seg = buildBoard(entry, queue, [], acks).segments.find((s) => s.kind === "block" && s.block.id === a.block);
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

type Ping = { board: true; pid: number; version?: string; root?: string };

async function ping(): Promise<Ping | undefined> {
  try {
    const r = await fetch(`http://127.0.0.1:${port()}/api/ping`, { signal: AbortSignal.timeout(500) });
    const body = (await r.json()) as Partial<Ping>;
    return body.board === true ? (body as Ping) : undefined;
  } catch {
    return undefined;
  }
}

async function until(test: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 30; i++) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what}; see ${join(home(), "server.log")}`);
}

/** Goes through a running server, which otherwise owns queue.json. */
async function dismiss(id: string): Promise<boolean> {
  if (!(await ping())) return dismissBoard(id);
  const r = await fetch(`http://127.0.0.1:${port()}/api/dismiss`, { method: "POST", body: JSON.stringify({ board: id }) });
  if (!r.ok) throw new Error(`dismiss failed: ${await r.text()}`);
  return ((await r.json()) as { dismissed: boolean }).dismissed;
}

/**
 * Starts a server, or replaces one from this checkout that loaded other code. A server that predates the version check
 * reports no root and counts as this checkout's. The kill targets the stale pid, never the port, so a second CLI racing
 * this one cannot stop the server that replaced it. With `start: false`, it only replaces a stale server.
 */
async function ensureServer({ start = true } = {}) {
  const running = await ping();
  if (running ? running.version === codeVersion() : !start) return;
  if (running?.root && running.root !== ROOT) {
    console.error(`the server on port ${port()} runs code from ${running.root}, not ${ROOT}; leaving it running`);
    return;
  }
  if (running) {
    try {
      process.kill(running.pid, "SIGTERM");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
    await until(async () => (await ping())?.pid !== running.pid, `server ${running.pid} did not stop`);
    if (await ping()) return; // another CLI already started the new one
  }
  mkdirSync(home(), { recursive: true });
  const log = openSync(join(home(), "server.log"), "a");
  spawn(process.execPath, ["--no-warnings", join(import.meta.dirname, "cli.ts"), "serve"], {
    detached: true,
    stdio: ["ignore", log, log],
  }).unref();
  await until(async () => !!(await ping()), "server did not start");
  if (running) console.log("restarted the board server, which ran older code");
}

function duration(s: string): number {
  const m = /^(\d+)(s|m|h)?$/.exec(s);
  if (!m) throw new Error(`bad duration ${s}; use 90s, 30m, or 4h`);
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 3.6e6 }[(m[2] ?? "s") as "s" | "m" | "h"];
}

function fail(msg: string) {
  console.error(msg);
  process.exitCode = 1;
}

main(process.argv.slice(2)).catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
