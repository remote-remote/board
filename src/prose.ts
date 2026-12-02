import { Marked, type Token } from "marked";
import type { Issue } from "./blocks.ts";

const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * Prose reaches the page through innerHTML, so raw HTML in it would restyle or break every board on the page.
 * Marked emits raw HTML only as `html` tokens, so escaping them here leaves code spans, fences, and links alone.
 */
const prose = new Marked({ renderer: { html: ({ text, block }) => (block ? `<p>${escapeHtml(text.trim())}</p>\n` : escapeHtml(text)) } });

export function renderProse(text: string): string {
  return prose.parse(text, { async: false });
}

const children = (token: Token): Token[] => {
  if (token.type === "list") return token.items;
  if (token.type === "table") return [...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens);
  return "tokens" in token && token.tokens ? token.tokens : [];
};

/** One issue per raw HTML token in a prose segment, at the board line where it starts. */
export function rawHtmlIssues(text: string, startLine: number): Issue[] {
  const issues: Issue[] = [];
  let cursor = 0;
  const walk = (tokens: Token[]) => {
    for (const token of tokens) {
      const at = text.indexOf(token.raw.split("\n")[0], cursor);
      if (at >= 0) cursor = at;
      if (token.type === "html") {
        const line = startLine + text.slice(0, cursor).split("\n").length - 1;
        const first = token.raw.trim().split("\n")[0];
        const tag = first.length > 40 ? `${first.slice(0, 40)}…` : first;
        issues.push({ line, message: `Raw HTML in prose: ${tag}. Write no HTML outside an html block: use markdown, or backticks to show a tag as code` });
      }
      walk(children(token));
      if (at >= 0) cursor = Math.max(cursor, at + token.raw.length);
    }
  };
  walk(prose.lexer(text));
  return issues;
}
