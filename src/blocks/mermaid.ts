import type { Mermaid } from "mermaid";
import { text } from "../format/fields.ts";
import type { BlockDef } from "./def.ts";

/** A diagram: Mermaid source the page draws with the Mermaid browser build. */
export interface MermaidBlock {
  type: "mermaid";
  title?: string;
  source: string;
  /** 1-based line of the source's first line. */
  sourceLine: number;
}

export const mermaid: BlockDef<MermaidBlock> = {
  raw: true,
  fields: { title: text },
  build({ fields, body, bodyLine, at }) {
    if (!body) at("`mermaid` needs diagram source between the fences");
    return { title: fields.title as string | undefined, source: body, sourceLine: bodyLine };
  },
  // Loading Mermaid costs about 100 ms, so only `board ask` parses the diagram, and only when a board has one.
  async check(block) {
    const err = await mermaidError(block.source, block.sourceLine);
    return err ? [{ line: err.line, block: block.id, message: `Mermaid: ${err.message}` }] : [];
  },
};

let loaded: Promise<Mermaid> | undefined;

/**
 * Mermaid's own parser runs in Node, except that some diagram types pass labels through
 * DOMPurify, which has no window here. The check only parses, so a no-op sanitizer is enough.
 * `dompurify` is a direct dependency at Mermaid's version, so this is the instance Mermaid imports.
 * A sequence diagram `box` also asks `window.CSS` whether its first word is a color, see `withWindow`.
 */
function loadMermaid(): Promise<Mermaid> {
  loaded ??= (async () => {
    const { default: DOMPurify } = await import("dompurify");
    if (!DOMPurify.isSupported) Object.assign(DOMPurify, { addHook() {}, sanitize: (s: string) => s });
    return (await import("mermaid")).default;
  })();
  return loaded;
}

const windowStub = { CSS: { supports: () => true } };
let parsing = 0;

/**
 * Runs a parse with a `window` that answers `CSS.supports`, the one browser global a grammar reads.
 * The answer only decides whether a box's first word is its color or part of its title, not whether
 * the source parses. The stub is gone once no parse is running, so nothing else mistakes Node for a browser.
 */
async function withWindow<T>(parse: () => Promise<T>): Promise<T> {
  const g = globalThis as { window?: unknown };
  if (g.window === undefined) g.window = windowStub;
  parsing++;
  try {
    return await parse();
  } finally {
    if (--parsing === 0 && g.window === windowStub) delete g.window;
  }
}

/**
 * Parses diagram source with the Mermaid the page renders with. Returns the first syntax error,
 * with its line in the board file, or undefined when the source parses.
 */
export async function mermaidError(source: string, firstLine: number): Promise<{ line: number; message: string } | undefined> {
  const mermaid = await loadMermaid();
  try {
    await withWindow(() => mermaid.parse(source));
    return undefined;
  } catch (e) {
    // A TypeError or ReferenceError means the parser reached for something only a browser has, not that the diagram is wrong.
    if (e instanceof TypeError || e instanceof ReferenceError) return undefined;
    const lines = parsedLines(source);
    const toBoard = (n: number) => firstLine - 1 + (lines[Math.min(n, lines.length) - 1]?.line ?? 1);
    const raw = e instanceof Error ? e.message : String(e);
    // Jison grammars put the offending token's start in `hash.loc`; their message names the line the lexer stopped on, which can be later.
    const hash = (e as { hash?: { text?: string; loc?: { first_line: number; last_line: number; first_column: number } } }).hash;
    const at = hash?.loc;
    // Some grammars start the token at the line break before it, so nothing of it shows on its first line. An end-of-input or newline token has no text to show and stays where it starts.
    const startsAtLineEnd = at && hash.text?.trim() && at.last_line > at.first_line && lines[at.first_line - 1]?.text.slice(at.first_column).trim() === "";
    const loc = startsAtLineEnd ? at.last_line : at?.first_line;
    // Only a parser error names a line. Other errors can quote the source, whose own text may read "line N".
    const position = /^(Parse error on line|Parsing failed:|Lexical error on line)/.test(raw) ? /\berror on line (\d+)/g : undefined;
    const reported = loc ?? Number(position?.exec(raw)?.[1] ?? 1);
    const rawLines = raw.split("\n").map((l) => l.trim());
    const caret = /^-*\^$/;
    let message = rawLines
      // Jison quotes the source and points at it with a caret line; the board line replaces both.
      .filter((l, i) => l && !caret.test(l) && !caret.test(rawLines[i + 1] ?? ""))
      .join(" ");
    if (position) {
      message = message
        .replace(/^Parse error on line \d+/, `Parse error on line ${reported}`)
        .replace(position, (_, n) => `error on line ${toBoard(Number(n))}`);
    }
    return { line: toBoard(reported), message };
  }
}

// Mermaid's own `directiveRegex`: a `%%{init: ...}%%` directive, which may span lines.
const directive = /%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi;

/**
 * Mermaid drops a leading `---` front matter block, `%%{...}%%` directives, `%%` comment lines
 * (and blank lines just before them), and blank lines at the start before it parses, and its
 * errors count lines in what is left. Returns each line Mermaid parses, with its source line.
 */
function parsedLines(source: string): { line: number; text: string }[] {
  const src = source.split("\n");
  let i = 0;
  if (src[0]?.trim() === "---") {
    const end = src.findIndex((l, j) => j > 0 && l.trim() === "---");
    if (end > 0) i = end + 1;
  }
  // Removing a directive joins the lines it spanned; a NUL per swallowed newline keeps the source line count.
  const rest = src.slice(i).join("\n").replace(directive, (m) => "\0".repeat(m.split("\n").length - 1));
  const kept: { line: number; text: string }[] = [];
  for (const marked of rest.split("\n")) {
    const line = i + 1;
    i += marked.split("\0").length;
    const text = marked.replaceAll("\0", "");
    if (/^\s*%%(?!{)./.test(text)) {
      while (kept.at(-1)?.text.trim() === "") kept.pop();
      continue;
    }
    if (kept.length === 0 && text.trim() === "") continue;
    kept.push({ line, text: kept.length === 0 ? text.trimStart() : text });
  }
  return kept;
}
