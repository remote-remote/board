import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

/** The checkout this code runs from. */
export const ROOT = join(import.meta.dirname, "..");

/**
 * Identifies the code a server runs: every module under `src/` and the installed dependencies, whose files the server
 * caches in memory, and the page under `web/`. The server reads `web/` from disk on every request, but an open page
 * keeps the code it loaded, and reloads only when it reconnects to a server with another version. Content, not the git
 * SHA, so an uncommitted edit or a `pnpm install` counts as a change.
 */
export function codeVersion(root = ROOT): string {
  const hash = createHash("sha1");
  for (const [dir, ext] of [["src", ".ts"], ["web", ""]]) {
    const names = readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(ext))
      .map((f) => relative(root, join(f.parentPath, f.name)))
      .sort();
    for (const name of names) hash.update(`${name}\0`).update(readFileSync(join(root, name)));
  }
  try {
    hash.update("\0lock\0").update(readFileSync(join(root, "node_modules/.pnpm/lock.yaml")));
  } catch {}
  return hash.digest("hex").slice(0, 12);
}
