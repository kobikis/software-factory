import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./markdown";

const text = (value: string) => ({ type: "text", text: value });

describe("reading a Brain page's Markdown", () => {
  it("reads headings and paragraphs, keeping a paragraph's line breaks", () => {
    expect(parseMarkdown("## Grilling transcript\n\nWhat the factory knows.\nAcross Orders.\n\n### 1. PM, today")).toEqual([
      { type: "heading", level: 2, content: [text("Grilling transcript")] },
      { type: "paragraph", content: [text("What the factory knows."), { type: "break" }, text("Across Orders.")] },
      { type: "heading", level: 3, content: [text("1. PM, today")] },
    ]);
  });

  it("reads bulleted and numbered lists, with an item's indented lines inside it", () => {
    expect(parseMarkdown("- Order: o-1\n- Started: today\n\n1. Who is this for?\n   Recommended: Everyone.\n2. Which browsers?")).toEqual([
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [[{ type: "paragraph", content: [text("Order: o-1")] }], [{ type: "paragraph", content: [text("Started: today")] }]],
      },
      {
        type: "list",
        ordered: true,
        start: 1,
        items: [
          [{ type: "paragraph", content: [text("Who is this for?"), { type: "break" }, text("Recommended: Everyone.")] }],
          [{ type: "paragraph", content: [text("Which browsers?")] }],
        ],
      },
    ]);
  });

  it("nests a list indented under an item", () => {
    expect(parseMarkdown("- Tickets\n  - #1 Saved settings\n- Cost")).toEqual([
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [
          [
            { type: "paragraph", content: [text("Tickets")] },
            { type: "list", ordered: false, start: 1, items: [[{ type: "paragraph", content: [text("#1 Saved settings")] }]] },
          ],
          [{ type: "paragraph", content: [text("Cost")] }],
        ],
      },
    ]);
  });

  it("keeps fenced code exactly as written, and reads quotes and rules", () => {
    expect(parseMarkdown("```json\n[1, *2*]\n\n  done\n```\n> Quoted **owner**\n> words\n\n---")).toEqual([
      { type: "code", lang: "json", text: "[1, *2*]\n\n  done" },
      {
        type: "quote",
        blocks: [{ type: "paragraph", content: [text("Quoted "), { type: "strong", content: [text("owner")] }, { type: "break" }, text("words")] }],
      },
      { type: "rule" },
    ]);
  });

  it("reads a pipe table", () => {
    expect(parseMarkdown("| Role | Cost |\n| --- | ---: |\n| PM | $0.40 |\n| Implementer | `$1.20` |")).toEqual([
      {
        type: "table",
        align: [undefined, "right"],
        head: [[text("Role")], [text("Cost")]],
        rows: [
          [[text("PM")], [text("$0.40")]],
          [[text("Implementer")], [{ type: "code", text: "$1.20" }]],
        ],
      },
    ]);
  });
});

describe("reading a line's inline Markdown", () => {
  it("reads code, emphasis, strong, strikethrough and links, leaving code spans alone", () => {
    expect(parseMarkdown("1 yes, 2 *no*, __bold__ ~~gone~~ `a *b*` [Canned spec](memory://issues/3)")).toEqual([
      {
        type: "paragraph",
        content: [
          text("1 yes, 2 "),
          { type: "em", content: [text("no")] },
          text(", "),
          { type: "strong", content: [text("bold")] },
          text(" "),
          { type: "del", content: [text("gone")] },
          text(" "),
          { type: "code", text: "a *b*" },
          text(" "),
          { type: "link", href: "memory://issues/3", content: [text("Canned spec")] },
        ],
      },
    ]);
  });

  it("leaves unmatched markers and escaped characters as text", () => {
    expect(parseMarkdown("2 * 3 = 6, snake_case_name, \\*literal\\* and [no link]")).toEqual([
      { type: "paragraph", content: [text("2 * 3 = 6, snake_case_name, *literal* and [no link]")] },
    ]);
  });

  it("links a bare web address, and keeps raw HTML as text", () => {
    expect(parseMarkdown("See https://github.com/kobikis/app/pull/7. <script>alert(1)</script>")).toEqual([
      {
        type: "paragraph",
        content: [
          text("See "),
          { type: "link", href: "https://github.com/kobikis/app/pull/7", content: [text("https://github.com/kobikis/app/pull/7")] },
          text(". <script>alert(1)</script>"),
        ],
      },
    ]);
  });
});
