import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { checkFile } from "../src/format/check.ts";
import type { ViewSegment } from "../src/protocol.ts";
import { buildView, tabTaken } from "../src/view.ts";
import type { AddressInfo } from "node:net";
import { serve } from "../src/server/index.ts";
import { codeVersion } from "../src/version.ts";
import { ack, boardId, dismissBoard, readAnswers, readQueue, registerBoard, sendQueued, setQueued, listBoards, endSession } from "../src/store.ts";

const fence = "```";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "board-test-"));
  process.env.BOARD_HOME = join(dir, "state");
});

const blockSeg = (id: string) => {
  const segs = buildView().tabs.flatMap((t) => t.segments);
  return segs.find((s) => s.kind === "block" && s.block.id === id) as Extract<ViewSegment, { kind: "block" }>;
};

describe("cards", () => {
  it("keeps only active and review items, and the view carries each board's headline", () => {
    for (const [state, file, text] of [
      ["done", "a.md", "# A\n\n- done: 2026-12-02 10:00\n"],
      ["review", "b.md", "# B\n\n- task: board/b\n"],
      ["active", "c.md", "# C\n\n- task: board/c\n"],
      ["queued", "010-d.md", "# D\n"],
    ]) {
      execFileSync("mkdir", ["-p", join(dir, "work", state)]);
      writeFileSync(join(dir, "work", state, file), text);
    }
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}cards path=work id=running\n${fence}\n`);
    writeFileSync(join(dir, "c.md"), "---\nheadline: Writing the cards\n---\n# C\n");
    registerBoard(board, "s1", dir);
    registerBoard(join(dir, "c.md"), "s2", dir, undefined, "board c");
    const seg = blockSeg("running");
    expect(seg.timeline?.ok && seg.timeline.items.map((i) => [i.id, i.tab])).toEqual([["b", "board b"], ["c", "board c"]]);
    expect(buildView().tabs.find((t) => t.name === "board c")?.headline).toBe("Writing the cards");
  });
});

describe("check", () => {
  it("reports broken pointers but accepts good ones", async () => {
    writeFileSync(join(dir, "real.txt"), "one\ntwo\nthree\n");
    const board = join(dir, "board.md");
    writeFileSync(board, [`${fence}file path=real.txt lines=2-3`, fence, `${fence}file path=nope.txt`, fence, `${fence}diff range=main`, fence].join("\n"));
    const messages = (await checkFile(board)).issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages).toEqual([expect.stringMatching(/^3: no such file/), expect.stringMatching(/^5: not a git repository/)]);
  });

  it("resolves a diff in a git repo and rejects a bad range", async () => {
    const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
    writeFileSync(join(dir, "a.txt"), "b\n");
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}diff\n${fence}\n${fence}diff range=no-such-ref\n${fence}\n`);
    const issues = (await checkFile(board)).issues;
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toMatch(/git diff no-such-ref failed/);
  });
});

describe("html path= check", () => {
  it("refuses a missing, empty, or network-loading file and accepts a good one", async () => {
    writeFileSync(join(dir, "ok.html"), "<p>ok</p>\n");
    writeFileSync(join(dir, "empty.html"), "  \n");
    writeFileSync(join(dir, "cdn.html"), '<script src="https://cdn.tailwindcss.com"></script>');
    const board = join(dir, "board.md");
    writeFileSync(board, ["ok", "nope", "empty", "cdn"].map((f) => `${fence}html path=${f}.html\n${fence}`).join("\n"));
    const messages = (await checkFile(board)).issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages).toEqual([
      expect.stringMatching(/^3: no such file: .*nope\.html/),
      expect.stringMatching(/^5: .*empty\.html is empty/),
      expect.stringMatching(/^7: .*cdn\.html loads `<script src="https:\/\/cdn\.tailwindcss\.com` from the network/),
    ]);
  });
});

