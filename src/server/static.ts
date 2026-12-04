import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";

/** Everything the server serves that is a file: the page in `web/`, and the browser files and fonts it takes from `node_modules`. */

const WEB = join(import.meta.dirname, "../..", "web");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
/** Third-party browser files, served from node_modules so the page works offline. */
const VENDOR: Record<string, string> = { "mermaid.min.js": "mermaid/dist/mermaid.min.js" };
const vendorCache = new Map<string, { content: Buffer; etag: string }>();

function cachedFile(path: string) {
  let hit = vendorCache.get(path);
  if (!hit) {
    const content = readFileSync(path);
    hit = { content, etag: etag(content) };
    vendorCache.set(path, hit);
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

/** Answers a GET for a static file, or returns false when the path names none. */
export function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  if (pathname === "/vendor/fonts.css") return cached(req, res, "text/css", fontBundle().css, fontBundle().etag);
  if (pathname.startsWith("/vendor/fonts/")) {
    const path = fontBundle().files.get(pathname.slice("/vendor/fonts/".length));
    if (!path) return false;
    const font = cachedFile(path);
    // html blocks render in sandboxed frames with an opaque origin, and font loads are CORS requests.
    return cached(req, res, "font/woff2", font.content, font.etag, { "access-control-allow-origin": "*" });
  }
  if (pathname.startsWith("/vendor/")) {
    const name = pathname.slice("/vendor/".length);
    if (!Object.hasOwn(VENDOR, name)) return false;
    const { content, etag } = cachedFile(createRequire(import.meta.url).resolve(VENDOR[name]));
    return cached(req, res, TYPES[extname(name)], content, etag);
  }
  // `web/` is read on every request, so an edit to the page needs no restart to be served.
  const path = webFile(pathname);
  if (!path) return false;
  let content: Buffer;
  try {
    content = readFileSync(join(WEB, path));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR") return false;
    throw e;
  }
  return cached(req, res, TYPES[extname(path)] ?? "application/octet-stream", content, etag(content));
}

/** The path under `web/` a request names, or undefined. No segment starts with a dot, so a name cannot climb out or reach a dotfile. */
export function webFile(pathname: string): string | undefined {
  const path = pathname === "/" ? "index.html" : pathname.slice(1);
  return /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(path) ? path : undefined;
}

/** `no-cache` makes the browser revalidate every load, so a changed file reaches the next page load; on loopback a 304 costs nothing. */
function cached(req: IncomingMessage, res: ServerResponse, type: string, content: Buffer, tag: string, extra: Record<string, string> = {}): true {
  const headers = { "cache-control": "no-cache", ...extra };
  if (req.headers["if-none-match"] === tag) {
    res.writeHead(304, { etag: tag, ...headers });
    res.end();
    return true;
  }
  res.writeHead(200, { "content-type": type, etag: tag, ...headers });
  res.end(content);
  return true;
}

function etag(buf: Buffer) {
  return createHash("sha1").update(buf).digest("hex").slice(0, 16);
}
