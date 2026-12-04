import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BLOCKS } from "../src/blocks/index.ts";
import { ANSWER_FIELDS, COMMON_FIELDS, parseBoard, scanBoard as scan } from "../src/format/parse.ts";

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
      "options:",
      "  - a: A",
      "  - b: B",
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
      expect.stringMatching(/^10: duplicate id `x`, first used on line 7/),
      expect.stringMatching(/^15: unknown field `itmes`/),
      expect.stringMatching(/^13: `checklist` needs `items`/),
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

  it("keeps colons, hashes, brackets, and quotes in values as written", () => {
    const src = [
      `${fence}decision id=d`,
      "question: Ship it: yes or no? See #12 [draft]",
      "evidence: cited, REM-1: the issue",
      "options:",
      "  - a: Use mode: fast | recommended | note: costs more",
      "  - b: *really* 'b'",
      fence,
      `${fence}evidence kind=measured`,
      "claim: Tests pass: all 16",
      fence,
    ].join("\n");
    const board = parseBoard(src);
    expect(board.issues).toEqual([]);
    const [d, e] = board.segments;
    expect(d.kind === "block" && d.block).toMatchObject({
      question: "Ship it: yes or no? See #12 [draft]",
      evidence: { kind: "cited", source: "REM-1: the issue" },
      options: [
        { key: "a", label: "Use mode: fast", recommended: true, note: "note: costs more" },
        { key: "b", label: "*really* 'b'", recommended: false },
      ],
    });
    expect(e.kind === "block" && e.block).toMatchObject({ claim: "Tests pass: all 16" });
  });

  it("strips one pair of outer quotes", () => {
    const board = parseBoard(`${fence}decision id=d\nquestion: "Q: quoted"\noptions:\n  - a: 'A: quoted'\n  - b: 'x' or 'y'\n${fence}`);
    const seg = board.segments[0];
    expect(seg.kind === "block" && seg.block).toMatchObject({
      question: "Q: quoted",
      options: [{ label: "A: quoted" }, { label: "'x' or 'y'" }],
    });
  });

  it("points body errors at the file line", () => {
    const { issues } = parseBoard(`intro\n\n${fence}question id=q\nquestion: Q\n  continued\n- stray\n${fence}`);
    expect(issues.map((i) => `${i.line}: ${i.message}`)).toEqual([
      expect.stringMatching(/^5: expected `key: value`.*one line/),
      expect.stringMatching(/^6: a `- item` line must follow/),
    ]);
  });

  it("requires exactly one pointer on approve and parses file:range", () => {
    const ok = parseBoard(`${fence}approve id=a\nquestion: Ship?\nfile: src/a.ts:3-9\n${fence}`);
    const seg = ok.segments[0];
    expect(seg.kind === "block" && "pointer" in seg.block && seg.block.pointer).toEqual({ kind: "file", path: "src/a.ts", lines: [3, 9] });
    const bad = parseBoard(`${fence}approve id=a\nquestion: Ship?\n${fence}`);
    expect(bad.issues[0].message).toMatch(/exactly one pointer/);
  });

  it("does not change the hash when only the outcome changes, and takes outcome only on answer blocks", () => {
    const a = parseBoard(`${fence}decision id=d\nquestion: Q\noptions:\n  - a: A\n  - b: B\n${fence}`).segments[0];
    const b = parseBoard(`${fence}decision id=d\nquestion: Q\noptions:\n  - a: A\n  - b: B\noutcome: We go with A\n${fence}`).segments[0];
    if (a.kind !== "block" || b.kind !== "block") throw new Error("expected blocks");
    expect(b.block.outcome).toBe("We go with A");
    expect(b.block.hash).toBe(a.block.hash);
    expect(parseBoard(`${fence}file path=x\noutcome: no\n${fence}`).issues[0].message).toMatch(/unknown field `outcome`/);
  });

  it("reads a reply block's target, and needs replies on it", () => {
    const ok = parseBoard(`${fence}reply to=a1b2c3\nreplies:\n  - Done\n${fence}`);
    expect(ok.segments[0]).toMatchObject({ kind: "block", block: { type: "reply", to: "a1b2c3", replies: ["Done"] } });
    expect(parseBoard(`${fence}reply to=a1b2c3\n${fence}`).issues[0].message).toMatch(/needs `replies:`/);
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

  // Answers store the hash they were given, so any change here reopens every answered block.
  // 9c8673b did that once for decisions and checklists: YAML read `- a: A` as { a: "A" }, the line parser keeps "a: A".
  it("keeps the hashes of answer blocks stable", () => {
    const hash = (src: string) => {
      const seg = parseBoard(src).segments[0];
      return seg.kind === "block" ? seg.block.hash : "";
    };
    expect(hash(`${fence}question id=q\nquestion: Q\n${fence}`)).toBe("a06749e50e71");
    expect(hash(`${fence}decision id=d\nquestion: Q\noptions:\n  - a: A | recommended\n  - b: B\n${fence}`)).toBe("cbdc28460ee2");
    expect(hash(`${fence}checklist id=c\nquestion: Q\nitems:\n  - a: A\n${fence}`)).toBe("619c508dc95b");
  });
});

