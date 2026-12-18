import { describe, expect, it } from "vitest";
import { richText, richTextBlocks, richTextMrkdwn } from "./rich-text.ts";
import { type SlackApi, type SlackMessage, withRichText } from "./slack-api.ts";

const section = (...elements: unknown[]) => ({ type: "rich_text_section", elements });
const text = (value: string, style?: Record<string, boolean>) => ({ type: "text", text: value, ...(style && { style }) });

describe("the factory's mrkdwn as rich text", () => {
  it("reads bold, italic, strike and code, and undoes Slack's escapes", () => {
    expect(richText("*Inbox:* Fix &lt;the&gt; _login_ &amp; ~old~ `a && b` flow")).toEqual({
      type: "rich_text",
      elements: [
        section(
          text("Inbox:", { bold: true }),
          text(" Fix <the> "),
          text("login", { italic: true }),
          text(" & "),
          text("old", { strike: true }),
          text(" "),
          text("a && b", { code: true }),
          text(" flow"),
        ),
      ],
    });
  });

  it("leaves snake_case, a lone star and 2 * 3 alone", () => {
    expect(richText("my_snake_case * 2 * 3")).toEqual({ type: "rich_text", elements: [section(text("my_snake_case * 2 * 3"))] });
  });

  it("reads Slack's links, mentions and dates", () => {
    expect(richText("<https://x.example/pr/1|PR #1> for <@UOWNER> at <!date^1796399100^{time}|10:25>, see <https://x.example>").elements).toEqual([
      section(
        { type: "link", url: "https://x.example/pr/1", text: "PR #1" },
        text(" for "),
        { type: "user", user_id: "UOWNER" },
        text(" at "),
        { type: "date", timestamp: 1796399100, format: "{time}", fallback: "10:25" },
        text(", see "),
        { type: "link", url: "https://x.example" },
      ),
    ]);
  });

  it("makes • lines a bullet list and a code block preformatted, exactly as written", () => {
    expect(richText("*Holdout:*\n• *H1* passed\n• H2 failed\n```a &lt; b\n`​`x```\ndone").elements).toEqual([
      section(text("Holdout:", { bold: true })),
      { type: "rich_text_list", style: "bullet", elements: [section(text("H1", { bold: true }), text(" passed")), section(text("H2 failed"))] },
      { type: "rich_text_preformatted", elements: [text("a < b\n``x")] },
      section(text("done")),
    ]);
  });

  it("writes back as the mrkdwn it was read from", () => {
    const mrkdwn = "*Inbox:* Fix &lt;it&gt;\n_Proposed by the PM: adding it to `STANDARDS.md`._\n• *H1* passed: <https://x.example|see>\n```code```";
    expect(richTextMrkdwn(richText(mrkdwn))).toBe(mrkdwn);
  });
});

describe("an agent's Markdown as rich text", () => {
  it("reads headings, **bold**, nested and numbered lists, quotes, tables (as columns) and fenced code", () => {
    const markdown = "# Today\n\n**Mail:** 3 new\n\n1. First\n2. Second\n   - nested\n\n> quoted\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst a = 1 < 2;\n```\n---\nBye [docs](https://docs.example).";
    expect(richText(markdown, "markdown").elements).toEqual([
      section(text("Today", { bold: true })),
      section(text("Mail:", { bold: true }), text(" 3 new")),
      { type: "rich_text_list", style: "ordered", elements: [section(text("First")), section(text("Second"))] },
      { type: "rich_text_list", style: "bullet", indent: 1, elements: [section(text("nested"))] },
      { type: "rich_text_quote", elements: [text("quoted")] },
      // One rich text block can't hold a table block, so the table reads as aligned columns.
      { type: "rich_text_preformatted", elements: [text("a  b\n-  -\n1  2")] },
      { type: "rich_text_preformatted", elements: [text("const a = 1 < 2;")] },
      section(text("Bye "), { type: "link", url: "https://docs.example", text: "docs" }, text(".")),
    ]);
  });

  it("keeps &amp; as the agent wrote it, and links bare addresses", () => {
    expect(richText("Tom &amp; Jerry at https://x.example/a_b.", "markdown").elements).toEqual([
      section(text("Tom &amp; Jerry at "), { type: "link", url: "https://x.example/a_b" }, text(".")),
    ]);
  });

  it("is never an empty block", () => {
    expect(richText("", "markdown").elements).toEqual([section(text(" "))]);
  });
});

/** The daily flight-price answer that showed its table as raw Markdown in Slack (#255). */
const FLIGHT_PRICES = [
  "Today's TLV → LHR prices:",
  "",
  "| Source | Today | Yesterday | Change |",
  "|:---|---:|---:|:---:|",
  "| [Skyscanner](https://www.skyscanner.com/transport/flights/tlv/lhr/) | $412 | $430 | **−$18** |",
  "| [Google Flights](https://www.google.com/travel/flights) | $405 | $405 | `same` |",
  "",
  "Cheapest is **Google Flights**.",
].join("\n");

