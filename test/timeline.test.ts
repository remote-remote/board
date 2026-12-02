import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { parseBoard } from "../src/blocks.ts";
import { checkBoard } from "../src/check.ts";
import { buildView } from "../src/model.ts";
import { registerBoard } from "../src/store.ts";
import { parseItem, readTimeline } from "../src/timeline.ts";

const fence = "```";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "board-timeline-"));
  process.env.BOARD_HOME = join(dir, "state");
});

const item = (state: string, name: string, text: string) => {
  mkdirSync(join(dir, state), { recursive: true });
  writeFileSync(join(dir, state, name), text);
};

describe("timeline block", () => {
  it("takes path and title from the fence line", () => {
    const board = parseBoard(`${fence}timeline path=../work title="Work"\n${fence}`);
    expect(board.issues).toEqual([]);
    expect(board.segments[0]).toMatchObject({ kind: "block", block: { type: "timeline", path: "../work", title: "Work" } });
  });

  it("needs a path", () => {
    expect(parseBoard(`${fence}timeline\n${fence}`).issues.map((i) => i.message)).toEqual(["`timeline` needs `path`"]);
  });

  it("reports a missing directory at check time", async () => {
    const issues = (await checkBoard(`${fence}timeline path=nope\n${fence}`, join(dir, "board.md"))).issues;
    expect(issues.map((i) => i.message)).toEqual([expect.stringMatching(/^no such directory: .*nope$/)]);
  });
});

describe("parseItem", () => {
  it("reads the title, the header lines, and the note", () => {
    const text = [
      "# Ship the thing: part 2",
      "",
      "- owner: user",
      "- repo: board",
      "- added: 2026-12-01 23:36",
      "",
      "First paragraph.",
      "- owner: not a header once the note starts",
      "",
      "2026-12-02: Second paragraph.",
      "",
    ].join("\n");
    expect(parseItem(text)).toEqual({
      title: "Ship the thing: part 2",
      fields: { owner: "user", repo: "board", added: "2026-12-01 23:36" },
      note: "First paragraph.\n- owner: not a header once the note starts\n\n2026-12-02: Second paragraph.",
    });
  });

  it("keeps an empty note and a missing title empty", () => {
    expect(parseItem("- owner: agent\n")).toEqual({ title: "", fields: { owner: "agent" }, note: "" });
  });
});

describe("readTimeline", () => {
  it("orders closed items by close date, then active by start, then the queue by number", () => {
    item("done", "b.md", "# B\n\n- done: 2026-12-02 10:00\n- result: abc123\n");
    item("cancelled", "a.md", "# A\n\n- cancelled: 2026-12-01 09:00\n- reason: dropped\n");
    item("active", "d.md", "# D\n");
    item("active", "c.md", "# C\n\n- started: 2026-12-02 11:00\n- repo: board\n");
    item("queued", "100-f.md", "# F\n\n- owner: user\n");
    item("queued", "020-e.md", "# E\n\n- held: waiting on review\n");
    item("queued", "notes.txt", "ignored");
    item("other", "x.md", "# ignored state\n");

    const r = readTimeline(dir, dir);
    if (!r.ok) throw new Error(r.error);
    expect(r.items.map((i) => [i.id, i.state])).toEqual([
      ["a", "cancelled"],
      ["b", "done"],
      ["c", "active"],
      ["d", "active"],
      ["e", "queued"],
      ["f", "queued"],
    ]);
    expect(r.items.map((i) => i.when)).toEqual(["12-01 09:00", "12-02 10:00", "now", "now", "paused", ""]);
    expect(r.items.map((i) => i.tag)).toEqual([undefined, undefined, "board", undefined, undefined, "you"]);
    expect(r.items.map((i) => i.extra)).toEqual(["dropped", "abc123", undefined, undefined, "waiting on review", undefined]);
    expect(r.items.map((i) => i.held)).toEqual([false, false, false, false, true, false]);
  });

  it("never marks a closed item held", () => {
    item("done", "a.md", "# A\n\n- done: 2026-12-02 10:00\n- held: stale\n- result: shipped\n");
    const r = readTimeline(dir, dir);
    expect(r.ok && r.items[0]).toMatchObject({ held: false, when: "12-02 10:00", extra: "shipped" });
  });

  it("falls back to the id for an item with no title", () => {
    item("queued", "010-bare.md", "");
    const r = readTimeline(dir, dir);
    expect(r.ok && r.items[0]).toMatchObject({ id: "bare", title: "bare" });
  });

  it("skips a file that is listed but gone by the time it is read", () => {
    item("active", "a.md", "# A\n");
    mkdirSync(join(dir, "queued"), { recursive: true });
    symlinkSync(join(dir, "moved-away.md"), join(dir, "queued", "010-a.md"));
    const r = readTimeline(dir, dir);
    expect(r.ok && r.items.map((i) => [i.id, i.state])).toEqual([["a", "active"]]);
  });

  it("resolves the path from the board's directory and reports a missing one", () => {
    item("active", "x.md", "# X\n");
    const r = readTimeline("..", join(dir, "active"));
    expect(r.ok && r.items.map((i) => i.id)).toEqual(["x"]);
    expect(readTimeline("missing", dir)).toEqual({ ok: false, error: `no such directory: ${join(dir, "missing")}` });
  });
});

describe("view", () => {
  it("reads the directory on every build, so a moved file shows on the next push", () => {
    item("queued", "010-a.md", "# A\n");
    const board = join(dir, "board.md");
    writeFileSync(board, `# W\n\n${fence}timeline path=.\n${fence}\n`);
    registerBoard(board, "s1", dir);
    const states = () => {
      const seg = buildView().sessions[0].boards[0].segments.find((s) => s.kind === "block");
      return seg?.kind === "block" && seg.timeline?.ok ? seg.timeline.items.map((i) => i.state) : [];
    };
    expect(states()).toEqual(["queued"]);
    item("active", "a.md", "# A\n");
    rmSync(join(dir, "queued", "010-a.md"));
    expect(states()).toEqual(["active"]);
  });
});
