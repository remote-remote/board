/** A fenced block as written: its type, its fence-line attributes, and its body, with the lines it spans. */
export interface RawBlock {
  type: string;
  attrs: Record<string, string>;
  stray: string[];
  body: string;
  /** 1-based line of the opening fence. */
  line: number;
  /** 1-based line of the closing fence, or the last line when the block is never closed. */
  end: number;
  closed: boolean;
}

export type Segment = { kind: "prose"; text: string; line: number } | { kind: "block"; raw: RawBlock };

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})\s*$/;

/** Splits markdown into prose and the fenced blocks whose type `known` accepts. Other fences stay in the prose. */
export function scan(src: string, known: (type: string) => boolean): Segment[] {
  const lines = src.split(/\r?\n/);
  const out: Segment[] = [];
  let prose: string[] = [];
  let proseStart = 1;
  const flush = (next: number) => {
    if (prose.some((l) => l.trim() !== "")) out.push({ kind: "prose", text: prose.join("\n"), line: proseStart });
    prose = [];
    proseStart = next;
  };

  for (let i = 0; i < lines.length; i++) {
    const m = OPEN_FENCE.exec(lines[i]);
    if (!m || (m[1][0] === "`" && m[2].includes("`"))) {
      prose.push(lines[i]);
      continue;
    }
    const fence = m[1];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const c = CLOSE_FENCE.exec(lines[j]);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) break;
    }
    const [type = "", ...rest] = m[2].trim().split(/\s+/);
    if (known(type)) {
      flush(j + 2);
      const { attrs, stray } = parseAttrs(rest.join(" "));
      out.push({
        kind: "block",
        raw: { type, attrs, stray, body: lines.slice(i + 1, j).join("\n"), line: i + 1, end: Math.min(j + 1, lines.length), closed: j < lines.length },
      });
    } else {
      prose.push(...lines.slice(i, j + 1));
    }
    i = j;
  }
  flush(lines.length + 1);
  return out;
}

/** One fence-line word: `key=value`, `key="quoted value"`, or a stray word. */
export const ATTR = /([A-Za-z][\w-]*)=("([^"]*)"|\S+)|(\S+)/g;

export function parseAttrs(info: string): { attrs: Record<string, string>; stray: string[] } {
  const attrs: Record<string, string> = {};
  const stray: string[] = [];
  for (const m of info.matchAll(ATTR)) {
    if (m[4] !== undefined) stray.push(m[4]);
    else attrs[m[1]] = m[3] ?? m[2];
  }
  return { attrs, stray };
}
