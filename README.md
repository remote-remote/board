# board

A throwaway prototype of a decision board. Agent sessions post markdown boards with typed fenced blocks, a fixed renderer draws them at `http://127.0.0.1:4477`, the user answers, and `board wait` hands each answer back to the session that asked. The agent writes no HTML outside an `html` mockup block. `skills/board/SKILL.md` is everything an agent needs to know. The repo is also a Claude Code plugin and its own local marketplace: `bin/` goes on PATH and the skill loads.

```sh
pnpm install
bin/board ask board.md     # check, register, start or restart the server if needed
bin/board wait             # run in the background; exits with answers
bin/board ack <id>...
pnpm test && pnpm typecheck
```

- `src/blocks.ts` scans markdown for known fences and parses each block body as `key: value` and `- item` lines, except a `mermaid` or `html` body, which stays raw source.
- `src/timeline.ts` reads a `timeline` block's directory of item files. `src/model.ts` reads it on every view build, so the server's poll keeps the rail current without a file watcher.
- `src/check.ts` adds pointer and timeline checks, refuses raw HTML in prose, and parses each `mermaid` block with `src/mermaid.ts`. `board ask` refuses a board with any issue.
- `src/prose.ts` renders prose with its own `marked` instance, which escapes raw HTML, so a stray tag shows as text instead of reaching the page. The page inserts prose with `innerHTML`, where a `<style>` or an unclosed tag would affect every board. Code spans, fenced code, and links render as usual.
- `src/mermaid.ts` runs the `mermaid` package's own `parse` in Node, the same version the page draws with, so a syntax error is caught before the page shows an error box. Some diagram types pass labels through DOMPurify, which has no window in Node, so it gives DOMPurify a no-op sanitizer. `dompurify` is a direct dependency at Mermaid's version, so pnpm links the same copy Mermaid imports. A sequence diagram `box` asks `window.CSS` whether its first word is a color, so a `window` that answers only that exists while a diagram parses. It loads Mermaid only when a board has a diagram, which costs about 100 ms, and maps Mermaid's error line back to the board file past front matter and `%%` comments.
- `src/model.ts` builds the page's view: each answer block's state is derived from the queue, the answers file, the acks, and the block's hash.
- `src/server.ts` polls every 500 ms, pushes the whole view over SSE when it changes, and takes queue, send, and dismiss requests.
- `src/version.ts` hashes the code a server runs: `src/*.ts`, the page files in `web/`, and the installed `node_modules/.pnpm/lock.yaml`. The server reports the hash and its checkout on `/api/ping`. When `board ask` finds a server from its own checkout with a different hash, it stops that server's pid and starts a new one, so a merge, an uncommitted edit, or a `pnpm install` takes effect on the next `ask`. A server from another checkout is left running with a warning. A merge that changes dependencies still needs `pnpm install` by hand. The page reconnects on its own, and the event stream names the server's version first: when it differs from the version the page loaded with, the page reloads, so an open tab picks up new code after the next `ask`. `web/` is read from disk on every request, and every static file is served with `Cache-Control: no-cache` and an ETag, so a fresh load always revalidates and gets the current file.
- `web/` is the fixed renderer. It draws `mermaid` blocks with the Mermaid browser build, which the server serves from `node_modules` at `/vendor/mermaid.min.js`, and loads it only when a board has a diagram. The page's fonts, Inter and JetBrains Mono, come from the `@fontsource-variable` packages: the server joins their stylesheets into `/vendor/fonts.css` and serves the font files under `/vendor/fonts/`, so the page works offline. Both fonts are under the SIL Open Font License 1.1, whose text ships in each package's `LICENSE`. It renders each `html` block in a sandboxed `srcdoc` frame with a CSP that blocks the network except the bundled fonts, the page's fonts and tokens inlined, and a script that reports the content height. Frames are kept across re-renders, so a mockup does not reload when the page updates.

State lives in `${XDG_STATE_HOME:-~/.local/state}/board` (`BOARD_HOME` overrides it). The session is `--session`, `BOARD_SESSION`, or `CLAUDE_CODE_SESSION_ID`. A session counts as ended after `board end`, or when the `CLAUDE_PID` recorded at `ask` time is no longer running.
