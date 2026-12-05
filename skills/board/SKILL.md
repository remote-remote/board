---
name: board
description: Post decisions, choices, approvals, or open questions for the user to answer on the local board page, and receive their answers. Use when work needs the user to pick between options, approve a change, choose a set of items, or answer a question, and a page would be easier than terminal text.
---

# Posting decisions to the board

Write a markdown file, then run `board ask <file>`. The `board` command is on your PATH. Each file is one tab on the page. Name it with `--tab <name>`, or it takes the board's `# title`. Pick a name that tells this tab apart from other sessions' tabs, such as the repository and task (`--tab "board board-tabs"`), not a generic word like `Plan`. `board ask` refuses a name another file's tab already holds while that file's session is running, whether the name came from `--tab` or from the title. Prose renders as markdown. Fenced blocks with the types below render as controls. Write no HTML outside an `html` block: `board ask` refuses raw HTML in prose, and the page shows it as text. To show a tag, put it in backticks. Links and images take an `http`, `https`, or `mailto` URL, or a relative path: `board ask` refuses any other scheme, such as `javascript:`, and the page shows the link as text. `board ask` checks the file and prints each problem as `file:line: message`. Fix them and run it again.

Then run `board wait` as a background command. It exits when the user sends answers and prints one line per answer, with an answer id. Apply each answer, then ack it with one line stating what it settled: `board ack <id> --outcome "Tabs open by link, then the last tab picked" <id> --outcome "..."`. Each `--outcome` goes right after its id. `board ack` writes it into the block as `outcome:`, and the page folds the answered block to that line, so the user can scan what is decided without rereading each question. The outcome does not reopen the answer. To change one, ack the id again with a new `--outcome`. Do not edit the file to add it. Keep a `board wait` running while your board is posted, because the user can send a message at any time, even after every block is answered. The plugin's Stop hook checks this when your turn ends: if answers arrived with no wait running, it hands them to you as the reason your turn continues, in `board wait`'s format, and you apply and ack them as usual. If none arrived and no wait runs, it tells you to start one. When you are done with the board, run `board end`, and the hook stops asking.

To update the board, edit the file. The page updates live. If you change a block the user already answered, it reopens for them. To reply to an answer, add `replies:` to the block, which does not reopen it. To take a block off the board, such as an approval whose commit landed, run `board remove <file> <block-id>...` rather than editing the file.

A block body is `key: value` lines, and `key:` followed by `- item` lines. Everything after `key: ` is the value, on one line, so colons, `#`, and brackets need no quotes. Any field can go on the fence line instead, as `key=value`, quoted when it has spaces. Set each field once. Paths resolve from the board file's directory.

## Answer blocks

Each needs `id=`, unique in the file. The user may attach a note to any answer.

### `decision`

````
```decision id=slot-rem-255
question: Where does REM-255 go?
evidence: inferred, from the REM-255 task log
options:
  - next-up: Next up | recommended | Grows with every missed schedule
  - backlog: Backlog
  - drop: Drop
```
````

`evidence:` is optional. An option is `- key: Label | recommended | note`. Only ` | ` with spaces splits.

The user sends one option key, or skips the decision, which `board wait` prints as `(no answer)`. A skip means the user will not pick now: read the note if there is one, and do not act as if they picked an option. Leave the decision out of the work, or ask again later with options that fit.

### `checklist`

`question:`, `items:` written like options, optional `evidence:`. The user sends the set of keys they checked. Items marked `recommended` start checked.

### `question`

`question:`, optional `placeholder:` and `evidence:`. The user sends free text, or skips it, which `board wait` prints as `(no answer)`.

### `approve`

`question:`, optional `evidence:`, and one pointer: `file: path:10-40`, `diff: main...HEAD`, or `log: path`. Add `repo:` with a `diff:` when the board is outside the repository. The user sends `yes`, `no`, or `change` with a note.

## Pointer blocks

The renderer reads the content, so write one line.

### `diff`

````
```diff range=main...HEAD paths=src/
```
````

Without `range=` it shows the working tree. `paths=` limits it. Add `repo=<path>` when the board is outside the repository. Optional `title=`.

### `file`

````
```file path=src/server.ts lines=40-80
```
````

Optional `lines=` and `title=`.

### `log`

````
```log path=../state/logs/run.md tail=30
```
````

Optional `tail=` and `title=`.

### `timeline`

````
```timeline path=../state/work title="Work"
```
````

Draws a list of work read from a directory, grouped by state: what is in review, then what is active, then the queue, and closed work folded at the foot. The page re-reads it whenever the files change, so do not rewrite the board to keep it current. `board ask` refuses a `path` that does not exist. Use it to show where a stream of work stands. A list of a few items belongs in prose.

The directory holds `done/`, `cancelled/`, `review/`, `active/`, and `queued/`, with one `<id>.md` file per item. A queued file is `<NNN>-<id>.md`, and the number sets its place. A file is `# <title>`, then `- key: value` header lines, then a free-form note, which shows when the user opens the row. Board reads these headers and ignores the rest:

- `done:` and `cancelled:` are the close dates, `YYYY-MM-DD HH:MM`. Closed items come first, in the order they closed, and only the latest five show until the user unfolds the rest. `review:` orders review items, and `started:` orders active ones.
- `result:` or `reason:` shows next to the title.
- `pr:` on a review item shows its PR: a number shows as `#N`, and an `http(s)` URL becomes a link.
- `owner: user` tags the row "you", and `owner: retro` tags it "retro". Otherwise `repo:` tags it.
- `task: <repo>/<handle>` on an active or review item links its title to the tab named `<repo> <handle>`, while that tab's session runs.
- `held: <reason>` on an active or queued item marks it paused, in place, with the reason.
- `usage:` shows the task's cost on the row, after any PR link, and on its card. Board takes the first `~$X.XX` in the line, shows the whole line on hover and in the opened row, and marks the cost partial when the line has `; partial`. A line with no cost shows whole.

