import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The checkout this code runs from. */
export const ROOT = join(import.meta.dirname, "..");

/**
 * Identifies the code a server loads at start: the `src/` modules and the installed dependencies, whose files the server
 * caches in memory. `web/` is left out because the server reads it from disk on every request. Content, not the git SHA,
 * so an uncommitted edit or a `pnpm install` counts as a change.
 */
export function codeVersion(root = ROOT): string {
  const hash = createHash("sha1");
  const src = join(root, "src");
  for (const name of readdirSync(src).filter((f) => f.endsWith(".ts")).sort()) hash.update(`${name}\0`).update(readFileSync(join(src, name)));
  try {
    hash.update("\0lock\0").update(readFileSync(join(root, "node_modules/.pnpm/lock.yaml")));
  } catch {}
  return hash.digest("hex").slice(0, 12);
}
