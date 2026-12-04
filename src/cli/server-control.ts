import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "./command.ts";
import { ROUTES, type DismissRequest, type DismissResponse, type Ping } from "../protocol.ts";
import { dismissBoard as dismissInStore, home, port } from "../store.ts";
import { codeVersion, ROOT } from "../version.ts";

/** The CLI's side of the server: finding it, starting it, replacing one that runs other code, and the one request the CLI sends it. */

const origin = () => `http://127.0.0.1:${port()}`;

export const boardUrl = (board?: string) => `${origin()}/${board ? `#board-${board}` : ""}`;

export const serveCommand: Command = async () => {
  const { serve } = await import("../server/index.ts");
  serve(port()).on("error", (e: NodeJS.ErrnoException) => {
    // Two CLIs that both found a stale server each start one, and the one that loses the port exits here.
    if (e.code !== "EADDRINUSE") throw e;
    console.error(`port ${port()} is already served; exiting`);
    process.exit(0);
  });
};

async function ping(): Promise<Ping | undefined> {
  try {
    const r = await fetch(origin() + ROUTES.ping, { signal: AbortSignal.timeout(500) });
    const body = (await r.json()) as Partial<Ping>;
    return body.board === true ? (body as Ping) : undefined;
  } catch {
    return undefined;
  }
}

async function until(test: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 30; i++) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what}; see ${join(home(), "server.log")}`);
}

/** Goes through a running server, which otherwise owns queue.json. */
export async function dismissBoard(id: string): Promise<boolean> {
  if (!(await ping())) return dismissInStore(id);
  const r = await fetch(origin() + ROUTES.dismiss, { method: "POST", body: JSON.stringify({ board: id } satisfies DismissRequest) });
  if (!r.ok) throw new Error(`dismiss failed: ${await r.text()}`);
  return ((await r.json()) as DismissResponse).dismissed;
}

/**
 * Starts a server, or replaces one from this checkout that loaded other code. A server that predates the version check
 * reports no root and counts as this checkout's. The kill targets the stale pid, never the port, so a second CLI racing
 * this one cannot stop the server that replaced it. With `start: false`, it only replaces a stale server.
 */
export async function ensureServer({ start = true } = {}) {
  const running = await ping();
  if (running ? running.version === codeVersion() : !start) return;
  if (running?.root && running.root !== ROOT) {
    console.error(`the server on port ${port()} runs code from ${running.root}, not ${ROOT}; leaving it running`);
    return;
  }
  if (running) {
    try {
      process.kill(running.pid, "SIGTERM");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
    await until(async () => (await ping())?.pid !== running.pid, `server ${running.pid} did not stop`);
    if (await ping()) return; // another CLI already started the new one
  }
  mkdirSync(home(), { recursive: true });
  const log = openSync(join(home(), "server.log"), "a");
  spawn(process.execPath, ["--no-warnings", join(ROOT, "src/cli.ts"), "serve"], {
    detached: true,
    stdio: ["ignore", log, log],
  }).unref();
  await until(async () => !!(await ping()), "server did not start");
  if (running) console.log("restarted the board server, which ran older code");
}
