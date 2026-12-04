import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { text } from "../format/fields.ts";
import type { BlockDef } from "./def.ts";

/** A mockup: raw HTML the page renders in a sandboxed frame, from the body or from a `path=` file. */
export interface Html {
  type: "html";
  title?: string;
  html: string;
  /** A file to read the markup from, in place of a body. The view fills `html` from it. */
  path?: string;
}

export const html: BlockDef<Html> = {
  raw: true,
  fields: { title: text, path: text },
  build({ fields, body, at }) {
    const path = fields.path as string | undefined;
    if (path !== undefined) {
      if (body) at("`html` takes either markup between the fences or `path=`, not both");
    } else if (!body) at("`html` needs markup between the fences or a `path=` to a file");
    const load = networkLoad(body);
    if (load) at(`\`html\` ${load}`);
    return { title: fields.title as string | undefined, html: body, path };
  },
  // The file's content keys the page's frame, so an edited file gets a new frame. No answer block reads this hash.
  load(block, { baseDir }) {
    if (block.path === undefined) return {};
    const r = readHtml(block.path, baseDir);
    return r.ok ? { fill: { html: r.html }, seen: r.html } : { data: { error: r.error }, error: r.error };
  },
};

/** A resource the browser would fetch: a src, srcset, poster, data, or href on a loading tag, a background attribute, a CSS url(), or an @import. A plain link is not a load. */
const NETWORK_LOAD = /<(?:script|link|img|iframe|source|video|audio|embed|object|image|use|input)\b[^>]*?(?<![\w-])(?:src|srcset|href|data|poster)\s*=\s*["']?(?:https?:)?\/\/[^\s"'>]*|<[a-z][\w-]*\b[^>]*?(?<![\w-])background\s*=\s*["']?(?:https?:)?\/\/[^\s"'>]*|url\(\s*["']?(?:https?:)?\/\/[^\s"')]*|@import\s+(?:url\()?\s*["']?(?:https?:)?\/\/[^\s"';)]*/i;

/** Why `board ask` refuses this markup, or undefined when it loads nothing from the network. */
export function networkLoad(html: string): string | undefined {
  const load = NETWORK_LOAD.exec(html);
  return load ? `loads \`${load[0].trim()}\` from the network, which the page blocks; inline the CSS, scripts, and images (data: URLs)` : undefined;
}

/** Reads a `path=` file and refuses markup that loads from the network. The page and `board ask` both read it, so it is never cached, and an edit after `ask` shows the same message on the page. */
export function readHtml(path: string, baseDir: string): { ok: true; html: string } | { ok: false; error: string } {
  const full = resolve(baseDir, path);
  try {
    if (!existsSync(full)) return { ok: false, error: `no such file: ${full}` };
    if (!statSync(full).isFile()) return { ok: false, error: `not a file: ${full}` };
    const html = readFileSync(full, "utf8").trim();
    if (!html) return { ok: false, error: `${path} is empty; write the mockup's markup in it` };
    const load = networkLoad(html);
    return load ? { ok: false, error: `${path} ${load}` } : { ok: true, html };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