describe("answer loop", () => {
  it("goes open → queued → sent → applied, and reopens when the block changes", () => {
    const board = join(dir, "board.md");
    const write = (q: string) => writeFileSync(board, `# B\n\n${fence}decision id=d\nquestion: ${q}\noptions:\n  - a: A\n  - b: B\n${fence}\n`);
    write("Pick one?");
    const entry = registerBoard(board, "s1", dir);

    expect(blockSeg("d").state).toBe("open");
    setQueued({ board: entry.id, block: "d", value: "a", note: "because", hash: blockSeg("d").block.hash, queuedAt: "" });
    expect(blockSeg("d").state).toBe("queued");

    const sent = sendQueued(listBoards(), new Map([[`${entry.id}/d`, "decision"]]));
    expect(sent).toHaveLength(1);
    expect(readAnswers("s1")).toMatchObject([{ block: "d", value: "a", note: "because", type: "decision", session: "s1" }]);
    expect(blockSeg("d").state).toBe("sent");

    ack([sent[0].id]);
    expect(blockSeg("d").state).toBe("applied");

    write("Pick one, reworded?");
    const seg = blockSeg("d");
    expect(seg.state).toBe("changed");
    expect(seg.answer?.value).toBe("a");
  });

  it("keeps a reply from reopening an answered block", () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}question id=q\nquestion: Why?\n${fence}\n`);
    const entry = registerBoard(board, "s1", dir);
    setQueued({ board: entry.id, block: "q", value: "x", hash: blockSeg("q").block.hash, queuedAt: "" });
    sendQueued(listBoards(), new Map());
    writeFileSync(board, `${fence}question id=q\nquestion: Why?\nreplies:\n  - Got it\n${fence}\n`);
    expect(blockSeg("q").state).toBe("sent");
  });

  it("queues and sends a skipped question as an empty answer, not an unqueue", async () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}question id=q\nquestion: Anything else?\n${fence}\n`);
    const entry = registerBoard(board, "s1", dir);
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", body: JSON.stringify(body) });
    try {
      await post("/api/queue", { board: entry.id, block: "q", value: "", hash: blockSeg("q").block.hash });
      expect(Object.values(readQueue())).toMatchObject([{ block: "q", value: "" }]);
      expect(blockSeg("q").state).toBe("queued");
      await post("/api/send", {});
      expect(readAnswers("s1")).toMatchObject([{ block: "q", type: "question", value: "" }]);
      expect(blockSeg("q").state).toBe("sent");
    } finally {
      server.close();
    }
  });

  it("sends a skipped decision as an empty answer that board wait prints as (no answer)", async () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}decision id=d\nquestion: Pick one?\noptions:\n  - a: A\n  - b: B\n${fence}\n`);
    const entry = registerBoard(board, "s1", dir);
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", body: JSON.stringify(body) });
    try {
      await post("/api/queue", { board: entry.id, block: "d", value: "", note: "not yet", hash: blockSeg("d").block.hash });
      expect(blockSeg("d").state).toBe("queued");
      await post("/api/send", {});
      expect(readAnswers("s1")).toMatchObject([{ block: "d", type: "decision", value: "", note: "not yet" }]);
      expect(blockSeg("d").state).toBe("sent");
    } finally {
      server.close();
    }
    const out = execFileSync("node", ["--no-warnings", join(import.meta.dirname, "../src/cli.ts"), "wait", "--session", "s1", "--timeout", "1s"], { encoding: "utf8" });
    expect(out).toMatch(/board\.md#d decision: \(no answer\) \(note: not yet\)\n/);
  });

  it("passes a mermaid block through the view with no answer state, and serves the renderer", async () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}mermaid\ngraph TD\n  a --> b\n${fence}\n${fence}question id=q\nquestion: Q?\n${fence}\n`);
    registerBoard(board, "s1", dir);
    const view = buildView();
    const [bd] = view.tabs;
    expect(bd.segments[0]).toMatchObject({ kind: "block", block: { type: "mermaid", source: "graph TD\n  a --> b" } });
    expect(bd.segments[0]).not.toHaveProperty("state");
    expect(bd.counts.open).toBe(1);

    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(base + "/vendor/mermaid.min.js");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/javascript");
      expect(await res.text()).toContain("mermaid");
      const again = await fetch(base + "/vendor/mermaid.min.js", { headers: { "if-none-match": res.headers.get("etag")! } });
      expect(again.status).toBe(304);
    } finally {
      server.close();
    }
  });

  it("serves the bundled fonts and their stylesheet, with every font it names", async () => {
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(base + "/vendor/fonts.css");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/css");
      const css = await res.text();
      expect(css).toMatch(/SIL Open Font License/);
      expect(css).toMatch(/The Inter Project Authors/);
      expect(css).toMatch(/The JetBrains Mono Project Authors/);
      expect(css).toContain("font-family: 'Inter Variable'");
      expect(css).toContain("font-family: 'JetBrains Mono Variable'");
      expect(css).toMatch(/font-style: italic/);
      expect(css).not.toContain("./files/");
      const urls = [...css.matchAll(/url\((\/vendor\/fonts\/[\w.-]+\.woff2)\)/g)].map((m) => m[1]);
      expect(urls).toContain("/vendor/fonts/inter-latin-wght-normal.woff2");
      expect(urls).toContain("/vendor/fonts/jetbrains-mono-latin-wght-normal.woff2");
      for (const u of urls) {
        const font = await fetch(base + u);
        expect(font.status, u).toBe(200);
        expect(font.headers.get("content-type")).toBe("font/woff2");
        // Sandboxed frames have an opaque origin, so their font loads are cross-origin.
        expect(font.headers.get("access-control-allow-origin")).toBe("*");
        expect(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString()).toBe("wOF2");
      }
      for (const bad of ["/vendor/fonts/nope.woff2", "/vendor/fonts/..%2Fpackage.json", "/vendor/fonts/LICENSE"])
        expect((await fetch(base + bad)).status, bad).toBe(404);
    } finally {
      server.close();
    }
  });

  it("answers 404 for a missing static file and keeps names inside web/", async () => {
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (const ok of ["/", "/app.js", "/style.css"]) expect((await fetch(base + ok)).status, ok).toBe(200);
      for (const missing of ["/favicon.ico", "/nope.css", "/..%2Fpackage.json", "/%2e%2e/package.json"])
        expect((await fetch(base + missing)).status, missing).toBe(404);
    } finally {
      server.close();
    }
  });

  it("makes the browser revalidate every static file, and answers a matching etag with 304", async () => {
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (const path of ["/", "/app.js", "/style.css", "/vendor/mermaid.min.js", "/vendor/fonts.css", "/vendor/fonts/inter-latin-wght-normal.woff2"]) {
        const res = await fetch(base + path);
        expect(res.headers.get("cache-control"), path).toBe("no-cache");
        const tag = res.headers.get("etag");
        expect(tag, path).toBeTruthy();
        const again = await fetch(base + path, { headers: { "if-none-match": tag! } });
        expect(again.status, path).toBe(304);
        expect(again.headers.get("cache-control"), path).toBe("no-cache");
      }
    } finally {
      server.close();
    }
  });

  it("names the server's code version first on the event stream, so a page can tell it reconnected to new code", async () => {
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ac = new AbortController();
    try {
      const res = await fetch(base + "/api/events", { signal: ac.signal });
      const reader = res.body!.getReader();
      let text = "";
      while (!text.includes("\n\n")) text += new TextDecoder().decode((await reader.read()).value);
      expect(text.split("\n\n")[0]).toBe(`event: version\ndata: ${codeVersion()}`);
    } finally {
      ac.abort();
      server.close();
    }
  });

  it("drops a dismissed board's queued answers and keeps other boards' answers", async () => {
    const a = join(dir, "a.md");
    const b = join(dir, "b.md");
    for (const f of [a, b]) writeFileSync(f, `${fence}question id=q\nquestion: Q?\n${fence}\n`);
    const ea = registerBoard(a, "s1", dir);
    const eb = registerBoard(b, "s1", dir);
    for (const e of [ea, eb]) setQueued({ board: e.id, block: "q", value: "x", hash: "h", queuedAt: "" });

    expect(dismissBoard(ea.id)).toBe(true);
    expect(listBoards().map((e) => e.id)).toEqual([eb.id]);
    expect(Object.values(readQueue()).map((q) => q.board)).toEqual([eb.id]);
    expect(buildView().queued).toBe(1);
    expect(dismissBoard(ea.id)).toBe(false);

    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(base + "/api/dismiss", { method: "POST", body: JSON.stringify({ board: eb.id }) });
      expect(await res.json()).toEqual({ ok: true, dismissed: true });
      expect(listBoards()).toEqual([]);
      expect(readQueue()).toEqual({});
    } finally {
      server.close();
    }
  });

  it("passes an html block through the view with no answer state", () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}html title=Mockup\n<p>Hi</p>\n${fence}\n${fence}question id=q\nquestion: Q?\n${fence}\n`);
    registerBoard(board, "s1", dir);
    const [bd] = buildView().tabs;
    expect(bd.issues).toEqual([]);
    expect(bd.segments[0]).toMatchObject({ kind: "block", block: { type: "html", title: "Mockup", html: "<p>Hi</p>" } });
    expect(bd.segments[0]).not.toHaveProperty("state");
    expect(bd.counts.open).toBe(1);
  });

  it("reads an html block's path= file on every view build, and a change to it reopens no answer", () => {
    const board = join(dir, "board.md");
    writeFileSync(join(dir, "card.html"), "<p>One</p>");
    writeFileSync(board, `${fence}html path=card.html\n${fence}\n${fence}question id=q\nquestion: Q?\n${fence}\n`);
    registerBoard(board, "s1", dir);
    const html = () => buildView().tabs[0].segments[0] as Extract<ViewSegment, { kind: "block" }>;
    const first = html();
    expect(first.block).toMatchObject({ type: "html", path: "card.html", html: "<p>One</p>" });
    setQueued({ board: buildView().tabs[0].id, block: "q", value: "yes", hash: blockSeg("q").block.hash, queuedAt: "" });
    sendQueued(listBoards(), new Map());

    writeFileSync(join(dir, "card.html"), "<p>Two</p>");
    const second = html();
    expect(second.block).toMatchObject({ html: "<p>Two</p>" });
    expect(second.block.hash).not.toBe(first.block.hash);
    expect(blockSeg("q").state).toBe("sent");

    writeFileSync(board, `${fence}html path=gone.html\n${fence}\n`);
    expect(html()).toMatchObject({ block: { html: "" }, error: expect.stringMatching(/no such file: .*gone\.html/) });
  });

  it("shows an error in place of the frame when a path= file is edited to load from the network", () => {
    const board = join(dir, "board.md");
    writeFileSync(join(dir, "card.html"), "<p>One</p>");
    writeFileSync(board, `${fence}html path=card.html\n${fence}\n`);
    registerBoard(board, "s1", dir);
    const html = () => buildView().tabs[0].segments[0] as Extract<ViewSegment, { kind: "block" }>;
    expect(html().error).toBeUndefined();

    writeFileSync(join(dir, "card.html"), `<link rel="stylesheet" href="https://cdn.example/x.css"><p>One</p>`);
    expect(html()).toMatchObject({
      block: { html: "" },
      error: "card.html loads `<link rel=\"stylesheet\" href=\"https://cdn.example/x.css` from the network, which the page blocks; inline the CSS, scripts, and images (data: URLs)",
    });

    writeFileSync(join(dir, "card.html"), "<p>Fixed</p>");
    expect(html()).toMatchObject({ block: { html: "<p>Fixed</p>" } });
    expect(html().error).toBeUndefined();
  });

  it("marks a tab ended with its session", () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}question id=q\nquestion: Why?\n${fence}\n`);
    registerBoard(board, "s1", dir);
    registerBoard(join(dir, "other.md"), "s2", dir, 999_999_999);
    endSession("s1");
    const v = buildView();
    expect(v.tabs.map((t) => [t.session, t.ended])).toEqual([
      ["s1", true],
      ["s2", true],
    ]);
    expect(v.tabs[1].missing).toBe(true);
  });
});

describe("tabs", () => {
  const q = (title: string) => `# ${title}\n\n${fence}question id=q\nquestion: Why?\n${fence}\n`;

  it("names a tab by --tab, or by the board's title, and counts what waits on the user", () => {
    writeFileSync(join(dir, "a.md"), q("Alpha"));
    writeFileSync(join(dir, "b.md"), q("Beta"));
    registerBoard(join(dir, "a.md"), "s1", dir, undefined, "repo task");
    registerBoard(join(dir, "b.md"), "s1", dir);
    expect(buildView().tabs.map((t) => [t.name, t.open])).toEqual([
      ["repo task", 1],
      ["Beta", 1],
    ]);
  });

  it("keeps a re-posted file's tab in place and moves it to the new session", () => {
    writeFileSync(join(dir, "a.md"), q("A"));
    writeFileSync(join(dir, "b.md"), q("B"));
    registerBoard(join(dir, "a.md"), "s1", dir, undefined, "a");
    registerBoard(join(dir, "b.md"), "s1", dir, undefined, "b");
    registerBoard(join(dir, "a.md"), "s2", dir, undefined, "a");
    expect(buildView().tabs.map((t) => [t.name, t.session])).toEqual([
      ["a", "s2"],
      ["b", "s1"],
    ]);
  });

  it("keeps a re-posted file's tab name when the re-post gives none", () => {
    writeFileSync(join(dir, "a.md"), q("Alpha"));
    registerBoard(join(dir, "a.md"), "s1", dir, undefined, "mail");
    registerBoard(join(dir, "a.md"), "s2", dir);
    expect(buildView().tabs.map((t) => t.name)).toEqual(["mail"]);
    registerBoard(join(dir, "a.md"), "s3", dir, undefined, "inbox");
    expect(buildView().tabs.map((t) => t.name)).toEqual(["inbox"]);
  });

  it("finds a tab name another live file holds, and frees it once that session ends", () => {
    writeFileSync(join(dir, "a.md"), q("A"));
    const a = registerBoard(join(dir, "a.md"), "s1", dir, undefined, "t");
    const b = boardId(join(dir, "b.md"));
    expect(tabTaken("t", b)?.file).toBe(a.file);
    expect(tabTaken("t", a.id)).toBeUndefined();
    expect(tabTaken("other", b)).toBeUndefined();
    endSession("s1");
    expect(tabTaken("t", b)).toBeUndefined();
  });

  it("holds an answer queued on an ended tab until a session re-posts the board", async () => {
    writeFileSync(join(dir, "a.md"), q("A"));
    const entry = registerBoard(join(dir, "a.md"), "s1", dir);
    setQueued({ board: entry.id, block: "q", value: "x", hash: blockSeg("q").block.hash, queuedAt: "" });
    endSession("s1");
    expect(buildView().queued).toBe(0);
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const send = () => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/send`, { method: "POST", body: "{}" });
    try {
      await send();
      expect(Object.keys(readQueue())).toHaveLength(1);
      expect(readAnswers("s1")).toEqual([]);

      registerBoard(join(dir, "a.md"), "s2", dir);
      expect(buildView().queued).toBe(1);
      await send();
      expect(readAnswers("s2")).toMatchObject([{ block: "q", value: "x" }]);
      expect(readQueue()).toEqual({});
    } finally {
      server.close();
    }
  });

  it("sends a message at once, prints it from board wait, and shows the agent's reply and ack on its row", async () => {
    writeFileSync(join(dir, "a.md"), q("A"));
    const entry = registerBoard(join(dir, "a.md"), "s1", dir);
    const server = serve(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (body: unknown) => fetch(base + "/api/message", { method: "POST", body: JSON.stringify(body) });
    let id: string;
    try {
      expect((await post({ board: entry.id, text: "  " })).status).toBe(400);
      const r = await post({ board: entry.id, text: "Add a test for X" });
      id = ((await r.json()) as { id: string }).id;
      expect(readQueue()).toEqual({});
      endSession("s1");
      expect((await post({ board: entry.id, text: "late" })).status).toBe(409);
    } finally {
      server.close();
    }
    const out = execFileSync("node", ["--no-warnings", join(import.meta.dirname, "../src/cli.ts"), "wait", "--session", "s1", "--timeout", "1s"], { encoding: "utf8" });
    expect(out).toContain(`${id} a.md message: Add a test for X`);

    writeFileSync(join(dir, "a.md"), `${q("A")}\n${fence}reply to=${id}\nreplies:\n  - Added\n${fence}\n`);
    ack([id]);
    const [t] = buildView().tabs;
    expect(t.messages).toEqual([expect.objectContaining({ id, text: "Add a test for X", acked: true, replies: ["Added"] })]);
    expect(t.counts.open).toBe(1);
  });
});