describe("field table", () => {
  const lines = (src: string) => parseBoard(src).issues.map((i) => `${i.line}: ${i.message}`);

  it("reports an unknown field on its own line, with the fields the type allows", () => {
    expect(lines(`${fence}question id=q\nquestion: Q\n\nplaceholdr: Name\n${fence}`)).toEqual([
      "4: unknown field `placeholdr` in `question`; allowed: question, placeholder, evidence, outcome, replies",
    ]);
  });

  it("refuses a list where a field takes one line of text", () => {
    expect(lines(`${fence}question id=q\nquestion:\n  - a\n  - b\n${fence}`)).toEqual(["2: `question` takes one line of text, not a list"]);
    expect(lines(`${fence}timeline path=.\ntitle:\n  - x\n${fence}`)).toEqual(["2: `title` takes one line of text, not a list"]);
  });

  it("refuses text where a field takes a list of options", () => {
    expect(lines(`${fence}decision id=d\nquestion: Q\noptions: a, b\n${fence}`)).toEqual(["3: `options` must be a list of `- key: Label` lines"]);
    expect(lines(`${fence}checklist id=c items=a\nquestion: Q\n${fence}`)).toEqual(["1: `items` must be a list of `- key: Label` lines"]);
  });

  it("refuses a field set both on the fence line and in the body", () => {
    expect(lines(`${fence}timeline path=. title=W\ntitle: Work\n${fence}`)).toEqual(["2: `title` is already set on the fence line; set it once"]);
  });

  it("accepts text or a list for paths and replies, as before", () => {
    expect(lines(`${fence}diff paths="src/ test/"\n${fence}`)).toEqual([]);
    expect(lines(`${fence}diff\npaths:\n  - src/\nreplies: Done\n${fence}`)).toEqual([]);
  });

  // The skill is the only documentation agents read, so a field it does not mention is a field no agent writes.
  it("has every field documented in its own type's entry in the skill", () => {
    const skill = readFileSync(new URL("../skills/board/SKILL.md", import.meta.url), "utf8");
    const entries = new Map<string, string>();
    for (const m of skill.matchAll(/^### `(\w+)`\n([\s\S]*?)(?=^#|$(?![\s\S]))/gm)) entries.set(m[1], m[2]);
    expect([...entries.keys()].sort()).toEqual(Object.keys(BLOCKS).sort());
    const documented = (text: string, field: string) => text.includes(`${field}:`) || text.includes(`${field}=`);
    for (const [type, spec] of Object.entries(BLOCKS)) {
      const text = entries.get(type) ?? "";
      for (const field of Object.keys(spec.fields)) expect(documented(text, field), `${type}.${field}`).toBe(true);
    }
    for (const field of Object.keys({ ...COMMON_FIELDS, ...ANSWER_FIELDS })) expect(documented(skill, field), field).toBe(true);
  });
});

describe("frontmatter", () => {
  it("reads the headline and keeps the line numbers below it", () => {
    const board = parseBoard(`---\nheadline: Writing slice 2: the headline\n---\n# T\n\n${fence}question\nquestion: Q?\n${fence}`);
    expect(board.headline).toBe("Writing slice 2: the headline");
    expect(board.title).toBe("T");
    // The block lacks an id, and its issue names line 6, where its fence is.
    expect(board.issues.map((i) => i.line)).toEqual([6]);
  });

  it("reports an unknown key or a line that is not key: value", () => {
    const messages = parseBoard("---\nstatus: x\nnot a pair\n---\nbody").issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages).toEqual(["2: unknown frontmatter key `status`; the known one is `headline`", "3: frontmatter lines are `key: value`"]);
  });

  it("leaves a board without frontmatter as it was", () => {
    expect(parseBoard("# T\n\n---\n\nheadline: no\n").headline).toBeUndefined();
  });
});

describe("view", () => {
  it("parses a marker and refuses a duplicate or missing name", () => {
    const board = parseBoard(`intro\n\n${fence}view name="Tasks"\n${fence}\nbody`);
    expect(board.issues).toEqual([]);
    expect(board.segments.map((s) => (s.kind === "block" ? s.block.type : "prose"))).toEqual(["prose", "view", "prose"]);
    expect(board.segments[1].kind === "block" && board.segments[1].block).toMatchObject({ type: "view", name: "Tasks" });
    const messages = (src: string) => parseBoard(src).issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages(`${fence}view name=A\n${fence}\n${fence}view name=A\n${fence}`)).toEqual(["3: duplicate view `A`, first used on line 1"]);
    expect(messages(`${fence}view\n${fence}`)).toEqual([expect.stringMatching(/^1: .*name/)]);
  });
});

