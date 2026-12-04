import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { clearWaitPid, endSession, liveWait, readCursor, registerBoard, sendMessage, setWaitPid } from "../src/store.ts";

const cli = join(import.meta.dirname, "../src/cli.ts");
let dir: string;
let home: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "board-hook-"));
  home = join(dir, "state");
  process.env.BOARD_HOME = home;
});

function hook(input: unknown) {
  const r = spawnSync("node", ["--no-warnings", cli, "stop-hook"], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, BOARD_HOME: home, BOARD_SESSION: "", CLAUDE_CODE_SESSION_ID: "" },
  });
  return { status: r.status, out: r.stdout, err: r.stderr, json: r.stdout ? (JSON.parse(r.stdout) as { decision: string; reason: string }) : undefined };
}

function post(session = "s1") {
  const file = join(dir, "board.md");
  writeFileSync(file, "# B\n\n```question id=q\nquestion: Why?\n```\n");
  return registerBoard(file, session, dir);
}

const writeWait = setWaitPid;

const deadPid = () => spawnSync("true").pid;

describe("board stop-hook", () => {
  it("passes a session with no board through silently", () => {
    post("other");
    expect(hook({ session_id: "s1", stop_hook_active: false })).toMatchObject({ status: 0, out: "" });
  });

  it("passes through when the input has no session or is not JSON", () => {
    post();
    expect(hook({})).toMatchObject({ status: 0, out: "" });
    expect(hook("not json")).toMatchObject({ status: 0, out: "" });
  });

  it("blocks a session with a board and no live wait, telling it to start board wait", () => {
    post();
    const r = hook({ session_id: "s1", stop_hook_active: false });
    expect(r.status).toBe(0);
    expect(r.json?.decision).toBe("block");
    expect(r.json?.reason).toMatch(/board wait/);
    expect(r.json?.reason).toMatch(/board end/);
  });

  it("does not repeat the reminder when the stop already continues from a hook", () => {
    post();
    expect(hook({ session_id: "s1", stop_hook_active: true })).toMatchObject({ status: 0, out: "" });
  });

  it("counts a wait whose pid is dead as no wait", () => {
    post();
    writeWait("s1", deadPid());
    expect(hook({ session_id: "s1", stop_hook_active: false }).json?.decision).toBe("block");
  });

  it("passes through while a wait is live, even with unread answers, so the wait delivers them", () => {
    const entry = post();
    sendMessage(entry, "hello");
    writeWait("s1", process.pid);
    expect(hook({ session_id: "s1", stop_hook_active: false })).toMatchObject({ status: 0, out: "" });
    expect(readCursor("s1")).toBe(0);
  });

  it("delivers unread answers as the reason and advances the cursor, even when the stop continues from a hook", () => {
    const entry = post();
    const a = sendMessage(entry, "please rename the tab");
    const r = hook({ session_id: "s1", stop_hook_active: true });
    expect(r.json?.decision).toBe("block");
    expect(r.json?.reason).toContain(`${a.id} board.md message: please rename the tab`);
    expect(r.json?.reason).toContain(`board ack ${a.id}`);
    expect(r.json?.reason).toMatch(/board wait/);
    expect(readCursor("s1")).toBe(1);
    expect(hook({ session_id: "s1", stop_hook_active: true })).toMatchObject({ status: 0, out: "" });
  });

  it("passes an ended session through", () => {
    const entry = post();
    sendMessage(entry, "late");
    endSession("s1");
    expect(hook({ session_id: "s1", stop_hook_active: false })).toMatchObject({ status: 0, out: "" });
  });
});

describe("board wait pid file", () => {
  it("holds the wait's pid while it runs and is gone after it exits", async () => {
    const child = spawn("node", ["--no-warnings", cli, "wait", "--session", "s1", "--timeout", "2s"], {
      env: { ...process.env, BOARD_HOME: home },
      stdio: "ignore",
    });
    const file = join(home, "waits", "s1");
    for (let i = 0; i < 50 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 50));
    expect(readFileSync(file, "utf8")).toBe(String(child.pid));
    await new Promise((r) => child.once("exit", r));
    expect(existsSync(file)).toBe(false);
  });

  it("an older wait's exit leaves a newer wait's pid file in place", () => {
    const [older, newer] = [deadPid(), process.pid];
    setWaitPid("s1", older);
    setWaitPid("s1", newer);
    clearWaitPid("s1", older);
    expect(liveWait("s1")).toBe(true);
    clearWaitPid("s1", newer);
    expect(existsSync(join(home, "waits", "s1"))).toBe(false);
  });
});
