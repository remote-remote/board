# Working on board

Board is a local decision board. An agent session writes a markdown file with typed fenced blocks, `board ask` posts it as a tab on a page served at `http://127.0.0.1:4477`, the user answers on the page, and `board wait` hands each answer back to the session. `README.md` covers use. This file is the map for changing it.

## Rules

- **Never stop a server with `pkill` or `killall`.** They also stop the user's live server, which holds their open boards. Stop a test server by its port's pid: `kill $(lsof -iTCP:<port> -sTCP:LISTEN -t)`.
- **In a worktree or a clone, never run `bin/board` without `BOARD_PORT` and `BOARD_HOME` set** to a throwaway port and directory. A `board` command replaces a running server from its own checkout whose code differs, so without them the user's live server would be replaced. The test suite sets its own state directory and ports and needs neither.
- **A block's hash must not change for the same source.** Sent and queued answers carry it, and a different hash reopens every answer the user already gave. `test/blocks.test.ts` pins hashes. Hashes are made only in `src/format/parse.ts`.
- **The seams below have consumers outside this repository.** Keep each one's behavior. When a change to one is a clear gain, make it in the seam's owner, cover it with a test, and list it in the PR description.
- No build step. `src/` is TypeScript that Node runs directly, so it uses only erasable syntax. `web/` is plain JS modules the browser loads as written, typed through JSDoc.
- `pnpm test && pnpm typecheck` before every commit. Typecheck covers `web/` against `src/protocol.ts`, so a view field the page reads but the server does not send fails it.
- A change to the page is proven in the real page. See [Checking the page](#checking-the-page).

## Seams

| Seam | Who depends on it | Owner | Tests |
| --- | --- | --- | --- |
| Board file format: markdown, fenced blocks, frontmatter | Agents in every repository, through `skills/board/SKILL.md` | `src/format/` reads, checks, and edits a file. `src/blocks/` defines each block type. | `blocks`, `edit`, `prose`, `mermaid`, `timeline` |
| CLI: command names, flags, output lines, exit codes | Agents, the Stop hook, the skill | `src/cli.ts` lists the commands. `src/cli/` holds one module per concern. `src/cli/answer-lines.ts` is the format agents parse. | `cli`, `answer-lines`, `cli-edit`, `stop-hook` |
| State directory (`BOARD_HOME`, default `~/.local/state/board`) | The CLI and the server, as separate processes | `src/store.ts`, the only module that touches it. Its header comment is the layout. | `cli` (layout), `loop`, `stop-hook` |
| HTTP and live-update protocol | The page in `web/`, the CLI | `src/protocol.ts` names every route and shape. `src/server/index.ts` implements them. `src/view.ts` builds the view. `web/api.js` is the page's side, and `web/types.d.ts` gives the page the protocol's types. | `protocol`, `loop`, `page` |
| Restart when the code differs | Every `board ask`, every open page | `src/version.ts`, `ensureServer` in `src/cli/server-control.ts`, `connect` in `web/api.js` | `server-version` |
| Plugin: skill, Stop and UserPromptSubmit hooks, `bin/board` on PATH | Claude Code. Sessions read these straight from the installed checkout. | `.claude-plugin/`, `skills/board/SKILL.md`, `hooks/hooks.json`, `bin/board` | `stop-hook` |
| Work item directory (`timeline` and `cards` blocks) | The mailroom's `state/work`, which board reads, and changes only by running the program a block's `actions=` names (`bin/task work`) | `src/blocks/work.ts` reads and runs, `web/blocks/work.js` holds the controls | `timeline`, `protocol`, `page` |
| Look | The user, and every `html` block, whose frame loads the token names | `web/tokens.css` (token names from the Agent Board design system, values retuned since), `web/style.css` | none |

## Layout

```
bin/board              runs src/cli.ts
src/cli.ts             the command table; each command loads its module on demand
src/cli/               post (ask, check), answers (wait, ack), answer-lines, hooks (stop, prompt),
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
web/app.js             the page's entry: the one render, and routing of clicks and typing to each module's handlers
web/blocks/            one file per block family, named as in src/blocks/: its renderer, its click actions, its inputs
                       answers, pointers, work, mermaid, html, evidence; index.js is the registry
web/board.js           one board's panel: its one-line head with the view tabs, its blocks, the thread of messages, message box
web/tabs.js            the board list at the left: which tab shows, drag order, removing a board
web/keys.js            the keyboard: the cursor over a board's open answer blocks, and the keys that click its controls
web/state.js           what the page remembers: the last view, drafts, open rows, picks, and every localStorage key
web/api.js             every request the page makes
web/markup.js, theme.js, types.d.ts, index.html, style.css, tokens.css
skills/board/SKILL.md  everything an agent needs to write a board
hooks/hooks.json       the Stop and UserPromptSubmit hooks
test/                  vitest, one file per seam or feature; fixture/ is a board with every block type
```

## Where a change goes

- **A new block type.** Define it in `src/blocks/` as a `BlockDef` (`src/blocks/def.ts`): its `fields`, `build`, and, when it shows something from outside the board file, `load`. List it in `BLOCKS` and `Block` in `src/blocks/index.ts`. Render it in `web/blocks/` in a file of the same name, and list the renderer in `RENDERERS` in `web/blocks/index.js`. Document it under its own `### \`type\`` heading in the skill, and add it to `test/fixture/board.md`. `test/blocks.test.ts` fails when the registry and the skill disagree, and `test/page.test.js` when the registry, the renderers, and the fixture do.
- **A new field on a block.** Its definition's `fields` and `build`, the page's renderer, and the skill entry.
- **Something a block reads from disk.** Its definition's `load`. The view builder calls it on every build and `board ask` once, so an error it returns is refused at `ask` and shown on the page. Data for the page goes in `SegmentData` in `src/protocol.ts`.
- **A new CLI command or flag.** A `Command` in a `src/cli/` module, its line in `COMMANDS` and `HELP` in `src/cli.ts`, a flag in `OPTIONS` in `src/cli/command.ts`, and the skill.
- **A new request from the page.** The route and its body in `src/protocol.ts`, a handler in the `api` table in `src/server/index.ts`, and a function in `web/api.js`. `test/protocol.test.ts` fails when a route is named but not served, and `test/page.test.js` when the page's route differs.
- **A new control on the page.** Give the element `data-action="<name>"` and `data-key`, and export the handler in `actions` from the module that draws it (`inputs` for typing in a `data-field`). `web/app.js` routes the event and re-renders. A handler changes `ui` in `web/state.js` or calls `web/api.js`. It never edits the DOM, because the next render replaces it. To give the control a key, add it to `web/keys.js`, which clicks the control, and to the list of keys in `web/index.html`.
- **Something the page must remember** across renders or reloads. `web/state.js`: a field on `ui`, or a key in `KEYS` for `localStorage`.
- **A new field in the view.** `src/protocol.ts`, then `src/view.ts`, then the page. Typecheck follows it into `web/`.
- **New state.** A file under the state directory, read and written only through `src/store.ts`, added to its header comment and to the layout test in `test/cli.test.ts`. State about a session gets its accessor in `src/sessions.ts`.
- **Writing to work items.** Board changes the mailroom's work items only by running the mailroom's `bin/task work` verbs, never by writing the directory. The reader is `src/blocks/work.ts`, and a writer belongs next to it. The controls belong in `web/blocks/work.js`.

## How the page stays current

Nothing is watched. While a page is connected, the server rebuilds the whole view every 500 ms (`buildView` in `src/view.ts`), and pushes it over server-sent events when its JSON changed. Each build re-reads every live board file and whatever its blocks name. Three things keep that cheap, and `test/protocol.test.ts` covers each:

- A tab whose session ended is sent without content, because the page hides it.
- A diff costs a `git` process, so the server reuses one for up to 2 s. Every other read happens on each build.
- With no page connected, nothing is built. A page that connects gets a fresh view first.

The page re-renders everything on each push. That measured 12 ms for 13,000 nodes, so it is deliberate. Renderers are pure functions from the view and `ui` to an HTML string, which is why they run in Node tests. `render` in `web/app.js` keeps what a rebuild would lose: focus, scroll positions, open rows, mockup frames, and drawn diagrams.

## Checking the page

`test/page.test.js` renders `test/fixture/board.md`, a board with every block type, through the real parser, view builder, and renderers, with no browser. It covers what a board looks like in each state.

Events, focus, frames, diagrams, and the round trip to the server need the real page:

1. Post the fixture to a throwaway server: `BOARD_PORT=<port> BOARD_HOME=<dir> bin/board ask test/fixture/board.md --session fixture --tab Fixture`.
2. Open `http://127.0.0.1:<port>` in a browser you can script.
3. Evaluate `test/fixture/page-check.js` in the page. It clicks through the board and evaluates to `{ failed: [...], passed: n }`. Add a check there for what you changed.
4. Stop the server by its pid: `kill $(lsof -iTCP:<port> -sTCP:LISTEN -t)`.
