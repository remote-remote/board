import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { parseBoard } from "../src/format/parse.ts";
import { checkBoard } from "../src/format/check.ts";
import { buildView } from "../src/view.ts";
import { registerBoard } from "../src/store.ts";
import { parseItem, readTimeline, workArgs } from "../src/blocks/work.ts";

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

  it("puts review items between closed and active, ordered by when they entered review", () => {
    item("done", "a.md", "# A\n\n- done: 2026-12-02 10:00\n");
    item("active", "d.md", "# D\n\n- started: 2026-12-01 08:00\n");
    item("review", "c.md", "# C\n\n- started: 2026-12-01 09:00\n- review: 2026-12-02 12:00\n- pr: 17\n- repo: board\n");
    item("review", "b.md", "# B\n\n- started: 2026-12-02 09:00\n- review: 2026-12-02 11:00\n- pr: https://github.com/o/r/pull/16\n");
    item("review", "e.md", "# E\n\n- pr: 18\n");

    const r = readTimeline(dir, dir);
    if (!r.ok) throw new Error(r.error);
    expect(r.items.map((i) => [i.id, i.state])).toEqual([
      ["a", "done"],
      ["b", "review"],
      ["c", "review"],
      ["e", "review"],
      ["d", "active"],
    ]);
    expect(r.items[1]).toMatchObject({ when: "in review", pr: "#16", prUrl: "https://github.com/o/r/pull/16", held: false });
    expect(r.items[2]).toMatchObject({ when: "in review", pr: "#17", tag: "board" });
    expect(r.items[2].prUrl).toBeUndefined();
  });

  it("links a pr only when it is an http(s) URL", () => {
    item("review", "a.md", "# A\n\n- pr: javascript:alert(1)\n");
    item("review", "b.md", "# B\n\n- pr: #9\n");
    item("review", "c.md", "# C\n\n- pr: https://example.com/change/5\n");
    const r = readTimeline(dir, dir);
    if (!r.ok) throw new Error(r.error);
    expect(r.items.map((i) => [i.pr, i.prUrl])).toEqual([
      ["javascript:alert(1)", undefined],
      ["#9", undefined],
      ["PR", "https://example.com/change/5"],
    ]);
  });

  it("shows a pr only on review items", () => {
    item("done", "a.md", "# A\n\n- done: 2026-12-02 10:00\n- pr: 16\n");
    item("cancelled", "b.md", "# B\n\n- cancelled: 2026-12-02 11:00\n- pr: https://github.com/o/r/pull/17\n");
    item("active", "c.md", "# C\n\n- pr: 18\n");
    const r = readTimeline(dir, dir);
    if (!r.ok) throw new Error(r.error);
    expect(r.items.map((i) => [i.id, i.pr, i.prUrl])).toEqual([
      ["a", undefined, undefined],
      ["b", undefined, undefined],
      ["c", undefined, undefined],
    ]);
  });

  it("names the tab of an active or review item's task", () => {
    item("done", "a.md", "# A\n\n- done: 2026-12-02 10:00\n- task: board/a\n");
    item("review", "b.md", "# B\n\n- task: board/b\n");
    item("active", "c.md", "# C\n\n- task: mailroom/c\n");
    item("active", "d.md", "# D\n\n- task: no-slash\n");
    item("active", "e.md", "# E\n");
    item("queued", "010-f.md", "# F\n\n- task: board/f\n");
    const r = readTimeline(dir, dir);
    if (!r.ok) throw new Error(r.error);
    expect(r.items.map((i) => [i.id, i.tab])).toEqual([
      ["a", undefined],
      ["b", "board b"],
      ["c", "mailroom c"],
      ["d", undefined],
      ["e", undefined],
      ["f", undefined],
    ]);
  });

  it("never marks a review item held", () => {
    item("review", "a.md", "# A\n\n- review: 2026-12-02 10:00\n- held: stale\n");
    const r = readTimeline(dir, dir);
    expect(r.ok && r.items[0]).toMatchObject({ held: false, when: "in review", extra: undefined });
  });

  it("tags a retro item 'retro' over its repo", () => {
    item("queued", "010-a.md", "# A\n\n- owner: retro\n- repo: board\n");
    item("queued", "020-b.md", "# B\n\n- owner: agent\n- repo: board\n");
    const r = readTimeline(dir, dir);
    expect(r.ok && r.items.map((i) => i.tag)).toEqual(["retro", "board"]);
  });

  it("never marks a closed item held", () => {
    item("done", "a.md", "# A\n\n- done: 2026-12-02 10:00\n- held: stale\n- result: shipped\n");
    const r = readTimeline(dir, dir);
    expect(r.ok && r.items[0]).toMatchObject({ held: false, when: "12-02 10:00", extra: "shipped" });
  });

  it("shows a usage line's cost, keeps the whole line, and marks a partial total", () => {
    item("done", "a.md", "# A\n\n- usage: 10.1M tokens (9.7M cache reads), ~$6.54 at API prices read 2026-12-03\n- done: 2026-12-03 10:03\n");
    item("done", "b.md", "# B\n\n- done: 2026-12-03 11:00\n- usage: 2.0M tokens (1.8M cache reads), ~$1.20 at API prices read 2026-12-03; partial, no price for claude-x\n");
    item("active", "c.md", "# C\n\n- usage: about a dollar\n");
    item("active", "d.md", "# D\n\n- usage: \n");
    const r = readTimeline(dir, dir);
    if (!r.ok) throw new Error(r.error);
    expect(r.items.map((i) => [i.id, i.usage])).toEqual([
      ["a", { label: "~$6.54", partial: false, line: "10.1M tokens (9.7M cache reads), ~$6.54 at API prices read 2026-12-03" }],
      ["b", { label: "~$1.20", partial: true, line: "2.0M tokens (1.8M cache reads), ~$1.20 at API prices read 2026-12-03; partial, no price for claude-x" }],
      ["c", { label: "about a dollar", partial: false, line: "about a dollar" }],
      ["d", undefined],
    ]);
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

describe("actions=", () => {
  it("splits into the program and its leading arguments, on both blocks", () => {
    for (const type of ["timeline", "cards"]) {
      const board = parseBoard(`${fence}${type} path=work actions="../bin/task work"\n${fence}`);
      expect(board.issues).toEqual([]);
      expect(board.segments[0]).toMatchObject({ block: { type, actions: ["../bin/task", "work"] } });
    }
    expect(parseBoard(`${fence}cards path=work\n${fence}`).segments[0]).toMatchObject({ block: { actions: undefined } });
  });

  it("refuses a board whose actions= program does not exist, resolved from the board's directory", async () => {
    mkdirSync(join(dir, "work"));
    const board = join(dir, "board.md");
    const issues = async (actions: string) => (await checkBoard(`${fence}timeline path=work actions="${actions}"\n${fence}`, board)).issues.map((i) => i.message);
    expect(await issues("nope work")).toEqual([`no such program for actions: ${join(dir, "nope")}`]);
    writeFileSync(join(dir, "task"), "");
    expect(await issues("task work")).toEqual([]);
  });
});

describe("workArgs", () => {
  it("builds each verb's arguments, folding line breaks in one-line fields", () => {
    expect(workArgs({ verb: "cancel", id: "a" })).toEqual({ args: ["cancel", "a"] });
    expect(workArgs({ verb: "cancel", id: "a", text: " dropped\n  for now " })).toEqual({ args: ["cancel", "a", "dropped for now"] });
    expect(workArgs({ verb: "move", id: "a", where: "top" })).toEqual({ args: ["move", "a", "--top"] });
    expect(workArgs({ verb: "move", id: "a", where: "after", other: "b-2" })).toEqual({ args: ["move", "a", "--after", "b-2"] });
    expect(workArgs({ verb: "title", id: "a", text: "New\ntitle" })).toEqual({ args: ["title", "a", "New title"] });
    expect(workArgs({ verb: "hold", id: "a", text: "waiting on X" })).toEqual({ args: ["hold", "a", "waiting on X"] });
    expect(workArgs({ verb: "note", id: "a", text: "one\n\ntwo\n" })).toEqual({ args: ["note", "a", "one\n\ntwo"] });
    expect(workArgs({ verb: "owner", id: "a", text: "retro" })).toEqual({ args: ["owner", "a", "retro"] });
    expect(workArgs({ verb: "unhold", id: "a" })).toEqual({ args: ["unhold", "a"] });
    expect(workArgs({ verb: "requeue", id: "a" })).toEqual({ args: ["requeue", "a"] });
  });

  it("refuses an unknown verb, an id that is not one, missing text, a bad owner, and a bad move", () => {
    const errors = [
      { verb: "add" as never, id: "a" },
      { verb: "unhold", id: "--top" },
      { verb: "unhold", id: "../a" },
      { verb: "unhold", id: "A" },
      { verb: "title", id: "a", text: " \n " },
      { verb: "hold", id: "a" },
      { verb: "note", id: "a", text: "" },
      { verb: "owner", id: "a", text: "root" },
      { verb: "move", id: "a" },
      { verb: "move", id: "a", where: "before" },
      { verb: "move", id: "a", where: "after", other: "-x" },
    ] as const;
    for (const r of errors) expect(workArgs(r), JSON.stringify(r)).toHaveProperty("error");
  });
});

describe("view", () => {
  it("reads the directory on every build, so a moved file shows on the next push", () => {
    item("queued", "010-a.md", "# A\n");
    const board = join(dir, "board.md");
    writeFileSync(board, `# W\n\n${fence}timeline path=.\n${fence}\n`);
    registerBoard(board, "s1", dir);
    const states = () => {
      const seg = buildView().tabs[0].segments.find((s) => s.kind === "block");
      return seg?.kind === "block" && seg.timeline?.ok ? seg.timeline.items.map((i) => i.state) : [];
    };
    expect(states()).toEqual(["queued"]);
    item("active", "a.md", "# A\n");
    rmSync(join(dir, "queued", "010-a.md"));
    expect(states()).toEqual(["active"]);
  });
});
