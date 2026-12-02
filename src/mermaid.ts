import type { Mermaid } from "mermaid";

let loaded: Promise<Mermaid> | undefined;

/**
 * Mermaid's own parser runs in Node, except that some diagram types pass labels through
 * DOMPurify, which has no window here. The check only parses, so a no-op sanitizer is enough.
 * `dompurify` is a direct dependency at Mermaid's version, so this is the instance Mermaid imports.
 */
function loadMermaid(): Promise<Mermaid> {
  loaded ??= (async () => {
    const { default: DOMPurify } = await import("dompurify");
    if (!DOMPurify.isSupported) Object.assign(DOMPurify, { addHook() {}, sanitize: (s: string) => s });
    return (await import("mermaid")).default;
  })();
  return loaded;
}

/**
 * Parses diagram source with the Mermaid the page renders with. Returns the first syntax error,
 * with its line in the board file, or undefined when the source parses.
 */
export async function mermaidError(source: string, firstLine: number): Promise<{ line: number; message: string } | undefined> {
  const mermaid = await loadMermaid();
  try {
    await mermaid.parse(source);
    return undefined;
  } catch (e) {
    // A TypeError or ReferenceError means the parser reached for something only a browser has, not that the diagram is wrong.
    if (e instanceof TypeError || e instanceof ReferenceError) return undefined;
    const lines = parsedLines(source);
    const toBoard = (n: number) => firstLine - 1 + (lines[Math.min(n, lines.length) - 1] ?? 1);
    const raw = e instanceof Error ? e.message : String(e);
    // Jison grammars put the offending token's start in `hash.loc`; their message names the line the lexer stopped on, which can be later.
    const loc = (e as { hash?: { loc?: { first_line?: number } } }).hash?.loc?.first_line;
    const reported = loc ?? Number(/\bline (\d+)/.exec(raw)?.[1] ?? 1);
    const message = raw
      .split("\n")
      // Jison quotes the source and points at it with a caret line; the board line replaces both.
      .filter((l) => !/^\s*(\.\.\.|-*\^)/.test(l))
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/^Parse error on line \d+/, `Parse error on line ${reported}`)
      .replace(/\bline (\d+)/g, (_, n) => `line ${toBoard(Number(n))}`);
    return { line: toBoard(reported), message };
  }
}

/**
 * Mermaid drops a leading `---` front matter block, `%%` comment lines (and blank lines just
 * before them), and blank lines at the start before it parses, and its errors count lines in
 * what is left. Returns the source line of each line Mermaid parses.
 */
function parsedLines(source: string): number[] {
  const src = source.split("\n");
  let i = 0;
  if (src[0]?.trim() === "---") {
    const end = src.findIndex((l, j) => j > 0 && l.trim() === "---");
    if (end > 0) i = end + 1;
  }
  const kept: number[] = [];
  for (; i < src.length; i++) {
    const text = src[i];
    if (/^\s*%%(?!{)./.test(text)) {
      while (kept.length && src[kept.at(-1)! - 1].trim() === "") kept.pop();
      continue;
    }
    if (kept.length === 0 && text.trim() === "") continue;
    kept.push(i + 1);
  }
  return kept;
}
