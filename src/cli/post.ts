import { spawn } from "node:child_process";
import { basename } from "node:path";
import { fail, type Command } from "./command.ts";
import { checkFile, formatIssues } from "../format/check.ts";
import { sessionFrom } from "../sessions.ts";
import { boardId, listBoards, registerBoard } from "../store.ts";
import { tabTaken } from "../view.ts";
import { boardUrl, ensureServer } from "./server-control.ts";

/** `board check` and `board ask`: check a board file, and post it to the page. */

async function checked(cmd: "ask" | "check", args: string[]) {
  if (args.length !== 1) return void fail(`usage: board ${cmd} <file.md>`);
  const file = args[0];
  const board = await checkFile(file);
  if (board.issues.length) {
    console.error(formatIssues(file, board.issues));
    // A session testing page code against a bad board still needs the new server.
    if (cmd === "ask") await ensureServer({ start: false });
    return void fail(`${board.issues.length} problem(s); fix them and run board ${cmd} again`);
  }
  return { file, board, blocks: board.segments.filter((s) => s.kind === "block").length };
}

export const check: Command = async ({ args }) => {
  const ok = await checked("check", args);
  if (ok) console.log(`ok: ${ok.blocks} block(s)`);
};

export const ask: Command = async ({ args, values }) => {
  const ok = await checked("ask", args);
  if (!ok) return;
  const { file, board, blocks } = ok;
  const session = sessionFrom(values.session);
  const pid = process.env.CLAUDE_PID ? Number(process.env.CLAUDE_PID) : undefined;
  const id = boardId(file);
  const name = values.tab ?? listBoards().find((b) => b.id === id)?.tab ?? board.title ?? basename(file);
  const taken = tabTaken(name, id);
  if (taken) return fail(`tab "${name}" already shows ${taken.file}; dismiss that board, end its session, or pick another name`);
  const entry = registerBoard(file, session, process.cwd(), pid, values.tab);
  await ensureServer();
  console.log(`posted ${basename(file)} (${blocks} blocks) at ${boardUrl(entry.id)}`);
  console.log("Edit the file to update the board. Run `board wait` as a background command to hear answers.");
  if (values.open) spawn("open", [boardUrl(entry.id)], { stdio: "ignore", detached: true }).unref();
};
