import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ViewSegment } from "../src/protocol.ts";
import { buildView } from "../src/view.ts";
import { readAcks, readAnswers, registerBoard, sendMessage, sendQueued, setQueued } from "../src/store.ts";

const fence = "```";
const CLI = join(import.meta.dirname, "../src/cli.ts");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "board-cli-"));
  process.env.BOARD_HOME = join(dir, "state");
});

/** Runs the CLI against the test's state, with no server: these commands only edit files. Returns exit status and output. */
function board(...args: string[]): { status: number; out: string } {
  try {
    const out = execFileSync(process.execPath, ["--no-warnings", CLI, "--session", "s1", ...args], {
      encoding: "utf8",
      env: { ...process.env, BOARD_PORT: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { status: err.status, out: err.stdout + err.stderr };
  }
}

const blockSeg = (id: string) =>
  buildView()
    .tabs.flatMap((t) => t.segments)
    .find((s) => s.kind === "block" && s.block.id === id) as Extract<ViewSegment, { kind: "block" }> | undefined;

/** A board with two answered questions, sent to session s1. Returns the file and each block's answer id. */
function answered() {
  const file = join(dir, "board.md");
  writeFileSync(file, ["# Plan", "", `${fence}question id=q1`, "question: One?", fence, "", `${fence}question id=q2`, "question: Two?", fence, ""].join("\n"));
  const entry = registerBoard(file, "s1", dir);
  for (const id of ["q1", "q2"]) setQueued({ board: entry.id, block: id, value: `answer ${id}`, hash: blockSeg(id)!.block.hash, queuedAt: "" });
  sendQueued([entry], new Map([[`${entry.id}/q1`, "question"], [`${entry.id}/q2`, "question"]]));
  const ids = Object.fromEntries(readAnswers("s1").map((a) => [a.block, a.id]));
  return { file, entry, ids };
}

describe("board ack --outcome", () => {
  it("writes each outcome into its block, acks every id, and leaves the answers applied", () => {
    const { file, ids } = answered();
    const r = board("ack", ids.q1, "--outcome", "Settled one", ids.q2);
    expect(r).toMatchObject({ status: 0 });
    expect(readFileSync(file, "utf8")).toContain(["question: One?", "outcome: Settled one", fence].join("\n"));
    expect(readFileSync(file, "utf8")).not.toContain("question: Two?\noutcome");
    expect(readAcks()).toEqual(new Set([ids.q1, ids.q2]));
    expect(blockSeg("q1")).toMatchObject({ state: "applied", block: { outcome: "Settled one" } });
    expect(blockSeg("q2")?.state).toBe("applied");
  });

  it("pairs outcomes with the ids before them", () => {
    const { file, ids } = answered();
    expect(board("ack", ids.q1, "--outcome", "A", ids.q2, "--outcome", "B").status).toBe(0);
    expect(readFileSync(file, "utf8")).toMatch(/One\?\noutcome: A\n[\s\S]*Two\?\noutcome: B\n/);
  });

  it("rewrites the outcome when an acked answer is acked again", () => {
    const { file, ids } = answered();
    board("ack", ids.q1, "--outcome", "first");
    expect(board("ack", ids.q1, "--outcome", "second").status).toBe(0);
    expect(readFileSync(file, "utf8")).toContain("outcome: second\n");
    expect(readFileSync(file, "utf8")).not.toContain("first");
  });

  it("changes nothing when any id fails", () => {
    const { file, ids } = answered();
    const before = readFileSync(file, "utf8");
    writeFileSync(file, before.replace(`${fence}question id=q2\nquestion: Two?\n${fence}\n`, ""));
    const without = readFileSync(file, "utf8");
    const r = board("ack", ids.q1, "--outcome", "A", ids.q2, "--outcome", "B");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/no block `q2`/);
    expect(readFileSync(file, "utf8")).toBe(without);
    expect(readAcks().size).toBe(0);
  });

  it("refuses an outcome with no id before it, two outcomes for one id, and --all", () => {
    const { ids } = answered();
    expect(board("ack", "--outcome", "x", ids.q1).out).toMatch(/follow the id/);
    expect(board("ack", ids.q1, "--outcome", "x", "--outcome", "y").out).toMatch(/follow the id/);
    expect(board("ack", "--all", "--outcome", "x").out).toMatch(/--all/);
    expect(readAcks().size).toBe(0);
  });

  it("acks a message given an outcome, writes the answers' outcomes, and keeps none for the message", () => {
    const { file, entry, ids } = answered();
    const m = sendMessage(entry, "hello");
    const before = readFileSync(file, "utf8");
    const r = board("ack", ids.q1, "--outcome", "Settled one", m.id, "--outcome", "Added a step");
    expect(r).toMatchObject({ status: 0 });
    expect(r.out).toMatch(/acked 2, wrote 1 outcome\(s\); a message keeps no outcome/);
    expect(readFileSync(file, "utf8")).toBe(before.replace("question: One?\n", "question: One?\noutcome: Settled one\n"));
    expect(readAcks()).toEqual(new Set([ids.q1, m.id]));
    expect(buildView().tabs[0].messages[0]).toMatchObject({ acked: true });
  });
});

describe("board remove", () => {
  it("deletes the blocks from the file and the page", () => {
    const { file } = answered();
    expect(board("remove", file, "q1")).toMatchObject({ status: 0 });
    expect(readFileSync(file, "utf8")).toBe(["# Plan", "", `${fence}question id=q2`, "question: Two?", fence, ""].join("\n"));
    expect(blockSeg("q1")).toBeUndefined();
    expect(blockSeg("q2")).toBeDefined();
  });

  it("says when no blocks are left", () => {
    const { file } = answered();
    expect(board("remove", file, "q1", "q2").out).toMatch(/board dismiss/);
  });

  it("refuses an unknown id and changes nothing", () => {
    const { file } = answered();
    const before = readFileSync(file, "utf8");
    const r = board("remove", file, "q1", "nope");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/no block `nope`/);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
