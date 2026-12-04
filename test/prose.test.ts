import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkBoard } from "../src/format/check.ts";
import { renderProse } from "../src/format/prose.ts";

const fence = "```";
const check = async (src: string) => (await checkBoard(src, join("/tmp", "board.md"))).issues.map((i) => `${i.line}: ${i.message}`);

describe("renderProse", () => {
  it("escapes raw HTML blocks and inline tags", () => {
    const html = renderProse("Some <b>bold</b> text.\n\n<script>alert(1)</script>\n\n<style>body { display: none }</style>\n\n<div>unclosed");
    expect(html).not.toMatch(/<(b|script|style|div)\b/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;style&gt;body { display: none }&lt;/style&gt;");
    expect(html).toContain("Some &lt;b&gt;bold&lt;/b&gt; text.");
    expect(html).toContain("&lt;div&gt;unclosed");
  });

  it("escapes attributes that would run script", () => {
    expect(renderProse('<img src=x onerror="alert(1)">')).not.toContain("<img");
  });

  it.each([
    ["inline", "[click](javascript:alert(1))"],
    ["mixed case", "[click](JaVaScRiPt:alert(1))"],
    ["entity in the scheme", "[click](jav&#x61;script:alert(1))"],
    ["decimal entity without a semicolon", "[click](&#106avascript:alert(1))"],
    ["named entity colon", "[click](javascript&colon;alert(1))"],
    ["leading space entity", "[click](&#x20;javascript:alert(1))"],
    ["reference", "[click][r]\n\n[r]: javascript:alert(1)"],
    ["data", "[click](data:text/html,x)"],
    ["vbscript", "[click](vbscript:x)"],
    ["unknown scheme", "[click](foo:bar)"],
  ])("renders a %s link with an unsafe URL as its text", (_, src) => {
    const html = renderProse(src);
    expect(html).not.toMatch(/<a\b|href=/);
    expect(html).toContain("click");
  });

  it("renders an autolink with an unsafe URL as text", () => {
    const html = renderProse("<javascript:alert(1)>");
    expect(html).not.toMatch(/<a\b|href=/);
    expect(html).toContain("javascript:alert(1)");
  });

  it("renders an image with an unsafe URL as its alt text", () => {
    const html = renderProse("![chart](javascript:alert(1)) ![x](data:image/svg+xml,y)");
    expect(html).not.toMatch(/<img\b|src=/);
    expect(html).toContain("chart");
  });

  it("keeps http, https, mailto, and relative links and images", () => {
    const html = renderProse("[a](https://x.com) [b](http://x.com) [c](mailto:a@b.c) [d](/rel) [e](#top) [f](./x:y) [g](?q=1) ![i](https://x.com/i.png)");
    for (const href of ["https://x.com", "http://x.com", "mailto:a@b.c", "/rel", "#top", "./x:y", "?q=1"]) expect(html).toContain(`href="${href}"`);
    expect(html).toContain('<img src="https://x.com/i.png" alt="i">');
  });

  it("keeps markdown, code spans, fenced code, and autolinks as before", () => {
    const html = renderProse(`**bold** and \`<kbd>\`\n\n${fence}html\n<p>x</p>\n${fence}\n\n<https://example.com>`);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>&lt;kbd&gt;</code>");
    expect(html).toContain("&lt;p&gt;x&lt;/p&gt;");
    expect(html).toContain('<a href="https://example.com">https://example.com</a>');
  });
});

describe("raw HTML check", () => {
  it("reports each raw HTML tag in prose at its board line", async () => {
    const src = ["# Board", "", "Text with <b>bold</b>.", "", `${fence}decision id=d`, "question: Q?", "options:", "  - a: A", "  - b: B", fence, "", "<script>alert(1)</script>"].join("\n");
    expect(await check(src)).toEqual([
      expect.stringMatching(/^3: Raw HTML in prose: <b>/),
      expect.stringMatching(/^3: Raw HTML in prose: <\/b>/),
      expect.stringMatching(/^12: Raw HTML in prose: <script>/),
    ]);
  });

  it("reports a raw tag at its own line when the same tag appears earlier as code", async () => {
    const src = ["Use `<b>` to bold.", "", "Then <b>x</b>", "", `${fence}js`, "<div>", fence, "", "<div>raw</div>"].join("\n");
    expect(await check(src)).toEqual([
      expect.stringMatching(/^3: Raw HTML in prose: <b>/),
      expect.stringMatching(/^3: Raw HTML in prose: <\/b>/),
      expect.stringMatching(/^9: Raw HTML in prose: <div>raw<\/div>/),
    ]);
  });

  it("reports a raw tag at its own line when the same tag appears earlier escaped or in a link", async () => {
    expect(await check("Write \\<b> literally.\n\nThen <b>x</b>")).toEqual([
      expect.stringMatching(/^3: Raw HTML in prose: <b>/),
      expect.stringMatching(/^3: Raw HTML in prose: <\/b>/),
    ]);
    expect(await check("[link](http://a.com/<b>)\nmore <b>z</b>")).toEqual([
      expect.stringMatching(/^2: Raw HTML in prose: <b>/),
      expect.stringMatching(/^2: Raw HTML in prose: <\/b>/),
    ]);
  });

  it("reports raw tags inside lists and tables at their lines", async () => {
    const src = ["- `<i>` item", "- <i>raw</i>", "", "| a | b |", "| - | - |", "| `<u>` | <u>c</u> |"].join("\n");
    expect(await check(src)).toEqual([
      expect.stringMatching(/^2: Raw HTML in prose: <i>/),
      expect.stringMatching(/^2: Raw HTML in prose: <\/i>/),
      expect.stringMatching(/^6: Raw HTML in prose: <u>/),
      expect.stringMatching(/^6: Raw HTML in prose: <\/u>/),
    ]);
  });

  it("reports multi-line HTML inside a blockquote at the line where it starts", async () => {
    const src = ["# Board", "", "> Quote", ">", "> <div>", "> x", "> </div>"].join("\n");
    expect(await check(src)).toEqual([expect.stringMatching(/^5: Raw HTML in prose: <div>/)]);
  });

  it("accepts HTML inside code spans, fenced code, and html blocks", async () => {
    const src = `Use \`<br>\` here.\n\n${fence}html\n<p>x</p>\n${fence}\n\n${fence}html title="Card"\n<div>mockup</div>\n${fence}\n\n<https://example.com>`;
    expect(await check(src)).toEqual([]);
  });
});

describe("unsafe URL check", () => {
  it("reports each unsafe link and image URL in prose at its board line", async () => {
    const src = ["# Board", "", "See [x](javascript:alert(1)).", "", "- ![i](data:image/png,x)", "", "[ok](https://x.com) and [r][ref]", "", "[ref]: vbscript:x"].join("\n");
    expect(await check(src)).toEqual([
      expect.stringMatching(/^3: Unsafe link URL in prose: javascript:alert\(1\)\. /),
      expect.stringMatching(/^5: Unsafe image URL in prose: data:image\/png,x\. /),
      expect.stringMatching(/^7: Unsafe link URL in prose: vbscript:x\. /),
    ]);
  });

  it("accepts http, https, mailto, and relative links", async () => {
    expect(await check("[a](https://x.com) [b](mailto:a@b.c) [c](../x.md) <https://y.com>")).toEqual([]);
  });
});
