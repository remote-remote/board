# inbox

A throwaway prototype of a decision inbox. Agent sessions post markdown boards with typed fenced blocks, a fixed renderer draws them at `http://127.0.0.1:4477`, the user answers, and `inbox wait` hands each answer back to the session that asked. The agent writes no HTML. `skills/inbox/SKILL.md` is everything an agent needs to know. The repo is also a Claude Code plugin and its own local marketplace: `bin/` goes on PATH and the skill loads.

```sh
pnpm install
bin/inbox ask board.md     # check, register, start the server if needed
bin/inbox wait             # run in the background; exits with answers
bin/inbox ack <id>...
pnpm test && pnpm typecheck
```

- `src/blocks.ts` scans markdown for known fences and parses each block body as YAML.
- `src/check.ts` adds pointer checks. `inbox ask` refuses a board with any issue.
- `src/model.ts` builds the page's view: each answer block's state is derived from the queue, the answers file, the acks, and the block's hash.
- `src/server.ts` polls every 500 ms, pushes the whole view over SSE when it changes, and takes queue, send, and dismiss requests.
- `web/` is the fixed renderer.

State lives in `${XDG_STATE_HOME:-~/.local/state}/inbox` (`INBOX_HOME` overrides it). The session is `--session`, `INBOX_SESSION`, or `CLAUDE_CODE_SESSION_ID`. A session counts as ended after `inbox end`, or when the `CLAUDE_PID` recorded at `ask` time is no longer running.