const cell = (...elements: unknown[]) => ({ type: "rich_text", elements: [section(...elements)] });

describe("a Markdown table as a Slack table", () => {
  it("becomes a table block between the words around it: bold header, no separator row, aligned columns, links in cells", () => {
    expect(richTextBlocks(FLIGHT_PRICES, "markdown")).toEqual([
      { type: "rich_text", elements: [section(text("Today's TLV → LHR prices:"))] },
      {
        type: "table",
        column_settings: [{ align: "left" }, { align: "right" }, { align: "right" }, { align: "center" }],
        rows: [
          [cell(text("Source", { bold: true })), cell(text("Today", { bold: true })), cell(text("Yesterday", { bold: true })), cell(text("Change", { bold: true }))],
          [
            cell({ type: "link", url: "https://www.skyscanner.com/transport/flights/tlv/lhr/", text: "Skyscanner" }),
            cell(text("$412")),
            cell(text("$430")),
            cell(text("−$18", { bold: true })),
          ],
          [cell({ type: "link", url: "https://www.google.com/travel/flights", text: "Google Flights" }), cell(text("$405")), cell(text("$405")), cell(text("same", { code: true }))],
        ],
      },
      { type: "rich_text", elements: [section(text("Cheapest is "), text("Google Flights", { bold: true }), text("."))] },
    ]);
  });
});

describe("a table Slack can't show as a table", () => {
  const monospace = (value: string) => ({ type: "rich_text", elements: [{ type: "rich_text_preformatted", elements: [text(value)] }] });

  it("reads a ragged table as padded, aligned columns with no Markdown in them", () => {
    const ragged = "| Source | Today |\n|:---|---:|\n| [Skyscanner](https://sky.example) | **$412** |\n| `Kayak` |";

    expect(richTextBlocks(ragged, "markdown")).toEqual([monospace(["Source      Today", "----------  -----", "Skyscanner   $412", "Kayak"].join("\n"))]);
  });

  it.each([
    ["101 rows", `| n |\n|---|\n${Array.from({ length: 100 }, (_, n) => `| ${n} |`).join("\n")}`],
    ["21 columns", `|${" c |".repeat(21)}\n|${"---|".repeat(21)}\n|${" 1 |".repeat(21)}`],
    ["over 10,000 characters", `| a | b |\n|---|---|\n${Array.from({ length: 51 }, () => `| ${"x".repeat(100)} | ${"y".repeat(100)} |`).join("\n")}`],
  ])("reads a table of %s as monospace columns", (_, table) => {
    const blocks = richTextBlocks(table, "markdown");

    expect(blocks.map((block) => block.type)).toEqual(["rich_text"]);
    expect(blocks[0]).toMatchObject({ elements: [{ type: "rich_text_preformatted" }] });
    expect(JSON.stringify(blocks)).not.toContain("|");
  });

  it("makes only a message's first table a table block, and the next one monospace columns", () => {
    const blocks = richTextBlocks("| a | b |\n|---|---|\n| 1 | 2 |\n\nand\n\n| c | d |\n|---|---|\n| 3 | 4 |", "markdown");

    expect(blocks.map((block) => block.type)).toEqual(["table", "rich_text"]);
    expect(blocks[1]).toEqual({ type: "rich_text", elements: [section(text("and")), { type: "rich_text_preformatted", elements: [text("c  d\n-  -\n3  4")] }] });
  });

  it("splits a factory mrkdwn table's cells around Slack links and escapes", () => {
    expect(richTextBlocks("| PR | Note |\n|---|---|\n| <https://x.example/pr/1|PR #1> | a &lt; b \\| c |")).toEqual([
      {
        type: "table",
        rows: [
          [cell(text("PR", { bold: true })), cell(text("Note", { bold: true }))],
          [cell({ type: "link", url: "https://x.example/pr/1", text: "PR #1" }), cell(text("a < b | c"))],
        ],
      },
    ]);
  });
});

