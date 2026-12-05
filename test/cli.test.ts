import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { registerBoard, sendMessage, setQueued } from "../src/store.ts";

const CLI = join(import.meta.dirname, "../src/cli.ts");
const fence = "```";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "board-cli-surface-"));
  process.env.BOARD_HOME = join(dir, "state");
});

const board = (...args: string[]) => spawnSync(process.execPath, ["--no-warnings", CLI, ...args], { encoding: "utf8", env: { ...process.env, BOARD_PORT: "1" }, input: "" });

describe("the commands", () => {
  const help = board("--help").stdout;
  const named = [...new Set([...help.matchAll(/^  board ([a-z-]+)/gm)].map((m) => m[1]))];

  it("lists every command agents and the hook depend on", () => {
    expect(named.sort()).toEqual(["ack", "ask", "check", "dismiss", "end", "headline", "prompt-hook", "remove", "serve", "status", "stop-hook", "wait"].sort());
    expect(board("--help").status).toBe(0);
  });

  it("runs every command its help names, and prints the help for any other", () => {
    // `serve` is left out because it does not exit. The version test runs it.
    for (const cmd of named.filter((c) => c !== "serve")) {
      const r = board(cmd, "--session", "s1", "--timeout", "0");
      expect(r.stdout, cmd).not.toContain("a decision board for agent sessions");
    }
    const unknown = board("bogus");
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toBe(help);
  });

  it("names its usage and exits 1 when a command lacks its arguments", () => {
    const usage = { ask: "usage: board ask <file.md>", check: "usage: board check <file.md>", remove: "usage: board remove <file.md> <block-id>...", headline: "usage: board headline <file.md> <text>", dismiss: "usage: board dismiss <file.md>", ack: "usage: board ack <id> [--outcome <text>]... | --all" };
    for (const [cmd, line] of Object.entries(usage)) {
      const r = board(cmd, "--session", "s1");
      expect([r.status, r.stderr.trim()], cmd).toEqual([1, line]);
    }
  });

  it("exits 2 from wait when the timeout passes with no answers", () => {
    const r = board("wait", "--session", "s1", "--timeout", "0");
    expect([r.status, r.stdout]).toEqual([2, "no new answers\n"]);
  });
});

describe("the state directory", () => {
  it("holds exactly the files the store documents, after a board is posted, answered, delivered, acked, and ended", () => {
    const file = join(dir, "board.md");
    writeFileSync(file, `${fence}question id=q\nquestion: Why?\n${fence}\n`);
    const entry = registerBoard(file, "s1", dir);
    setQueued({ board: entry.id, block: "q", value: "x", hash: "h", queuedAt: "" });
    const m = sendMessage(entry, "hello");
    execFileSync(process.execPath, ["--no-warnings", CLI, "wait", "--session", "s1", "--timeout", "1s"]);
    execFileSync(process.execPath, ["--no-warnings", CLI, "ack", m.id, "--session", "s1"]);
    execFileSync(process.execPath, ["--no-warnings", CLI, "end", "--session", "s1"]);

    const home = join(dir, "state");
    const tree = readdirSync(home, { recursive: true }).map(String).sort();
    expect(tree).toEqual(["acks.jsonl", "answers", "answers/s1.jsonl", "boards.json", "cursors", "cursors/s1", "ended.jsonl", "queue.json", "turns", "turns/s1", "waits"]);
    const json = (name: string) => JSON.parse(readFileSync(join(home, name), "utf8"));
    const rows = (name: string) => readFileSync(join(home, name), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(Object.keys(json("boards.json")[0]).sort()).toEqual(["cwd", "file", "id", "registeredAt", "session"]);
    expect(Object.keys(Object.values(json("queue.json"))[0] as object).sort()).toEqual(["block", "board", "hash", "queuedAt", "value"]);
    expect(Object.keys(rows("answers/s1.jsonl")[0]).sort()).toEqual(["block", "board", "file", "hash", "id", "sentAt", "session", "type", "value"]);
    expect(readFileSync(join(home, "cursors/s1"), "utf8")).toBe("1");
    expect(rows("acks.jsonl")).toMatchObject([{ id: m.id }]);
    expect(rows("ended.jsonl")).toMatchObject([{ session: "s1" }]);
    expect(Object.keys(json("turns/s1")).sort()).toEqual(["at", "state"]);
  });
});
