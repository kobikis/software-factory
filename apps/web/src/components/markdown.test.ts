import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, type LinkRenderer } from "./markdown";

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
