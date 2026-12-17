import { describe, expect, it } from "vitest";
import { richText, richTextMrkdwn } from "./rich-text.ts";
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
  it("reads headings, **bold**, nested and numbered lists, quotes, tables and fenced code", () => {
    const markdown = "# Today\n\n**Mail:** 3 new\n\n1. First\n2. Second\n   - nested\n\n> quoted\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst a = 1 < 2;\n```\n---\nBye [docs](https://docs.example).";
    expect(richText(markdown, "markdown").elements).toEqual([
      section(text("Today", { bold: true })),
      section(text("Mail:", { bold: true }), text(" 3 new")),
      { type: "rich_text_list", style: "ordered", elements: [section(text("First")), section(text("Second"))] },
      { type: "rich_text_list", style: "bullet", indent: 1, elements: [section(text("nested"))] },
      { type: "rich_text_quote", elements: [text("quoted")] },
      { type: "rich_text_preformatted", elements: [text("| a | b |\n|---|---|\n| 1 | 2 |")] },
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

describe("posting as rich text", () => {
  function recording(refuse?: string) {
    const posted: SlackMessage[] = [];
    const api: SlackApi = {
      async postMessage(message) {
        if (refuse && message.blocks !== undefined) throw Object.assign(new Error(refuse), { data: { ok: false, error: refuse } });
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

  it("still fails on any other error", async () => {
    const { api } = recording("channel_not_found");

    await expect(api.postMessage({ channel: "C1", text: "hi" })).rejects.toThrow("channel_not_found");
  });
});
