import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join } from "node:path";
import { isAnswerType } from "./blocks.ts";
import { buildView, type View } from "./model.ts";
import { dismissBoard, listBoards, queueKey, sendMessage, sendQueued, setQueued, type AnswerValue } from "./store.ts";
import { codeVersion, ROOT } from "./version.ts";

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

/** Packages whose variable-weight faces, upright and italic, make up /vendor/fonts.css. Both are under the SIL OFL 1.1. */
const FONT_PACKAGES = ["@fontsource-variable/inter", "@fontsource-variable/jetbrains-mono"];
let fonts: { css: Buffer; etag: string; files: Map<string, string> } | undefined;

/** One stylesheet for every bundled face, with URLs under /vendor/fonts/ and each font's copyright and license up top. */
function fontBundle() {
  if (fonts) return fonts;
  const require = createRequire(import.meta.url);
  const files = new Map<string, string>();
  const notices: string[] = [];
  const faces: string[] = [];
  for (const pkg of FONT_PACKAGES) {
    const dir = dirname(require.resolve(`${pkg}/LICENSE`));
    notices.push(readFileSync(join(dir, "LICENSE"), "utf8").split("\n")[0].replace(/ \S+\.ttf: .*/, ""));
    for (const sheet of ["wght.css", "wght-italic.css"])
      faces.push(
        readFileSync(join(dir, sheet), "utf8").replace(/url\(\.\/files\/([\w.-]+\.woff2)\)/g, (_, file: string) => {
          files.set(file, join(dir, "files", file));
          return `url(/vendor/fonts/${file})`;
        }),
      );
  }
  const header = `/* Bundled fonts, licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org).\n${notices.map((n) => `   ${n}`).join("\n")}\n   The full license ships in each package's LICENSE file. */\n`;
  const css = Buffer.from(header + faces.join("\n"));
  fonts = { css, etag: etag(css), files };
  return fonts;
}

function fontFile(name: string) {
  const path = fontBundle().files.get(name);
  if (!path) return undefined;
  let hit = vendorCache.get(path);
  if (!hit) {
    const content = readFileSync(path);
    hit = { content, etag: etag(content) };
    vendorCache.set(path, hit);
  }
  return hit;
}

export function serve(port: number) {
  const version = codeVersion();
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
      if (req.method === "GET" && url.pathname === "/api/ping") return json(res, 200, { board: true, pid: process.pid, version, root: ROOT });
      if (req.method === "GET" && url.pathname === "/api/state") {
        refresh();
        return json(res, 200, view);
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(`event: version\ndata: ${version}\n\n`);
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
      if (req.method === "POST" && url.pathname === "/api/message") {
        const b = (await body(req)) as { board?: string; text?: string };
        const entry = listBoards().find((e) => e.id === b.board);
        const text = b.text?.trim();
        if (!entry || !text) return json(res, 400, { error: !entry ? "no such board" : "empty message" });
        if (buildView().tabs.find((t) => t.id === entry.id)?.ended) return json(res, 409, { error: "the board's session has ended" });
        const sent = sendMessage(entry, text);
        refresh();
        return json(res, 200, { id: sent.id });
      }
      if (req.method === "POST" && url.pathname === "/api/send") {
        const types = new Map<string, string>();
        const live = new Set<string>();
        for (const bd of buildView().tabs) {
          if (bd.ended) continue;
          live.add(bd.id);
          for (const seg of bd.segments)
            if (seg.kind === "block" && seg.block.id && isAnswerType(seg.block.type)) types.set(queueKey(bd.id, seg.block.id), seg.block.type);
        }
        const sent = sendQueued(listBoards().filter((b) => live.has(b.id)), types);
        refresh();
        return json(res, 200, { sent: sent.length });
      }
      if (req.method === "POST" && url.pathname === "/api/dismiss") {
        const b = (await body(req)) as { board: string };
        const dismissed = dismissBoard(b.board);
        refresh();
        return json(res, 200, { ok: true, dismissed });
      }
      if (req.method === "GET" && url.pathname === "/vendor/fonts.css") return cached(req, res, "text/css", fontBundle().css, fontBundle().etag);
      if (req.method === "GET" && url.pathname.startsWith("/vendor/fonts/")) {
        const font = fontFile(url.pathname.slice("/vendor/fonts/".length));
        if (!font) return json(res, 404, { error: "not found" });
        // html blocks render in sandboxed frames with an opaque origin, and font loads are CORS requests.
        return cached(req, res, "font/woff2", font.content, font.etag, { "access-control-allow-origin": "*" });
      }
      if (req.method === "GET" && url.pathname.startsWith("/vendor/")) {
        const name = url.pathname.slice("/vendor/".length);
        if (!Object.hasOwn(VENDOR, name)) return json(res, 404, { error: "not found" });
        const { content, etag } = vendorFile(name);
        return cached(req, res, TYPES[extname(name)], content, etag);
      }
      if (req.method === "GET") {
        const path = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        if (!/^[\w.-]+$/.test(path)) return json(res, 404, { error: "not found" });
        let content: Buffer;
        try {
          content = readFileSync(join(WEB, path));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") return json(res, 404, { error: "not found" });
          throw e;
        }
        return cached(req, res, TYPES[extname(path)] ?? "application/octet-stream", content, etag(content));
      }
      json(res, 404, { error: "not found" });
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`board on http://127.0.0.1:${port}`));
  return server;
}

/** `no-cache` makes the browser revalidate every load, so a changed file reaches the next page load; on loopback a 304 costs nothing. */
function cached(req: IncomingMessage, res: ServerResponse, type: string, content: Buffer, tag: string, extra: Record<string, string> = {}) {
  const headers = { "cache-control": "no-cache", ...extra };
  if (req.headers["if-none-match"] === tag) {
    res.writeHead(304, { etag: tag, ...headers });
    return res.end();
  }
  res.writeHead(200, { "content-type": type, etag: tag, ...headers });
  return res.end(content);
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
