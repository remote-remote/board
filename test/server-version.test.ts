import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { codeVersion, ROOT } from "../src/version.ts";

const CLI = join(import.meta.dirname, "../src/cli.ts");
let dir: string;
let port: number;
let env: NodeJS.ProcessEnv;
const children: ChildProcess[] = [];

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

type Ping = { board: boolean; pid: number; version?: string; root?: string };

async function ping(): Promise<Ping | undefined> {
  try {
    return (await (await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(500) })).json()) as Ping;
  } catch {
    return undefined;
  }
}

/** A stand-in server, in its own process so the CLI can stop it, that answers ping with the given fields. */
async function fakeServer(fields: Omit<Ping, "board" | "pid">): Promise<ChildProcess> {
  const script = `require("node:http").createServer((q, s) => s.end(JSON.stringify({ board: true, pid: process.pid, ...${JSON.stringify(fields)} }))).listen(${port}, "127.0.0.1")`;
  const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
  children.push(child);
  for (let i = 0; i < 50 && !(await ping()); i++) await new Promise((r) => setTimeout(r, 50));
  return child;
}

const exited = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

const run = (...args: string[]) => promisify(execFile)(process.execPath, ["--no-warnings", CLI, ...args], { env, cwd: dir });

function ask(text = "# B\n") {
  const board = join(dir, "board.md");
  writeFileSync(board, text);
  return run("ask", board, "--session", "s1");
}

/** A board that fails its check. Resolves with the CLI's output, since the CLI exits 1. */
const BAD = "# B\n\n<b>raw</b>\n";
const refused = (cmd: "ask" | "check") => {
  const board = join(dir, "board.md");
  writeFileSync(board, BAD);
  return run(cmd, board, "--session", "s1").then(
    () => expect.fail(`board ${cmd} accepted a bad board`),
    (e: { code: number; stdout: string; stderr: string }) => e,
  );
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "board-version-"));
  port = await freePort();
  env = { ...process.env, BOARD_HOME: join(dir, "state"), BOARD_PORT: String(port) };
});

afterEach(async () => {
  for (const c of children.splice(0))
    if (!exited(c)) {
      const gone = new Promise((r) => c.once("exit", r));
      c.kill();
      await gone;
    }
  const p = await ping();
  try {
    if (p) process.kill(p.pid);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
});

describe("ensureServer", () => {
  it("replaces a server from this checkout that runs other code", async () => {
    const stale = await fakeServer({ version: "old", root: ROOT });
    const { stdout } = await ask();
    expect(stdout).toMatch(/restarted the board server/);
    expect(exited(stale)).toBe(true);
    expect(await ping()).toMatchObject({ board: true, version: codeVersion(), root: ROOT });
  });

  it("replaces a server too old to report a version", async () => {
    const stale = await fakeServer({});
    await ask();
    expect(exited(stale)).toBe(true);
    expect(await ping()).toMatchObject({ version: codeVersion() });
  });

  it("keeps a server that runs the same code", async () => {
    const current = await fakeServer({ version: codeVersion(), root: ROOT });
    const { stdout } = await ask();
    expect(stdout).not.toMatch(/restarted/);
    expect(exited(current)).toBe(false);
  });

  it("leaves a server from another checkout running and says so", async () => {
    const other = await fakeServer({ version: "old", root: "/elsewhere/board" });
    const { stderr } = await ask();
    expect(stderr).toMatch(/runs code from \/elsewhere\/board/);
    expect(exited(other)).toBe(false);
  });
});

describe("a refused board", () => {
  it("still replaces a stale server, and registers nothing", async () => {
    const stale = await fakeServer({ version: "old", root: ROOT });
    const { code, stdout, stderr } = await refused("ask");
    expect(code).toBe(1);
    expect(stderr).toMatch(/problem\(s\)/);
    expect(stdout).toMatch(/restarted the board server/);
    expect(exited(stale)).toBe(true);
    expect(await ping()).toMatchObject({ version: codeVersion(), root: ROOT });
    const { stdout: status } = await run("status", "--all");
    expect(status).toBe("");
  });

  it("starts no server when none runs", async () => {
    const { code } = await refused("ask");
    expect(code).toBe(1);
    expect(await ping()).toBeUndefined();
  });

  it("leaves the server alone under board check", async () => {
    const stale = await fakeServer({ version: "old", root: ROOT });
    const { code, stdout } = await refused("check");
    expect(code).toBe(1);
    expect(stdout).not.toMatch(/restarted/);
    expect(exited(stale)).toBe(false);
  });
});

describe("board ask tab names", () => {
  it("refuses a board whose title names another live file's tab", async () => {
    writeFileSync(join(dir, "a.md"), "# Task A\n");
    writeFileSync(join(dir, "b.md"), "# Task A\n");
    await run("ask", join(dir, "a.md"), "--session", "s1");
    const e = await run("ask", join(dir, "b.md"), "--session", "s2").then(
      () => expect.fail("board ask accepted a duplicate tab name"),
      (e: { code: number; stderr: string }) => e,
    );
    expect(e.code).toBe(1);
    expect(e.stderr).toMatch(/tab "Task A" already shows .*a\.md/);
    const { stdout } = await run("ask", join(dir, "b.md"), "--session", "s2", "--tab", "Task B");
    expect(stdout).toMatch(/posted b\.md/);
  });
});

describe("codeVersion", () => {
  it("changes when a source file, a page file, or the installed dependencies change", () => {
    const root = mkdtempSync(join(tmpdir(), "board-root-"));
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "web"));
    mkdirSync(join(root, "node_modules/.pnpm"), { recursive: true });
    writeFileSync(join(root, "src/a.ts"), "one");
    const first = codeVersion(root);
    expect(codeVersion(root)).toBe(first);
    writeFileSync(join(root, "src/a.ts"), "two");
    const second = codeVersion(root);
    expect(second).not.toBe(first);
    writeFileSync(join(root, "web/app.js"), "page");
    const third = codeVersion(root);
    expect(third).not.toBe(second);
    writeFileSync(join(root, "node_modules/.pnpm/lock.yaml"), "mermaid: 13");
    const fourth = codeVersion(root);
    expect(fourth).not.toBe(third);
    // Modules live in directories under src/ and web/, so a change there counts too.
    mkdirSync(join(root, "src/blocks"));
    writeFileSync(join(root, "src/blocks/a.ts"), "nested");
    const fifth = codeVersion(root);
    expect(fifth).not.toBe(fourth);
    mkdirSync(join(root, "web/blocks"));
    writeFileSync(join(root, "web/blocks/a.js"), "nested");
    expect(codeVersion(root)).not.toBe(fifth);
  });
});
