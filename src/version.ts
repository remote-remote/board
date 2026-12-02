import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The checkout this code runs from. */
export const ROOT = join(import.meta.dirname, "..");

/**
 * Identifies the code a server runs: the `src/` modules and the installed dependencies, whose files the server caches in
 * memory, and the page in `web/`. The server reads `web/` from disk on every request, but an open page keeps the code it
 * loaded, and reloads only when it reconnects to a server with another version. Content, not the git SHA, so an
 * uncommitted edit or a `pnpm install` counts as a change.
 */
export function codeVersion(root = ROOT): string {
  const hash = createHash("sha1");
  for (const [dir, ext] of [["src", ".ts"], ["web", ""]]) {
    const path = join(root, dir);
    for (const name of readdirSync(path).filter((f) => f.endsWith(ext)).sort()) hash.update(`${dir}/${name}\0`).update(readFileSync(join(path, name)));
  }
  try {
    hash.update("\0lock\0").update(readFileSync(join(root, "node_modules/.pnpm/lock.yaml")));
  } catch {}
  return hash.digest("hex").slice(0, 12);
}