Board never writes to the directory. To let the user change items from the page, name the directory's owner with `actions=`: the program and any leading arguments, such as `actions="../../../bin/task work"`. The program resolves from the board file's directory, and `board ask` refuses one that does not exist. The page then offers cancel, move (drag among queued rows), title, note, hold, unhold, owner, and requeue on its queued and active items, paused or not. Closed and review items take none. Board runs the program with the verb and its arguments, as `bin/task work` takes them, and shows the program's error on the item when it fails. Without `actions=` the block is read-only: ask about an item in an answer block next to it.

### `cards`

````
```cards path=../state/work title="Running"
```
````

Shows each active and review item of a timeline directory as a row: its title, its state, its tag, its `usage:` cost when it has one, and the headline of its task's tab (see Headline below). An item with `task: <repo>/<handle>` finds the tab named `<repo> <handle>`, and its title links there while the tab's session runs. The page re-reads the directory whenever it changes. Use it on a board that watches several running tasks, often in its own view next to a timeline. It takes `actions=` as a timeline does, and offers the same changes on each active card, except moving.

## Display blocks

They have no answer and need no `id`. Ask about one in an answer block next to it.

### `mermaid`

````
```mermaid title="Answer loop"
flowchart LR
  ask[board ask] --> page[Page] --> wait[board wait]
```
````

The body is Mermaid source, written as Mermaid expects, not as `key: value` lines. The fence line takes an optional `title=`.

Draw one when the point is a shape the reader would otherwise rebuild from prose: a flow with branches, a sequence between parties, dependencies, or states. Keep it to the nodes the decision turns on. Do not draw a list, a single step, or a diagram that repeats the prose next to it. `board ask` parses the diagram with the page's Mermaid and reports a syntax error at its line. Quote node labels that contain brackets or parentheses.

### `html`

````
```html title="Settings card, after"
<style>.card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 16px; }</style>
<div class="card"><h3>Notifications</h3><label><input type="checkbox" checked> Daily digest</label></div>
```
````

The body is raw HTML, rendered in a sandboxed frame sized to its content. The fence line takes an optional `title=`.

To keep a mockup in its own file, write `path=` on the fence line and leave the body empty:

````
```html path=mockups/settings.html title="Settings card, after"
```
````

The path resolves from the board file's directory. The page re-reads the file whenever it changes and redraws the frame, so edit the file instead of rewriting the board. `board ask` refuses a `path` that does not exist, an empty file, a file that loads from the network, and a block with both a body and `path=`. If you later edit the file so it is missing, empty, or loads from the network, the page shows that message in place of the mockup until you fix it.

Use one only when the decision turns on how something looks: a layout, a component state, or a before and after. Everything else has a block: options go in `decision`, a sequence in `mermaid`, code in `file` or `diff`, and prose in markdown. A mockup costs many more tokens than the blocks, so keep it to the part the decision is about, not a whole page.

The frame loads nothing from the network, whether the markup is in the body or the file, so inline the CSS, scripts, and images (`data:` URLs). `board ask` refuses any `src`, `srcset`, `href`, `url()`, or `@import` that points at the network. Scripts run, but cannot reach the page. The page's tokens from `tokens.css` are loaded, so `var(--surface)`, `var(--ink)`, `var(--primary)`, `var(--border)`, `var(--font-sans)` (Inter), `var(--font-mono)` (JetBrains Mono), and the rest follow the user's light or dark theme. Do not size anything with `vh`: the frame grows to fit its content, up to 2400px, and scrolls past that.

### `view`

````
```view name="Tasks"
```
````

Splits one board into views, which the page shows as inner tabs. A view runs from its marker to the next one. Whatever comes before the first marker shows on every view. Each `name=` must be unique in the file. A view's tab counts the blocks in it that wait on the user. Use views when one file serves several readings of the same work, such as a timeline and a set of task cards. A board without markers has no inner tabs.

### `evidence`

````
```evidence kind=measured source="pnpm test, 2026-11-30"
claim: All 16 tests pass.
```
````

`kind=` is one of `measured`, `cited`, `inferred`, or `guess`, and `source=` is optional. On an answer block, write it inline as `evidence: <kind>, <source>`.

## Messages

The user can type a message at the foot of your board's tab. `board wait` prints it as `<id> board.md message: <text>`, with no block. Act on it, usually by changing the board. Reply only when the user needs an answer, with a block that names the message:

### `reply`

````
```reply to=5a33c3
replies:
  - Added the rollback step to the plan above.
```
````

`to:` is the message id. The page shows the replies on that message's row and draws nothing in place. Then `board ack` the message as you would an answer, in the same call as your other acks. A message has no block, so `board ack` drops its `--outcome`: what you tell the user about a message goes in a `reply`.

## Headline

A board can say in one line what its session is doing now. The page shows it beside the board's title and under the board's name in the list of boards. Set it with `board headline <file.md> "<text>"`, which writes it into frontmatter at the top of the file and adds the frontmatter if the file has none:

```
---
headline: Writing slice 2; waiting on you for the headline format
---
```

Change it when your work moves on, such as when you start a slice, wait on the user, or open a PR. It never reopens a block. `headline` is the only frontmatter key.

## Other commands

`board status` lists your boards and each block's state: open, queued, sent, applied, or changed. `board end` removes your tabs from the page when you finish.
