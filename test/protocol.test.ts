import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROUTES, type View, type ViewSegment } from "../src/protocol.ts";
import { serve } from "../src/server/index.ts";
import { webFile } from "../src/server/static.ts";
import { endSession, registerBoard } from "../src/store.ts";
import { buildView } from "../src/view.ts";

const fence = "```";
let dir: string;
let server: ReturnType<typeof serve>;
let base: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "board-protocol-"));
  process.env.BOARD_HOME = join(dir, "state");
  server = serve(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
});

const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", body: JSON.stringify(body) });
const state = async () => (await (await fetch(base + ROUTES.state)).json()) as View;

function question(name = "board.md", session = "s1") {
  const file = join(dir, name);
  writeFileSync(file, `# ${name}\n\n${fence}question id=q\nquestion: Why?\n${fence}\n`);
  return registerBoard(file, session, dir);
}

/** Reads the event stream until it has `count` events, and returns each event's lines. */
async function events(count: number): Promise<string[]> {
  const ac = new AbortController();
  try {
    const reader = (await fetch(base + ROUTES.events, { signal: ac.signal })).body!.getReader();
    let text = "";
    while (text.split("\n\n").length <= count) text += new TextDecoder().decode((await reader.read()).value);
    return text.split("\n\n").slice(0, count);
  } finally {
    ac.abort();
  }
}

describe("routes", () => {
  it("serves every route the protocol names, and nothing else under /api", async () => {
    const entry = question();
    const requests: Record<keyof typeof ROUTES, () => Promise<Response>> = {
      ping: () => fetch(base + ROUTES.ping),
      state: () => fetch(base + ROUTES.state),
      events: () => fetch(base + ROUTES.events, { signal: AbortSignal.timeout(200) }),
      queue: () => post(ROUTES.queue, { board: entry.id, block: "q", value: "x", hash: "h" }),
      send: () => post(ROUTES.send, {}),
      message: () => post(ROUTES.message, { board: entry.id, text: "hello" }),
      dismiss: () => post(ROUTES.dismiss, { board: entry.id }),
    };
    for (const [name, request] of Object.entries(requests)) expect((await request()).status, name).toBe(200);
    expect((await fetch(base + "/api/nope")).status).toBe(404);
    expect((await post(ROUTES.state, {})).status).toBe(404);
  });

  it("answers ping with the pid, the code version, and the checkout", async () => {
    expect(await (await fetch(base + ROUTES.ping)).json()).toEqual({ board: true, pid: process.pid, version: expect.stringMatching(/^[0-9a-f]{12}$/), root: join(import.meta.dirname, "..") });
  });

  it("refuses a message with no text, to no board, or to an ended tab", async () => {
    const entry = question();
    expect((await post(ROUTES.message, { board: entry.id, text: "  " })).status).toBe(400);
    expect((await post(ROUTES.message, { board: "nope", text: "hi" })).status).toBe(400);
    endSession("s1");
    expect((await post(ROUTES.message, { board: entry.id, text: "hi" })).status).toBe(409);
  });
});

describe("static files", () => {
  it("serves the page from web/, and answers 404 for a path through a file", async () => {
    expect((await fetch(base + "/")).status).toBe(200);
    expect((await fetch(base + "/app.js")).status).toBe(200);
    const nested = await fetch(base + "/blocks/index.js");
    expect([nested.status, nested.headers.get("content-type")]).toEqual([200, "text/javascript"]);
    expect((await fetch(base + "/blocks")).status).toBe(404);
    expect((await fetch(base + "/app.js/x")).status).toBe(404);
    expect((await fetch(base + "/missing.js")).status).toBe(404);
  });

  it("names files in web/ and directories under it, and nothing with a segment that starts with a dot", () => {
    expect(webFile("/")).toBe("index.html");
    expect(webFile("/app.js")).toBe("app.js");
    expect(webFile("/page/blocks/timeline.js")).toBe("page/blocks/timeline.js");
    for (const path of ["/.env", "/a/.hidden", "/a/../b", "/..", "/a//b", "/a/", "/a b"]) expect(webFile(path)).toBeUndefined();
  });
});