describe("posting as rich text", () => {
  /** A Slack that refuses with `refuse` any blocks, or only blocks with a table in them. */
  function recording(refuse?: string, refused: "blocks" | "tables" = "blocks") {
    const posted: SlackMessage[] = [];
    const api: SlackApi = {
      async postMessage(message) {
        const refuses = refused === "tables" ? message.blocks?.some((block) => block.type === "table") : message.blocks !== undefined;
        if (refuse && refuses) throw Object.assign(new Error(refuse), { data: { ok: false, error: refuse } });
        posted.push(message);
        return { channel: message.channel, ts: "1.0" };
      },
      async updateMessage() {},
      async openModal() {},
      async readFile() {
        return { ok: false, error: "file_not_found" };
      },
    };
    return { posted, api: withRichText(api) };
  }

  it("gives a text-only message its rich text block, and leaves a message's own blocks alone", async () => {
    const { posted, api } = recording();
    const own = [{ type: "divider" as const }];

    await api.postMessage({ channel: "C1", text: "*Hi*" });
    await api.postMessage({ channel: "C1", text: "fallback", blocks: own });

    expect(posted).toEqual([
      { channel: "C1", text: "*Hi*", blocks: [{ type: "rich_text", elements: [section(text("Hi", { bold: true }))] }] },
      { channel: "C1", text: "fallback", blocks: own },
    ]);
  });

  it("posts the text alone when Slack refuses the blocks", async () => {
    const { posted, api } = recording("msg_blocks_too_long");

    await api.postMessage({ channel: "C1", text: "a long answer" });

    expect(posted).toEqual([{ channel: "C1", text: "a long answer" }]);
  });

  it("posts an answer's own rich text as text alone when Slack refuses it, but never drops buttons", async () => {
    const { posted, api } = recording("msg_blocks_too_long");
    const words = [richText("a long answer", "markdown")];

    await api.postMessage({ channel: "C1", text: "a long answer", blocks: words });
    await expect(api.postMessage({ channel: "C1", text: "an item", blocks: [...words, { type: "actions", elements: [] }] })).rejects.toThrow(
      "msg_blocks_too_long",
    );

    expect(posted).toEqual([{ channel: "C1", text: "a long answer" }]);
  });

  it("posts a text-only message's table as a table block between its words, the text kept as the fallback", async () => {
    const { posted, api } = recording();

    await api.postMessage({ channel: "C1", text: FLIGHT_PRICES });

    expect(posted).toEqual([{ channel: "C1", text: FLIGHT_PRICES, blocks: richTextBlocks(FLIGHT_PRICES) }]);
    expect(posted[0]!.blocks!.map((block) => block.type)).toEqual(["rich_text", "table", "rich_text"]);
  });

  it("posts only a message's first table as a table, and none past 10,000 characters across them", async () => {
    const { posted, api } = recording();
    const big = `| a | b |\n|---|---|\n${Array.from({ length: 30 }, () => `| ${"x".repeat(100)} | ${"y".repeat(100)} |`).join("\n")}`;
    const [first] = richTextBlocks(big, "markdown");
    const [second] = richTextBlocks("| c |\n|---|\n| 3 |", "markdown");

    await api.postMessage({ channel: "C1", text: "two tables", blocks: [first!, second!] });
    await api.postMessage({ channel: "C1", text: "too much", blocks: [first!, richText("and"), first!] });

    expect(posted.map((message) => message.blocks!.map((block) => block.type))).toEqual([
      ["table", "rich_text"],
      ["table", "rich_text", "rich_text"],
    ]);
    expect(posted[0]!.blocks![1]).toEqual({ type: "rich_text", elements: [{ type: "rich_text_preformatted", elements: [text("c\n-\n3")] }] });
  });

  it("posts a refused table as monospace columns, with the rest of the message and its buttons", async () => {
    const { posted, api } = recording("invalid_blocks", "tables");
    const buttons = { type: "actions" as const, elements: [] };

    await api.postMessage({ channel: "C1", text: FLIGHT_PRICES });
    await api.postMessage({ channel: "C1", text: "an item", blocks: [...richTextBlocks("| a | b |\n|---|---|\n| 1 | 2 |"), buttons] });

    expect(posted[0]!.blocks!.map((block) => block.type)).toEqual(["rich_text", "rich_text", "rich_text"]);
    expect(posted[0]!.blocks![1]).toEqual({
      type: "rich_text",
      elements: [{ type: "rich_text_preformatted", elements: [text("Source          Today  Yesterday  Change\n--------------  -----  ---------  ------\nSkyscanner       $412       $430   −$18\nGoogle Flights   $405       $405   same")] }],
    });
    expect(posted[1]!.blocks).toEqual([{ type: "rich_text", elements: [{ type: "rich_text_preformatted", elements: [text("a  b\n-  -\n1  2")] }] }, buttons]);
  });

  it("posts a table's message as text alone when Slack refuses its blocks every way, but never drops buttons", async () => {
    const { posted, api } = recording("msg_blocks_too_long");

    await api.postMessage({ channel: "C1", text: FLIGHT_PRICES });
    await expect(api.postMessage({ channel: "C1", text: "an item", blocks: [...richTextBlocks(FLIGHT_PRICES), { type: "actions", elements: [] }] })).rejects.toThrow(
      "msg_blocks_too_long",
    );

    expect(posted).toEqual([{ channel: "C1", text: FLIGHT_PRICES }]);
  });

  it("still fails on any other error", async () => {
    const { api } = recording("channel_not_found");

    await expect(api.postMessage({ channel: "C1", text: "hi" })).rejects.toThrow("channel_not_found");
  });
});
