import { describe, expect, it } from "vitest";
import { parseBoard } from "../src/blocks.ts";
import { removeBlocks, setOutcome } from "../src/edit.ts";

const fence = "```";
const decision = (id: string, extra: string[] = []) => [`${fence}decision id=${id}`, "question: Q?", "options:", "  - a: A", "  - b: B", ...extra, fence];

describe("setOutcome", () => {
  it("adds an outcome line before the closing fence and keeps everything else", () => {
    const src = ["# T", "", ...decision("d1"), "", "tail", ""].join("\n");
    const out = setOutcome(src, "d1", "Picked A");
    expect(out).toBe(["# T", "", ...decision("d1", ["outcome: Picked A"]), "", "tail", ""].join("\n"));
    const seg = parseBoard(out).segments.find((s) => s.kind === "block");
    expect(seg?.kind === "block" && seg.block.outcome).toBe("Picked A");
  });

  it("does not change the block's hash, so the answer stays answered", () => {
    const src = decision("d1").join("\n");
    const hash = (s: string) => parseBoard(s).segments.flatMap((x) => (x.kind === "block" ? [x.block.hash] : []))[0];
    expect(hash(setOutcome(src, "d1", "Picked A"))).toBe(hash(src));
  });

  it("replaces an existing outcome line in place", () => {
    const src = [`${fence}question id=q`, "outcome: old", "question: Q?", fence].join("\n");
    expect(setOutcome(src, "q", "new")).toBe([`${fence}question id=q`, "outcome: new", "question: Q?", fence].join("\n"));
  });

  it("moves an outcome set on the fence line into the body", () => {
    const src = [`${fence}question id=q outcome="old one"`, "question: Q?", fence].join("\n");
    const out = setOutcome(src, "q", "new");
    expect(out).toBe([`${fence}question id=q`, "question: Q?", "outcome: new", fence].join("\n"));
    expect(parseBoard(out).issues).toEqual([]);
  });

  it("keeps CRLF line endings", () => {
    const src = [`${fence}question id=q`, "question: Q?", fence, ""].join("\r\n");
    expect(setOutcome(src, "q", "done")).toBe([`${fence}question id=q`, "question: Q?", "outcome: done", fence, ""].join("\r\n"));
  });

  it("writes into an empty body", () => {
    const src = [`${fence}question id=q question="Q?"`, fence].join("\n");
    expect(setOutcome(src, "q", "done")).toBe([`${fence}question id=q question="Q?"`, "outcome: done", fence].join("\n"));
  });

  it("refuses an unknown id, a block that takes no answer, a multi-line or empty outcome", () => {
    const src = [...decision("d1"), `${fence}evidence kind=measured id=e1`, "claim: c", fence].join("\n");
    expect(() => setOutcome(src, "nope", "x")).toThrow(/no block `nope`/);
    expect(() => setOutcome(src, "e1", "x")).toThrow(/takes no answer/);
    expect(() => setOutcome(src, "d1", "a\nb")).toThrow(/one line/);
    expect(() => setOutcome(src, "d1", "  ")).toThrow(/empty/);
  });

  it("ignores a fenced example inside another fence", () => {
    const src = ["````md", ...decision("d1"), "````"].join("\n");
    expect(() => setOutcome(src, "d1", "x")).toThrow(/no block `d1`/);
  });
});

describe("removeBlocks", () => {
  it("removes the block and one blank line that would double up", () => {
    const src = ["# T", "", ...decision("d1"), "", ...decision("d2"), "", "tail", ""].join("\n");
    expect(removeBlocks(src, ["d1"])).toBe(["# T", "", ...decision("d2"), "", "tail", ""].join("\n"));
    expect(removeBlocks(src, ["d2"])).toBe(["# T", "", ...decision("d1"), "", "tail", ""].join("\n"));
  });

  it("removes several blocks at once", () => {
    const src = ["# T", "", ...decision("d1"), "", ...decision("d2"), "", "tail"].join("\n");
    expect(removeBlocks(src, ["d1", "d2"])).toBe(["# T", "", "tail"].join("\n"));
  });

  it("removes a block named twice only once", () => {
    const src = ["# T", "", ...decision("d1"), "", ...decision("d2"), "", "tail", ""].join("\n");
    expect(removeBlocks(src, ["d1", "d1"])).toBe(["# T", "", ...decision("d2"), "", "tail", ""].join("\n"));
  });

  it("removes a block at the end of the file", () => {
    const src = ["# T", "", ...decision("d1"), ""].join("\n");
    expect(removeBlocks(src, ["d1"])).toBe(["# T", ""].join("\n"));
  });

  it("keeps the rest byte for byte when the block has no blank lines around it", () => {
    const src = ["a", ...decision("d1"), "b"].join("\r\n");
    expect(removeBlocks(src, ["d1"])).toBe(["a", "b"].join("\r\n"));
  });

  it("refuses an id the file does not have, and changes nothing", () => {
    const src = decision("d1").join("\n");
    expect(() => removeBlocks(src, ["d1", "nope"])).toThrow(/no block `nope`/);
  });
});

describe("duplicate ids", () => {
  it("refuses to edit an id the file uses twice", () => {
    const src = [...decision("d1"), ...decision("d1")].join("\n");
    expect(() => setOutcome(src, "d1", "x")).toThrow(/more than once/);
    expect(() => removeBlocks(src, ["d1"])).toThrow(/more than once/);
  });
});
