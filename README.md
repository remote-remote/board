# board

A decision board for agent sessions. A session posts a markdown board with typed fenced blocks, a fixed renderer draws it at `http://127.0.0.1:4477`, the user answers, and `board wait` hands each answer back to the session that asked. The agent writes no HTML outside an `html` mockup block. `skills/board/SKILL.md` is everything an agent needs to know. The repo is also a Claude Code plugin and its own local marketplace: `bin/` goes on PATH, the skill loads, and the Stop and UserPromptSubmit hooks run.

```sh
pnpm install
bin/board ask board.md [--tab <name>]   # check, register, start or restart the server if needed
bin/board wait             # run in the background; exits with answers
bin/board ack <id> [--outcome <text>]...   # each outcome is written into the block of the id before it
bin/board remove board.md <block-id>...
bin/board headline board.md <text>
pnpm test && pnpm typecheck
```

`AGENTS.md` is the map for changing board: its seams, where each kind of change goes, and the rules for testing against a throwaway server.

## How it works

- **A board is a file.** `board ask` checks it and refuses it with `file:line: message` for each problem: an unknown field, raw HTML or an unsafe link in prose, a pointer or mockup file that does not resolve, a diagram that does not parse. The page updates when the file changes. An answer block's hash covers what the user sees, so editing an answered block reopens it, while `replies:`, `outcome:`, and the frontmatter `headline:` do not.
- **One page shows every session's boards**, one tab per file, in the order the files were first posted. A tab is named by `--tab` or the board's title. A tab whose session has ended is hidden. The page opens a `#board-<id>` link's tab, else the tab picked last, else the first with open questions. Tab order, the picked tab, and the picked view are kept in the browser.
- **Answers queue, then send.** Picking an option queues it, and Send moves every queued answer on a live tab to its session's answers file. A message skips the queue. `board wait` prints what arrived past the session's cursor and exits. The Stop hook does the same when a turn ends with no wait running, and otherwise reminds the session to start one.
- **A tab shows whether its session is working or waiting on you.** The plugin's `UserPromptSubmit` hook marks the session working, and the Stop hook marks it waiting once it lets the turn end. `board wait` marks it working when it delivers answers, because the session wakes on them without a prompt. The board's head and its task's row show "Working since HH:MM" or "Waiting on you since HH:MM", and its row in the list of boards carries a mark for the same. A turn the user interrupts may fire no Stop hook, so a working line with an old time is likely stale. Other wakes without a prompt, such as a background command finishing, are not seen.
- **The server restarts itself when the code changes.** `board ask` compares its checkout's code hash with the running server's, and replaces a server from the same checkout that differs, so a merge, an uncommitted edit, or a `pnpm install` takes effect on the next `ask`. An open page reloads when it reconnects to a server with another version. A server from another checkout is left running with a warning. A merge that changes dependencies still needs `pnpm install` by hand.
- **The page works offline.** Mermaid and the fonts (Inter and JetBrains Mono, both under the SIL Open Font License 1.1) are served from `node_modules`. A mockup renders in a sandboxed frame whose CSP blocks the network.

## State

State lives in `${XDG_STATE_HOME:-~/.local/state}/board` (`BOARD_HOME` overrides it), and the port is `BOARD_PORT`, default 4477. The session is `--session`, `BOARD_SESSION`, or `CLAUDE_CODE_SESSION_ID`. A session counts as ended after `board end`, or when the `CLAUDE_PID` recorded at `ask` time is no longer running.
