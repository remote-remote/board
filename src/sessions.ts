import { listBoards, pidAlive, readEnded, setTurn, type BoardEntry, type TurnState } from "./store.ts";

/**
 * What board knows about a session, derived from the state directory. Anything new that is true of a session rather
 * than of one board, such as whether it is working or which mode it is in, belongs here.
 */

export function sessionFrom(flag?: string): string {
  const s = flag ?? process.env.BOARD_SESSION ?? process.env.CLAUDE_CODE_SESSION_ID;
  if (!s) throw new Error("no session id: pass --session <id> or set BOARD_SESSION");
  return s;
}

/** The session said it is done with its boards, by running `board end`. The Stop hook asks this. */
export const saidDone = (session: string, ended = readEnded()) => ended.has(session);

/**
 * Nobody will act on this tab: its session said it is done, or the agent process that posted it is gone. The page asks
 * this. It is wider than `saidDone` because a tab outlives a crashed session, which never runs `board end`.
 */
export const tabEnded = (entry: BoardEntry, ended = readEnded()) => ended.has(entry.session) || (entry.pid !== undefined && !pidAlive(entry.pid));

/**
 * Records whether the session is working or waiting on the user, for a session with a board only: every session with
 * the plugin runs the hooks, and one with no board has no tab to show it on.
 */
export function markTurn(session: string, state: TurnState, boards = listBoards()) {
  if (boards.some((b) => b.session === session) && !saidDone(session)) setTurn(session, state);
}
