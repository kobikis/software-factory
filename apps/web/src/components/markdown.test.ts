import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, webLink, type LinkRenderer } from "./markdown";

const noLinks: LinkRenderer = () => undefined;
const render = (source: string, renderLink: LinkRenderer = noLinks) => renderToStaticMarkup(createElement(Markdown, { source, renderLink }));

describe("rendering a Brain page's Markdown", () => {
  it("renders headings and paragraphs, keeping a paragraph's line breaks", () => {
    const html = render("## Grilling transcript\n\nWhat the factory knows.\nAcross Orders.");
    expect(html).toMatch(/<h2[^>]*>Grilling transcript<\/h2>/);
    expect(html).toMatch(/<p[^>]*>What the factory knows.<br\/>\s*Across Orders.<\/p>/);
  });

  it("renders bulleted, numbered and nested lists", () => {
    const html = render("- Tickets\n  - #1 Saved settings\n- Cost\n\n3. Third\n4. Fourth");
    expect(html).toMatch(/<ul[^>]*>[\s\S]*Tickets[\s\S]*<ul[^>]*>[\s\S]*#1 Saved settings/);
    expect(html).toMatch(/<ol start="3"/);
  });

  it("names a task list's boxes, so a screen reader says whether each item is done", () => {
    const html = render("- [ ] Write the tests\n- [x] Agree the seams");
    expect(html).toMatch(/<input type="checkbox" disabled="" aria-label="Not done"[^>]*\/>\s*Write the tests/);
    expect(html).toMatch(/<input type="checkbox" disabled="" aria-label="Done"[^>]*checked=""[^>]*\/>\s*Agree the seams/);
  });

  it("renders GitHub tables with their alignment, strikethrough and code", () => {
    const html = render("| Role | Cost |\n| :-- | --: |\n| PM | $1.03 |\n\n~~old~~ and `npm test`\n\n```\nnpm run check\n```");
    expect(html).toMatch(/<th scope="col"[^>]*style="text-align:left"[^>]*>Role<\/th>/);
    expect(html).toMatch(/<td[^>]*style="text-align:right"[^>]*>\$1.03<\/td>/);
    expect(html).toContain("<del>old</del>");
    expect(html).toMatch(/<code[^>]*>npm test<\/code>/);
    expect(html).toMatch(/<pre[^>]*><code[^>]*>npm run check\n<\/code><\/pre>/);
  });

  it("keeps raw HTML as text", () => {
    const html = render('Hello <script>alert("x")</script> <b>bold</b>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("links only what the link renderer returns, and shows the words otherwise", () => {
    const renderLink: LinkRenderer = (href, content: ReactNode) => (href.startsWith("/") ? createElement("a", { href: `/brain${href}` }, content) : undefined);
    const html = render("[Dossier](/dossiers/a.md) and [elsewhere](javascript:alert(1))", renderLink);
    expect(html).toContain('<a href="/brain/dossiers/a.md">Dossier</a>');
    expect(html).toContain("elsewhere");
    expect(html).not.toContain("javascript:");
  });

  it("shows an image as its alt text, without loading it", () => {
    const html = render("![a chart](https://example.com/x.png)");
    expect(html).toContain("a chart");
    expect(html).not.toContain("<img");
  });
});

describe("rendering agent and Assistant text, which may carry what it read in mail and web pages", () => {
  const hostile = [
    "Here is **what I found**:",
    "",
    "- [the docs](https://example.com/docs)",
    "- [write to Dana](mailto:dana@example.com)",
    "- [run me](javascript:alert(1)) and [a data link](data:text/html,<script>alert(1)</script>) and [a page here](/settings)",
    "",
    "![tracking pixel](https://evil.example/pixel.png?q=secret)",
    '<img src="https://evil.example/x.png" onerror="alert(1)"> <a href="https://evil.example">raw</a>',
  ].join("\n");
  const html = render(hostile, webLink);

  it("links only http, https and mailto addresses, each in a new tab without telling the page who opened it", () => {
    expect(html).toContain('<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('<a href="mailto:dana@example.com" target="_blank" rel="noopener noreferrer"');
    expect(html.match(/<a /g)).toHaveLength(2);
  });

  it("shows a javascript:, data: or relative link as its words alone", () => {
    expect(html).toContain("run me");
    expect(html).toContain("a data link");
    expect(html).toContain("a page here");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="data:');
    expect(html).not.toContain('href="/settings"');
  });

  it("loads no image, showing a Markdown image as its alt text, and keeps raw HTML as text", () => {
    expect(html).not.toContain("<img");
    expect(html).not.toContain("evil.example/pixel.png");
    expect(html).toContain("tracking pixel");
    expect(html).toContain("&lt;img src=");
    expect(html).toContain("&lt;a href=");
    expect(html).toMatch(/<strong[^>]*>what I found<\/strong>/);
  });

  it("refuses links whose scheme hides behind case or spaces", () => {
    for (const href of ["JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "vbscript:x", "file:///etc/passwd", "//evil.example/x"]) {
      expect(webLink(href, "x"), href).toBeUndefined();
    }
  });

  it("has a compact variant for chat bubbles, log lines and Inbox rows: headings no bigger than the text, and tight spacing", () => {
    const compact = renderToStaticMarkup(createElement(Markdown, { source: "# Answer\n\nOne line.", renderLink: webLink, compact: true }));
    expect(compact).toMatch(/<p class="[^"]*font-semibold[^"]*">Answer<\/p>/);
    expect(compact).not.toMatch(/\btext-(base|lg|xl)\b|\bmt-[45]\b|\bgap-3\b/);
  });

  it("adds no headings to the page's outline in the compact variant: a heading an agent wrote is a bold line", () => {
    const compact = renderToStaticMarkup(createElement(Markdown, { source: "# Trip\n\n## Day 1\n\n###### Notes", renderLink: webLink, compact: true }));
    expect(compact).not.toMatch(/<h[1-6]/);
    expect(compact).toContain("Trip");
    expect(compact).toContain("Day 1");
  });

  it("keeps the angle brackets of an address written as <dana@example.com>, as mail shows it", () => {
    const html = render("Urgent mail from Dana <dana@example.com>: invoice <https://example.com/i>", webLink);
    expect(html).toMatch(/Dana &lt;<a href="mailto:dana@example.com"[^>]*>dana@example.com<\/a>&gt;: invoice &lt;<a href="https:\/\/example.com\/i"[^>]*>https:\/\/example.com\/i<\/a>&gt;/);
    expect(render("[Dana](mailto:dana@example.com) and https://example.com/bare", webLink)).not.toContain("&lt;");
  });
});
