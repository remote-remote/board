import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { isAnswerType } from "../blocks/index.ts";
import { runWork } from "../blocks/work.ts";
import { parseBoard } from "../format/parse.ts";
import {
  ROUTES,
  type DismissRequest,
  type DismissResponse,
  type ErrorResponse,
  type MessageRequest,
  type MessageResponse,
  type Ping,
  type QueueRequest,
  type SendResponse,
  type View,
  type WorkRequest,
  type WorkResponse,
} from "../protocol.ts";
import { tabEnded } from "../sessions.ts";
import { dismissBoard, listBoards, queueKey, sendMessage, sendQueued, setQueued } from "../store.ts";
import { codeVersion, ROOT } from "../version.ts";
import { buildView } from "../view.ts";
import { serveStatic } from "./static.ts";

const POLL_MS = 500;
/** How old a diff the page may show. Every other block is read on each poll. */
const DIFF_MAX_AGE_MS = 2000;

type Reply = { status?: number; body: unknown };
type Handler = (body: unknown, req: IncomingMessage) => Reply | Promise<Reply>;

/**
 * A browser sends `Origin` with every POST, and any page the user has open can POST to this port without a preflight.
 * So a request that names an origin must name this server's own. The CLI sends none.
 */
function fromThisPage(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  const port = req.socket.localPort;
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

export function serve(port: number) {
  const version = codeVersion();
  const clients = new Set<ServerResponse>();
  let view: View = { tabs: [], queued: 0 };
  let viewJson = "";

  /** Rebuilds the view and pushes it to every open page when it changed. Each request that changes state calls it, so the page hears at once. */
  const refresh = () => {
    try {
      const next = buildView({ skipEnded: true, maxAgeMs: DIFF_MAX_AGE_MS });
      const json = JSON.stringify(next);
      if (json === viewJson) return;
      view = next;
      viewJson = json;
      for (const c of clients) c.write(`data: ${json}\n\n`);
    } catch (e) {
      console.error("refresh failed:", e);
    }
  };
  refresh();
  // Nothing is watched: the poll re-reads every board and what its blocks name. With no page open there is nobody to tell.
  setInterval(() => clients.size && refresh(), POLL_MS).unref();

  const error = (status: number, message: string): Reply => ({ status, body: { error: message } satisfies ErrorResponse });

  /** The protocol's JSON routes. `ROUTES.events` is the one route that is not a single reply, so it is handled below. */
  const api: Record<string, Handler> = {
    [`GET ${ROUTES.ping}`]: () => ({ body: { board: true, pid: process.pid, version, root: ROOT } satisfies Ping }),
    [`GET ${ROUTES.state}`]: () => {
      refresh();
      return { body: view };
    },
    [`POST ${ROUTES.queue}`]: (body) => {
      const b = body as QueueRequest;
      if (b.value === null) setQueued({ board: b.board, block: b.block, value: null });
      else setQueued({ board: b.board, block: b.block, value: b.value, note: b.note, hash: b.hash!, queuedAt: new Date().toISOString() });
      refresh();
      return { body: { ok: true } };
    },
    [`POST ${ROUTES.message}`]: (body) => {
      const b = body as Partial<MessageRequest>;
      const entry = listBoards().find((e) => e.id === b.board);
      const text = b.text?.trim();
      if (!entry || !text) return error(400, !entry ? "no such board" : "empty message");
      if (tabEnded(entry)) return error(409, "the board's session has ended");
      const sent = sendMessage(entry, text);
      refresh();
      return { body: { id: sent.id } satisfies MessageResponse };
    },
    [`POST ${ROUTES.send}`]: () => {
      refresh();
      const types = new Map<string, string>();
      const live = new Set<string>();
      for (const bd of view.tabs) {
        if (bd.ended) continue;
        live.add(bd.id);
        for (const seg of bd.segments)
          if (seg.kind === "block" && seg.block.id && isAnswerType(seg.block.type)) types.set(queueKey(bd.id, seg.block.id), seg.block.type);
      }
      const sent = sendQueued(listBoards().filter((b) => live.has(b.id)), types);
      refresh();
      return { body: { sent: sent.length } satisfies SendResponse };
    },
    [`POST ${ROUTES.work}`]: async (body, req) => {
      if (!fromThisPage(req)) return error(403, "work items change only from the board page");
      const b = body as Partial<WorkRequest>;
      const entry = listBoards().find((e) => e.id === b.board);
      if (!entry) return error(400, "no such board");
      if (tabEnded(entry)) return error(409, "the board's session has ended");
      const seg = parseBoard(readFileSync(entry.file, "utf8")).segments.find((s) => s.kind === "block" && s.block.line === b.line);
      const block = seg?.kind === "block" && (seg.block.type === "timeline" || seg.block.type === "cards") ? seg.block : undefined;
      if (!block) return error(409, "no timeline or cards block on that line; the board changed");
      const result = await runWork(block, dirname(entry.file), b);
      refresh();
      return result.ok ? { body: { ok: true } satisfies WorkResponse } : error(result.status, result.error);
    },
    [`POST ${ROUTES.dismiss}`]: (body) => {
      const dismissed = dismissBoard((body as DismissRequest).board);
      refresh();
      return { body: { ok: true, dismissed } satisfies DismissResponse };
    },
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    try {
      if (req.method === "GET" && url.pathname === ROUTES.events) {
        refresh();
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(`event: version\ndata: ${version}\n\n`);
        res.write(`data: ${viewJson}\n\n`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      const handler = api[`${req.method} ${url.pathname}`];
      if (handler) {
        const { status = 200, body } = await handler(req.method === "POST" ? await readBody(req) : undefined, req);
        return json(res, status, body);
      }
      if (req.method === "GET" && serveStatic(req, res, url.pathname)) return;
      json(res, 404, { error: "not found" });
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`board on http://127.0.0.1:${port}`));
  return server;
}

function readBody(req: IncomingMessage): Promise<unknown> {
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
