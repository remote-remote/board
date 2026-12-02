import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { isAnswerType } from "./blocks.ts";
import { buildView, type View } from "./model.ts";
import { dismissBoard, listBoards, queueKey, sendQueued, setQueued, type AnswerValue } from "./store.ts";

const WEB = join(import.meta.dirname, "..", "web");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const POLL_MS = 500;
/** Third-party browser files, served from node_modules so the page works offline. */
const VENDOR: Record<string, string> = { "mermaid.min.js": "mermaid/dist/mermaid.min.js" };
const vendorCache = new Map<string, { content: Buffer; etag: string }>();

function vendorFile(name: string) {
  let hit = vendorCache.get(name);
  if (!hit) {
    const content = readFileSync(createRequire(import.meta.url).resolve(VENDOR[name]));
    hit = { content, etag: etag(content) };
    vendorCache.set(name, hit);
  }
  return hit;
}

export function serve(port: number) {
  const clients = new Set<ServerResponse>();
  let view: View = buildView();
  let viewJson = JSON.stringify(view);

  const refresh = () => {
    try {
      const next = buildView();
      const json = JSON.stringify(next);
      if (json === viewJson) return;
      view = next;
      viewJson = json;
      for (const c of clients) c.write(`data: ${json}\n\n`);
    } catch (e) {
      console.error("refresh failed:", e);
    }
  };
  setInterval(refresh, POLL_MS).unref();

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    try {
      if (req.method === "GET" && url.pathname === "/api/ping") return json(res, 200, { board: true, pid: process.pid });
      if (req.method === "GET" && url.pathname === "/api/state") {
        refresh();
        return json(res, 200, view);
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(`data: ${viewJson}\n\n`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/queue") {
        const b = (await body(req)) as { board: string; block: string; value: AnswerValue | null; note?: string; hash?: string };
        if (b.value === null) setQueued({ board: b.board, block: b.block, value: null });
        else setQueued({ board: b.board, block: b.block, value: b.value, note: b.note, hash: b.hash!, queuedAt: new Date().toISOString() });
        refresh();
        return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/send") {
        const types = new Map<string, string>();
        for (const s of view.sessions)
          for (const bd of s.boards)
            for (const seg of bd.segments)
              if (seg.kind === "block" && seg.block.id && isAnswerType(seg.block.type)) types.set(queueKey(bd.id, seg.block.id), seg.block.type);
        const sent = sendQueued(listBoards(), types);
        refresh();
        return json(res, 200, { sent: sent.length });
      }
      if (req.method === "POST" && url.pathname === "/api/dismiss") {
        const b = (await body(req)) as { board: string };
        const dismissed = dismissBoard(b.board);
        refresh();
        return json(res, 200, { ok: true, dismissed });
      }
      if (req.method === "GET" && url.pathname.startsWith("/vendor/")) {
        const name = url.pathname.slice("/vendor/".length);
        if (!Object.hasOwn(VENDOR, name)) return json(res, 404, { error: "not found" });
        const { content, etag } = vendorFile(name);
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { etag });
          return res.end();
        }
        res.writeHead(200, { "content-type": TYPES[extname(name)], etag });
        return res.end(content);
      }
      if (req.method === "GET") {
        const path = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        if (!/^[\w.-]+$/.test(path)) return json(res, 404, { error: "not found" });
        const content = readFileSync(join(WEB, path));
        res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", etag: etag(content) });
        return res.end(content);
      }
      json(res, 404, { error: "not found" });
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`board on http://127.0.0.1:${port}`));
  return server;
}

function etag(buf: Buffer) {
  return createHash("sha1").update(buf).digest("hex").slice(0, 16);
}

function body(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch (e) {
        reject(e);
      }
    });
  });
}
