import { Marked, type Token } from "marked";
import type { Issue } from "./fields.ts";

const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);

/**
 * Whether a link or image URL is relative or uses an allowed scheme, judged as the browser reads the attribute.
 * Marked writes the URL out with its character references intact, so `jav&#x61;script:` would run.
 * A named reference left before the first `/`, `?`, or `#` could spell the scheme, such as `&colon;`, so it counts as unsafe.
 */
export function safeUrl(href: string): boolean {
  const decoded = href
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, dec: string) => String.fromCodePoint(Math.min(Number(dec), 0x10ffff)))
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\x00-\x20]+/, "");
  const head = decoded.split(/[/?#]/, 1)[0];
  if (head.includes("&")) return false;
  const colon = head.indexOf(":");
  return colon < 0 || SAFE_SCHEMES.has(head.slice(0, colon).toLowerCase());
}

/**
 * Prose reaches the page through innerHTML, so raw HTML in it would restyle or break every board on the page.
 * Marked emits raw HTML only as `html` tokens, so escaping them here leaves code spans, fences, and links alone.
 * One page shows every session's boards, so a link or image whose URL is not safe renders as its text.
 */
const prose = new Marked({
  renderer: {
    html: ({ text, block }) => (block ? `<p>${escapeHtml(text.trim())}</p>\n` : escapeHtml(text)),
    link(token) {
      return safeUrl(token.href) ? false : this.parser.parseInline(token.tokens);
    },
    image: (token) => (safeUrl(token.href) ? false : escapeHtml(token.text)),
  },
});

export function renderProse(text: string): string {
  return prose.parse(text, { async: false });
}

const children = (token: Token): Token[] => {
  if (token.type === "list") return token.items;
  if (token.type === "table") return [...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens);
  return "tokens" in token && token.tokens ? token.tokens : [];
};

const clip = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

/** One issue per raw HTML token and per unsafe link or image URL in a prose segment, at the board line where it starts. */
export function proseIssues(text: string, startLine: number): Issue[] {
  const issues: Issue[] = [];
  let cursor = 0;
  const walk = (tokens: Token[]) => {
    for (const token of tokens) {
      const at = text.indexOf(token.raw.split("\n")[0], cursor);
      if (at >= 0) cursor = at;
      const line = startLine + text.slice(0, cursor).split("\n").length - 1;
      if (token.type === "html") {
        const tag = clip(token.raw.trim().split("\n")[0]);
        issues.push({ line, message: `Raw HTML in prose: ${tag}. Write no HTML outside an html block: use markdown, or backticks to show a tag as code` });
      }
      if ((token.type === "link" || token.type === "image") && !safeUrl(token.href)) {
        issues.push({ line, message: `Unsafe ${token.type} URL in prose: ${clip(token.href)}. Use an http, https, or mailto URL, or a relative path` });
      }
      walk(children(token));
      if (at >= 0) cursor = Math.max(cursor, at + token.raw.length);
    }
  };
  walk(prose.lexer(text));
  return issues;
}