describe("mermaid", () => {
  it("keeps the body as raw source, colons and arrows included", () => {
    const body = ["flowchart LR", "  a[Start: here] --> b{ok?}", "  b -- yes --> c", "", "  %% comment: kept"].join("\n");
    const board = parseBoard(`intro\n\n${fence}mermaid title="Request flow"\n${body}\n${fence}`);
    expect(board.issues).toEqual([]);
    const seg = board.segments[1];
    expect(seg.kind === "block" && seg.block).toMatchObject({ type: "mermaid", title: "Request flow", source: body, line: 3, replies: [] });
  });

  it("needs source and rejects fence fields other than id and title", () => {
    const messages = parseBoard(`${fence}mermaid\n\n${fence}\n${fence}mermaid theme=dark\ngraph TD\n${fence}`).issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages).toEqual([expect.stringMatching(/^1: `mermaid` needs diagram source/), expect.stringMatching(/^4: unknown field `theme` in `mermaid`/)]);
  });

  it("hashes the source", () => {
    const hash = (src: string) => {
      const seg = parseBoard(`${fence}mermaid\n${src}\n${fence}`).segments[0];
      return seg.kind === "block" ? seg.block.hash : "";
    };
    expect(hash("graph TD\n  a --> b")).toBe(hash("graph TD\n  a --> b"));
    expect(hash("graph TD\n  a --> b")).not.toBe(hash("graph TD\n  a --> c"));
  });
});

describe("html", () => {
  it("keeps the body as raw markup, colons, blank lines, and fences of another kind included", () => {
    const body = ['<div class="card">', "  <style>.card { color: red; }</style>", "", "  <p>Total: <b>$12</b></p>", "  ~~~", "</div>"].join("\n");
    const board = parseBoard(`${fence}html title="Settings, after"\n${body}\n${fence}`);
    expect(board.issues).toEqual([]);
    expect(board.segments[0]).toMatchObject({ kind: "block", block: { type: "html", title: "Settings, after", html: body, replies: [] } });
  });

  it("needs markup and rejects fence fields other than id and title", () => {
    const messages = parseBoard(`${fence}html\n\n${fence}\n${fence}html height=300\n<p>x</p>\n${fence}`).issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages).toEqual([expect.stringMatching(/^1: `html` needs markup/), expect.stringMatching(/^4: unknown field `height` in `html`/)]);
  });

  it("refuses markup that loads from the network, which the page blocks", () => {
    const loads = [
      '<script src="https://cdn.tailwindcss.com"></script>',
      "<link rel=stylesheet href=//fonts.googleapis.com/css>",
      "<img alt=x src='http://example.com/a.png'>",
      "<div style=\"background: url('https://x.test/a.png')\"></div>",
      "<style>@import 'https://x.test/a.css';</style>",
      '<img srcset="https://x.test/a.png 1x, https://x.test/b.png 2x">',
      '<video poster="https://x.test/p.png"></video>',
      '<svg><image href="https://x.test/a.svg"/></svg>',
      '<svg><use xlink:href="https://x.test/icons.svg#a"/></svg>',
      '<input type=image src="https://x.test/go.png">',
      '<table background="https://x.test/bg.png"></table>',
    ];
    for (const html of loads) {
      const { issues } = parseBoard(`${fence}html\n${html}\n${fence}`);
      expect(issues.map((i) => i.message), html).toEqual([expect.stringMatching(/loads .* from the network/)]);
    }
    const ok = parseBoard(`${fence}html\n<a href="https://example.com">a link</a><img src="data:image/png;base64,AA==" data-src="https://x.test/a.png"><script data-href="//x.test/a.js"></script>\n${fence}`);
    expect(ok.issues).toEqual([]);
  });

  it("takes a path= in place of a body, but not both", () => {
    const board = parseBoard(`${fence}html path=mockups/card.html title=Card\n${fence}`);
    expect(board.issues).toEqual([]);
    expect(board.segments[0]).toMatchObject({ kind: "block", block: { type: "html", path: "mockups/card.html", title: "Card", html: "" } });
    const both = parseBoard(`${fence}html path=card.html\n<p>x</p>\n${fence}`).issues.map((i) => i.message);
    expect(both).toEqual([expect.stringMatching(/either markup between the fences or `path=`, not both/)]);
    expect(parseBoard(`${fence}html\n${fence}`).issues.map((i) => i.message)).toEqual([expect.stringMatching(/needs markup between the fences or a `path=`/)]);
  });
});
