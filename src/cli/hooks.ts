import { relative } from "node:path";
import type { Command } from "./command.ts";
import { markTurn, saidDone } from "../sessions.ts";
import { listBoards, liveWait, readAnswers, readCursor, writeCursor } from "../store.ts";
import { formatAnswers } from "./answer-lines.ts";

/** `board stop-hook`, which `hooks/hooks.json` runs when a session's turn ends. It reads Claude Code's hook input on stdin. */
export const stopHook: Command = async () => {
  const input = parseInput(await readStdin());
  const reason = stopReason(input);
  if (reason) console.log(JSON.stringify({ decision: "block", reason }));
  // A blocked stop continues the turn, so the session is waiting only once the hook lets it end.
  else if (input.session) markTurn(input.session, "waiting");
};

/** `board prompt-hook`, which `hooks/hooks.json` runs when the user submits a prompt: the session is working. It prints nothing. */
export const promptHook: Command = async () => {
  const { session } = parseInput(await readStdin());
  if (session) markTurn(session, "working");
};

interface HookInput {
  session?: string;
  stopHookActive: boolean;
}

/** Claude Code's hook input. Anything unreadable names no session, and the hook does nothing. */
function parseInput(stdin: string): HookInput {
  try {
    const input = JSON.parse(stdin) as { session_id?: unknown; stop_hook_active?: unknown } | null;
    const session = input?.session_id;
    return { session: typeof session === "string" && session ? session : undefined, stopHookActive: input?.stop_hook_active === true };
  } catch {
    return { stopHookActive: false };
  }
}

const WAIT_HINT = "Run `board wait` as a background command so the user's answers and messages reach you";

/**
 * Why a session's turn should not end yet, or undefined to let it end. A live `board wait` delivers answers itself, so
 * the hook stays out of its way. Unread answers are delivered here and the cursor advanced, as `board wait` does; that
 * cannot loop, because it fires again only on new answers. The reminder to start a wait is skipped when the stop already
 * continues from a hook, so a session that ignores it can still stop.
 */
function stopReason({ session, stopHookActive }: HookInput): string | undefined {
  if (!session) return undefined;
  if (saidDone(session)) return undefined;
  const boards = listBoards().filter((b) => b.session === session);
  if (!boards.length || liveWait(session)) return undefined;
  const answers = readAnswers(session);
  const cursor = readCursor(session);
  if (answers.length > cursor) {
    const lines = formatAnswers(answers.slice(cursor));
    writeCursor(session, answers.length);
    return `The user answered on the board while no \`board wait\` was running:\n${lines.join("\n")}\nThen ${WAIT_HINT.replace(/^R/, "r")}.`;
  }
  if (stopHookActive) return undefined;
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
