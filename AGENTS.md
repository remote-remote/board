# Working on board

Board is a local decision board. An agent session writes a markdown file with typed fenced blocks, `board ask` posts it as a tab on a page served at `http://127.0.0.1:4477`, the user answers on the page, and `board wait` hands each answer back to the session. `README.md` covers use. This file is the map for changing it.

## Rules

- **Never stop a server with `pkill` or `killall`.** They also stop the user's live server, which holds their open boards. Stop a test server by its port's pid: `kill $(lsof -iTCP:<port> -sTCP:LISTEN -t)`.
- **In a worktree or a clone, never run `bin/board` without `BOARD_PORT` and `BOARD_HOME` set** to a throwaway port and directory. A `board` command replaces a running server from its own checkout whose code differs, so without them the user's live server would be replaced. The test suite sets its own state directory and ports and needs neither.
- **A block's hash must not change for the same source.** Sent and queued answers carry it, and a different hash reopens every answer the user already gave. `test/blocks.test.ts` pins hashes. Hashes are made only in `src/format/parse.ts`.
- **The seams below have consumers outside this repository.** Keep each one's behavior. When a change to one is a clear gain, make it in the seam's owner, cover it with a test, and list it in the PR description.
- No build step. `src/` is TypeScript that Node runs directly, so it uses only erasable syntax. `web/` is plain JS the browser loads as written.
- `pnpm test && pnpm typecheck` before every commit.

## Seams

| Seam | Who depends on it | Owner | Tests |
| --- | --- | --- | --- |
| Board file format: markdown, fenced blocks, frontmatter | Agents in every repository, through `skills/board/SKILL.md` | `src/format/` reads, checks, and edits a file. `src/blocks/` defines each block type. | `blocks`, `edit`, `prose`, `mermaid`, `timeline` |
| CLI: command names, flags, output lines, exit codes | Agents, the Stop hook, the skill | `src/cli.ts` lists the commands. `src/cli/` holds one module per concern. `src/cli/answer-lines.ts` is the format agents parse. | `cli`, `answer-lines`, `cli-edit`, `stop-hook` |
| State directory (`BOARD_HOME`, default `~/.local/state/board`) | The CLI and the server, as separate processes | `src/store.ts`, the only module that touches it. Its header comment is the layout. | `cli` (layout), `loop`, `stop-hook` |
| HTTP and live-update protocol | The page in `web/`, the CLI | `src/protocol.ts` names every route and shape. `src/server/index.ts` implements them. `src/view.ts` builds the view. | `protocol`, `loop` |
| Restart when the code differs | Every `board ask`, every open page | `src/version.ts`, `ensureServer` in `src/cli/server-control.ts`, `connect` in `web/app.js` | `server-version` |
| Plugin: skill, Stop hook, `bin/board` on PATH | Claude Code. Sessions read these straight from the installed checkout. | `.claude-plugin/`, `skills/board/SKILL.md`, `hooks/hooks.json`, `bin/board` | `stop-hook` |
| Work item directory (`timeline` and `cards` blocks) | The mailroom's `state/work`, which board only reads | `src/blocks/work.ts` | `timeline` |
| Look | The user | `web/tokens.css` (the Agent Board design system's tokens), `web/style.css` | none |

## Layout

```
bin/board              runs src/cli.ts
src/cli.ts             the command table; each command loads its module on demand
src/cli/               post (ask, check), answers (wait, ack), answer-lines, stop-hook,
                       file (remove, headline), session (status, end, dismiss), server-control
src/format/            scan (fences), fields (key: value bodies), parse (board and block, hash),
                       check (what only `board ask` checks), edit (the CLI's file edits), prose (markdown to HTML)
src/blocks/            one file per block family: its fields, how it is built, what it reads from disk
                       answers (decision, checklist, question, approve), pointers (diff, file, log),
                       work (timeline, cards), mermaid, html, evidence, reply, view; index.ts is the registry
src/protocol.ts        the wire: routes, request bodies, the view the page renders
src/view.ts            builds the view from the registry, the board files, and the state directory
src/sessions.ts        what is true of a session rather than of one board
src/store.ts           the state directory
src/server/            index (routes, poll, event stream), static (web/, vendored browser files, fonts)
src/version.ts         the hash that says whether a running server has this checkout's code
web/                   the page: index.html, app.js, style.css, tokens.css
skills/board/SKILL.md  everything an agent needs to write a board
hooks/hooks.json       the Stop hook
test/                  vitest, one file per seam or feature
```

## Where a change goes

- **A new block type.** Define it in `src/blocks/` as a `BlockDef` (`src/blocks/def.ts`): its `fields`, `build`, and, when it shows something from outside the board file, `load`. List it in `BLOCKS` and `Block` in `src/blocks/index.ts`. Render it in `web/app.js` (`infoBlock`, or `controls` for an answer block). Document it under its own `### \`type\`` heading in the skill. `test/blocks.test.ts` fails when the registry and the skill disagree.
- **A new field on a block.** Its definition's `fields` and `build`, the page's renderer, and the skill entry.
- **Something a block reads from disk.** Its definition's `load`. The view builder calls it on every build and `board ask` once, so an error it returns is refused at `ask` and shown on the page. Data for the page goes in `SegmentData` in `src/protocol.ts`.
- **A new CLI command or flag.** A `Command` in a `src/cli/` module, its line in `COMMANDS` and `HELP` in `src/cli.ts`, a flag in `OPTIONS` in `src/cli/command.ts`, and the skill.
- **A new request from the page.** The route and its body in `src/protocol.ts`, a handler in the `api` table in `src/server/index.ts`, and the `fetch` in `web/app.js`. `test/protocol.test.ts` fails when a route is named but not served.
- **A new field in the view.** `src/protocol.ts`, then `src/view.ts`, then the page.
- **New state.** A file under the state directory, read and written only through `src/store.ts`, added to its header comment and to the layout test in `test/cli.test.ts`. State about a session gets its accessor in `src/sessions.ts`.
- **Writing to work items.** Board changes the mailroom's work items only by running the mailroom's `bin/task work` verbs, never by writing the directory. The reader is `src/blocks/work.ts`, and a writer belongs next to it.

## How the page stays current

Nothing is watched. While a page is connected, the server rebuilds the whole view every 500 ms (`buildView` in `src/view.ts`), and pushes it over server-sent events when its JSON changed. Each build re-reads every live board file and whatever its blocks name. Three things keep that cheap, and `test/protocol.test.ts` covers each:

- A tab whose session ended is sent without content, because the page hides it.
- A diff costs a `git` process, so the server reuses one for up to 2 s. Every other read happens on each build.
- With no page connected, nothing is built. A page that connects gets a fresh view first.

The page re-renders everything on each push. That measured 12 ms for 13,000 nodes, so it is deliberate. `web/app.js` keeps what a rebuild would lose: focus, scroll positions, open rows, mockup frames, and drawn diagrams.

## Manual tests

Tests cover the server and the CLI. Page behavior needs the real page: start a throwaway server with `BOARD_PORT=<port> BOARD_HOME=<dir> bin/board ask <file.md> --session test`, open `http://127.0.0.1:<port>`, and stop it by its pid when done.
