import { describe, expect, it } from "vitest";
import { parseBoard, scan } from "../src/blocks.ts";

const fence = "```";

describe("scan", () => {
  it("separates prose from known blocks and keeps unknown fences as prose", () => {
    const src = ["# Title", "", `${fence}ts`, "const x = 1", fence, "", `${fence}decision id=a`, "question: Q?", fence, "tail"].join("\n");
    const segs = scan(src);
    expect(segs.map((s) => s.kind)).toEqual(["prose", "block", "prose"]);
    expect(segs[0].kind === "prose" && segs[0].text).toContain("const x = 1");
    expect(segs[1].kind === "block" && segs[1].raw).toMatchObject({ type: "decision", attrs: { id: "a" }, line: 7, closed: true });
  });

  it("closes only on a fence of the same character and at least the same length", () => {
    const src = ["~~~~question id=q", "question: has ``` inside", "~~~", "~~~~"].join("\n");
    const [seg] = scan(src);
    expect(seg.kind === "block" && seg.raw.body).toBe("question: has ``` inside\n~~~");
  });

  it("flags an unclosed block", () => {
    const { issues } = parseBoard(`${fence}question id=q\nquestion: Q?`);
    expect(issues[0].message).toMatch(/never closed/);
  });
});

describe("parseBoard", () => {
  it("parses the brief's example decision", () => {
    const src = `# Triage

${fence}decision id=slot-rem-255
question: Where does REM-255 go?
evidence: inferred, from the REM-255 task log
options:
  - next-up: Next up | recommended | Grows with every missed schedule
  - backlog: Backlog
  - drop: Drop
${fence}
`;
    const board = parseBoard(src);
    expect(board.issues).toEqual([]);
    expect(board.title).toBe("Triage");
    const seg = board.segments[1];
    expect(seg.kind === "block" && seg.block).toMatchObject({
      type: "decision",
      id: "slot-rem-255",
      question: "Where does REM-255 go?",
      evidence: { kind: "inferred", source: "from the REM-255 task log" },
      options: [
        { key: "next-up", label: "Next up", recommended: true, note: "Grows with every missed schedule" },
        { key: "backlog", label: "Backlog", recommended: false },
        { key: "drop", label: "Drop", recommended: false },
      ],
    });
  });

  it("keeps a pipe without spaces in the label", () => {
    const board = parseBoard(`${fence}decision id=d\nquestion: Q\noptions:\n  - a: a|b\n  - c: C\n${fence}`);
    const seg = board.segments[0];
    expect(seg.kind === "block" && seg.block.type === "decision" && seg.block.options[0].label).toBe("a|b");
  });

  it("takes fields from the fence line, so a pointer is one line", () => {
    const board = parseBoard(`${fence}file path=src/x.ts lines=10-20\n${fence}`);
    expect(board.issues).toEqual([]);
    const seg = board.segments[0];
    expect(seg.kind === "block" && "pointer" in seg.block && seg.block.pointer).toEqual({ kind: "file", path: "src/x.ts", lines: [10, 20] });
  });

  it("reports missing ids, duplicate ids, unknown fields, and missing fields", () => {
    const src = [
      `${fence}decision`,
      "question: Q",
      "options: [{a: A}, {b: B}]",
      fence,
      `${fence}question id=x`,
      "question: Q",
      fence,
      `${fence}question id=x`,
      "question: Q2",
      fence,
      `${fence}checklist id=c`,
      "question: Q",
      "itmes: []",
      fence,
    ].join("\n");
    const messages = parseBoard(src).issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages).toEqual([
      expect.stringMatching(/^1: .*needs an id/),
      expect.stringMatching(/^8: duplicate id `x`, first used on line 5/),
      expect.stringMatching(/^11: unknown field `itmes`/),
      expect.stringMatching(/^11: `checklist` needs `items`/),
    ]);
  });

  it("reports duplicate option keys, too few options, and bad evidence", () => {
    const src = `${fence}decision id=d\nquestion: Q\nevidence: hunch\noptions:\n  - a: A\n  - a: B\n${fence}\n${fence}decision id=e\nquestion: Q\noptions:\n  - a: A\n${fence}`;
    const messages = parseBoard(src).issues.map((i) => i.message);
    expect(messages).toEqual([
      "duplicate option key `a`",
      expect.stringMatching(/evidence kind must be one of/),
      "a decision needs at least two options",
    ]);
  });

  it("points YAML errors at the file line", () => {
    const { issues } = parseBoard(`intro\n\n${fence}question id=q\nquestion: [unclosed\n${fence}`);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toMatch(/^YAML/);
    expect(issues[0].line).toBeGreaterThanOrEqual(4);
  });

  it("requires exactly one pointer on approve and parses file:range", () => {
    const ok = parseBoard(`${fence}approve id=a\nquestion: Ship?\nfile: src/a.ts:3-9\n${fence}`);
    const seg = ok.segments[0];
    expect(seg.kind === "block" && "pointer" in seg.block && seg.block.pointer).toEqual({ kind: "file", path: "src/a.ts", lines: [3, 9] });
    const bad = parseBoard(`${fence}approve id=a\nquestion: Ship?\n${fence}`);
    expect(bad.issues[0].message).toMatch(/exactly one pointer/);
  });

  it("does not change the hash when only replies change", () => {
    const a = parseBoard(`${fence}question id=q\nquestion: Q\n${fence}`).segments[0];
    const b = parseBoard(`${fence}question id=q\nquestion: Q\nreplies:\n  - Done\n${fence}`).segments[0];
    const c = parseBoard(`${fence}question id=q\nquestion: Q, reworded\n${fence}`).segments[0];
    if (a.kind !== "block" || b.kind !== "block" || c.kind !== "block") throw new Error("expected blocks");
    expect(b.block.replies).toEqual(["Done"]);
    expect(b.block.hash).toBe(a.block.hash);
    expect(c.block.hash).not.toBe(a.block.hash);
  });
});
