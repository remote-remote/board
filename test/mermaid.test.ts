import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkBoard } from "../src/format/check.ts";
import { mermaidError } from "../src/blocks/mermaid.ts";

const fence = "```";
const check = async (src: string) => (await checkBoard(src, join("/tmp", "board.md"))).issues.map((i) => `${i.line}: ${i.message}`);

describe("mermaid syntax check", () => {
  it("accepts valid diagrams, including types whose parser sanitizes labels", async () => {
    const diagrams = [
      "flowchart TD\n  a[\"f(x) [y]\"] --> b",
      "sequenceDiagram\n  A->>B: hi",
      "stateDiagram-v2\n  [*] --> A\n  A --> B: go",
      "classDiagram\n  A <|-- B",
      "gantt\n  title x\n  section s\n  t :a1, 2024-01-01, 3d",
      "mindmap\n  root\n    a",
      'pie\n  "a": 1',
    ];
    expect(await check(diagrams.map((d) => `${fence}mermaid\n${d}\n${fence}`).join("\n\n"))).toEqual([]);
  });

  it("reports a flowchart error at its board line", async () => {
    const messages = await check(`# B\n\n${fence}mermaid id=flow\nflowchart TD\n  a --> b\n  b --> c[[oops\n  c --> d\n${fence}\n`);
    expect(messages).toEqual([expect.stringMatching(/^6: Mermaid: Parse error on line 6: Expecting .*got/)]);
  });

  it("reports a pie chart error from Mermaid's newer parser at its board line", async () => {
    const messages = await check(`${fence}mermaid\npie\n  "a": 1\n  "b": x\n${fence}\n`);
    expect(messages).toEqual([expect.stringMatching(/^4: Mermaid: .*line 4/)]);
  });

  it("counts lines past front matter, comments, and leading blank lines", async () => {
    const src = [`${fence}mermaid`, "", "---", "title: T", "---", "%% a comment", "", "%% another", "sequenceDiagram", "  A->>B: hi", "  A->>: oops", fence].join("\n");
    expect(await check(src)).toEqual([expect.stringMatching(/^11: Mermaid: /)]);
  });

  it("counts lines past an init directive", async () => {
    const src = [`${fence}mermaid`, '%%{init: {"theme":"dark"}}%%', "sequenceDiagram", "  A->>B: hi", "  A->>: oops", fence].join("\n");
    expect(await check(src)).toEqual([expect.stringMatching(/^5: Mermaid: Parse error on line 5:/)]);
  });

  it("counts lines past an init directive that spans lines", async () => {
    const src = [`${fence}mermaid`, "%%{", '  init: {"theme":"dark"}', "}%%", "%% a comment", "sequenceDiagram", "  A->>B: hi", "  A->>: oops", fence].join("\n");
    expect(await check(src)).toEqual([expect.stringMatching(/^8: Mermaid: Parse error on line 8:/)]);
  });

  it("reports an unknown diagram type on its first line", async () => {
    expect(await check(`${fence}mermaid\n%% note\nflowchat TD\n  a --> b\n${fence}\n`)).toEqual([expect.stringMatching(/^3: Mermaid: No diagram type detected/)]);
  });

  it("ignores a line number in the diagram's own text", async () => {
    const unknown = await check(`# B\n\n${fence}mermaid\nflowchat TD\n  a[read line 3 of file] --> b\n  b --> c\n${fence}\n`);
    expect(unknown).toEqual([expect.stringMatching(/^4: Mermaid: No diagram type detected.*read line 3 of file/)]);
    const short = await check(`# B\n\n${fence}mermaid\ngraph TD\n  a[line 9]]\n${fence}\n`);
    expect(short).toEqual([expect.stringMatching(/^5: Mermaid: Parse error on line 5: Expecting /)]);
    expect(short[0]).not.toMatch(/line (9|11)\b/);
  });

  it("checks a sequence diagram past a box", async () => {
    const box = ["sequenceDiagram", "  box Aqua G", "  participant C", "  end"];
    const src = (rest: string[]) => [`${fence}mermaid`, ...box, ...rest, fence].join("\n");
    expect(await check(src(["  A->>C: x"]))).toEqual([]);
    expect(await check(src(["  A->>: oops", "  A->>C: x"]))).toEqual([expect.stringMatching(/^6: Mermaid: Parse error on line 6:/)]);
    expect(await Promise.all([check(src(["  A->>: oops"])), check(src(["  A->>: oops"]))])).toEqual([[expect.stringMatching(/^6: /)], [expect.stringMatching(/^6: /)]]);
    expect("window" in globalThis).toBe(false);
  });

  it("reports an error on the line it shows on when the grammar starts the token a line earlier", async () => {
    const gantt = [`${fence}mermaid`, "gantt", "  title x", "  section s", "  t :a1, 2024-01-01, 3d", "", "", "  ::::", "  t2 :a2, 2024-01-05, 3d", fence].join("\n");
    expect(await check(gantt)).toEqual([expect.stringMatching(/^8: Mermaid: Parse error on line 8:/)]);
    const journey = [`${fence}mermaid`, "journey", "  title x", "  section s", "    a: 5: Me", "  ::: bad", "    b: 3: Me", fence].join("\n");
    expect(await check(journey)).toEqual([expect.stringMatching(/^6: Mermaid: Parse error on line 6:/)]);
    const timeline = [`${fence}mermaid`, "timeline", "  title x", "  2002 : a", "  ::::", "  2004 : b", fence].join("\n");
    expect(await check(timeline)).toEqual([expect.stringMatching(/^5: Mermaid: Parse error on line 5:/)]);
    const openShape = (open: string) => [`${fence}mermaid`, "flowchart TD", `  a --> b${open}`, "  c --> d", "  d --> e", fence].join("\n");
    for (const open of ["[", "(", "{"]) expect(await check(openShape(open))).toEqual([expect.stringMatching(/^3: Mermaid: Parse error on line 3:/)]);
  });

  // The check skips a TypeError as a browser-only failure, so it would also hide a DOMPurify the stub never reached.
  it("reaches the DOMPurify instance Mermaid sanitizes with", async () => {
    await mermaidError("flowchart TD\n  a --> b", 1);
    const { default: mermaid } = await import("mermaid");
    await expect(mermaid.parse("classDiagram\n  A <|-- B")).resolves.toMatchObject({ diagramType: "classDiagram" });
  });

  it("reports nothing for a board without diagrams", async () => {
    expect(await check(`# B\n\nprose\n`)).toEqual([]);
  });
});