describe("the view the server sends", () => {
  it("gives a page that connects the current view, though nothing polled while no page was open", async () => {
    await new Promise((r) => setTimeout(r, 50));
    const entry = question();
    const [version, first] = await events(2);
    expect(version).toMatch(/^event: version\ndata: /);
    expect((JSON.parse(first.replace(/^data: /, "")) as View).tabs.map((t) => t.id)).toEqual([entry.id]);
  });

  it("sends an ended tab without its content, and a live tab whole", async () => {
    const live = question("live.md", "s1");
    const gone = question("gone.md", "s2");
    endSession("s2");
    const view = await state();
    expect(view.tabs.map((t) => [t.id, t.ended, t.segments.length, t.open])).toEqual([
      [live.id, false, 2, 1],
      [gone.id, true, 0, 0],
    ]);
    // The CLI's `board status` still reads an ended tab whole.
    expect(buildView().tabs[1].segments).toHaveLength(2);
  });

  it("keeps a tab's place and name when its session ends", async () => {
    const entry = registerBoard(join(dir, "a.md"), "s1", dir, undefined, "Task A");
    endSession("s1");
    expect((await state()).tabs).toMatchObject([{ id: entry.id, name: "Task A", ended: true, counts: { open: 0, queued: 0, sent: 0, applied: 0, changed: 0 } }]);
  });
});

describe("a diff", () => {
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  const diffText = (view: View) => {
    const seg = view.tabs[0].segments.find((s) => s.kind === "block") as Extract<ViewSegment, { kind: "block" }>;
    return seg.pointer?.ok ? seg.pointer.text : seg.pointer?.error;
  };

  beforeEach(() => {
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "one\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
    writeFileSync(join(dir, "board.md"), `${fence}diff paths=a.txt\n${fence}\n`);
    registerBoard(join(dir, "board.md"), "s1", dir);
  });

  it("is read again on every build by default, as the CLI needs", () => {
    writeFileSync(join(dir, "a.txt"), "two\n");
    expect(diffText(buildView())).toContain("+two");
    writeFileSync(join(dir, "a.txt"), "three\n");
    expect(diffText(buildView())).toContain("+three");
  });

  it("is reused while it is younger than the age the server allows, then read again", async () => {
    writeFileSync(join(dir, "a.txt"), "two\n");
    expect(diffText(buildView({ maxAgeMs: 150 }))).toContain("+two");
    writeFileSync(join(dir, "a.txt"), "three\n");
    expect(diffText(buildView({ maxAgeMs: 150 }))).toContain("+two");
    await new Promise((r) => setTimeout(r, 200));
    expect(diffText(buildView({ maxAgeMs: 150 }))).toContain("+three");
  });

  it("names a missing repository, and a bad range in a real one", () => {
    writeFileSync(join(dir, "board.md"), `${fence}diff range=no-such-ref\n${fence}\n`);
    expect(diffText(buildView())).toMatch(/^git diff no-such-ref failed: /);
    writeFileSync(join(dir, "board.md"), `${fence}diff repo=${tmpdir()}/board-no-repo-${process.pid}\n${fence}\n`);
    expect(diffText(buildView())).toMatch(/^not a git repository: .*\(set repo: on the block\)$/);
  });

  it("names a missing repository for two identical paths, which git alone would compare as files", () => {
    const outside = mkdtempSync(join(tmpdir(), "board-no-repo-"));
    for (const name of ["a.txt", "b.txt"]) writeFileSync(join(outside, name), "same\n");
    writeFileSync(join(dir, "board.md"), `${fence}diff repo=${outside} paths="a.txt b.txt"\n${fence}\n`);
    expect(diffText(buildView())).toMatch(/^not a git repository: /);
  });

  it("shows an unchanged working tree as an empty diff", () => {
    expect(diffText(buildView())).toBe("");
  });
});
