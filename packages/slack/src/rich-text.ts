import type { types } from "@slack/bolt";

/** A Block Kit rich text block: what Slack's own composer posts. */
export type RichTextBlock = types.RichTextBlock;
/** A Block Kit table block: a Markdown table as Slack shows one. */
export type TableBlock = types.TableBlock;
type BlockElement = types.RichTextBlockElement;
type Element = types.RichTextElement;
type Section = types.RichTextSection;
type Style = NonNullable<types.RichTextText["style"]>;

/**
 * How the text is written. `mrkdwn` is the factory's own Slack mrkdwn:
 * `&amp;`, `&lt;` and `&gt;` stand for `&`, `<` and `>`, and a code block's
 * first line is code. `markdown` is the Markdown an agent writes, kept as it
 * is: a code fence's first word names its language and is dropped.
 */
export type RichTextDialect = "mrkdwn" | "markdown";

/**
 * Text as one rich text block, so Slack shows it as its composer would:
 * `*bold*` (or `**bold**`), `_italic_`, `~strike~`, `` `code` ``, code
 * blocks, `• `, `- ` and `1. ` lists (indented ones nested), `> ` quotes,
 * `# ` headings (in bold), Markdown tables (as padded monospace columns), Slack's
 * `<url|text>`, `<@user>`, `<#channel>` and `<!date^…>` tokens, Markdown
 * `[text](url)` links and bare web addresses.
 */
export function richText(text: string, dialect: RichTextDialect = "mrkdwn"): RichTextBlock {
  return { type: "rich_text", elements: richTextElements(text, dialect) };
}

/**
 * `text` as the elements of a rich text block; several texts' elements go in
 * one block. A table here is its monospace form, since a rich text block
 * can't hold a table block.
 */
export function richTextElements(text: string, dialect: RichTextDialect = "mrkdwn"): BlockElement[] {
  const elements = pieces(text, dialect).map((piece) => (piece.type === "markdown_table" ? tableMonospaceElement(piece, dialect) : piece));
  return elements.length === 0 ? [blank()] : elements;
}

/**
 * Text as the blocks of one message: rich text, with its first Markdown
 * table a Slack table block (so a message may be rich text, a table, then
 * rich text). A table Slack would refuse (over 100 rows, 20 columns or
 * 10,000 characters), a ragged one, and any later table read as padded
 * monospace columns instead, never the raw pipes.
 */
export function richTextBlocks(text: string, dialect: RichTextDialect = "mrkdwn"): (RichTextBlock | TableBlock)[] {
  const blocks: (RichTextBlock | TableBlock)[] = [];
  let words: BlockElement[] = [];
  let tabled = false;
  for (const piece of pieces(text, dialect)) {
    if (piece.type !== "markdown_table") {
      words.push(piece);
      continue;
    }
    const table = tabled ? undefined : tableBlock(piece, dialect);
    if (table === undefined) {
      words.push(tableMonospaceElement(piece, dialect));
      continue;
    }
    if (words.length > 0) blocks.push({ type: "rich_text", elements: words });
    words = [];
    blocks.push(table);
    tabled = true;
  }
  if (words.length > 0 || blocks.length === 0) blocks.push({ type: "rich_text", elements: words.length > 0 ? words : [blank()] });
  return blocks;
}

function blank(): Section {
  return { type: "rich_text_section", elements: [{ type: "text", text: " " }] };
}

/** A run of `|…|` lines as written: its rows' cells (separator rows dropped) and the separator's alignments. */
interface MarkdownTable {
  readonly type: "markdown_table";
  readonly rows: readonly (readonly string[])[];
  readonly align: readonly (Align | undefined)[];
  /** The second line was the `|---|` row, so the first is the header. */
  readonly headed: boolean;
  /** Headed, and every row has the header's cells. */
  readonly wellFormed: boolean;
}

type Align = "left" | "center" | "right";
type Piece = BlockElement | MarkdownTable;

/** Slack's limits on table blocks. */
export const TABLE_MAX_ROWS = 100;
export const TABLE_MAX_COLUMNS = 20;
/** Characters across every table in one message. */
export const TABLE_MAX_CHARACTERS = 10_000;

/** The text's code blocks and the lines between them. */
function pieces(text: string, dialect: RichTextDialect): Piece[] {
  const out: Piece[] = [];
  const parts = text.split("```");
  // An unclosed fence is text, as Slack reads it.
  if (parts.length % 2 === 0) parts[parts.length - 2] += `\`\`\`${parts.pop()!}`;
  parts.forEach((part, index) => {
    if (index % 2 === 0) out.push(...lineBlocks(part, dialect));
    else out.push(preformatted(codeOf(part, dialect)));
  });
  return out;
}

const ZWSP = "​";

/** A code block's text: the zero-width spaces that kept backticks apart gone, and a Markdown fence's language dropped. */
function codeOf(code: string, dialect: RichTextDialect): string {
  let text = dialect === "mrkdwn" ? unescape(code) : code.replace(/^[\w+#.-]*\n/, "");
  text = text.replace(new RegExp(`\`${ZWSP}`, "g"), "`").replace(new RegExp(`^${ZWSP}|${ZWSP}$`, "g"), "");
  // A Markdown fence's own line breaks aren't code; a factory code block is kept exactly.
  return (dialect === "markdown" ? text.replace(/^\n+|\n+$/g, "") : text) || " ";
}

function preformatted(text: string): types.RichTextPreformatted {
  return { type: "rich_text_preformatted", elements: [{ type: "text", text }] };
}

function unescape(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

const BULLET = /^(\s*)(?:[•◦▪‣*-])\s+(.*)$/;
const NUMBERED = /^(\s*)(\d+)[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*$/;
const TABLE = /^\s*\|.*\|\s*$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

/** The text between code blocks: paragraphs, lists, quotes, headings and tables. */
function lineBlocks(text: string, dialect: RichTextDialect): Piece[] {
  const blocks: Piece[] = [];
  let paragraph: string[] = [];
  let list: { style: "bullet" | "ordered"; indent: number; items: string[]; start?: number } | undefined;
  let quote: string[] = [];
  let table: string[] = [];

  const flushParagraph = () => {
    // Blank lines at either end only space the block from its neighbours, which Slack does itself.
    while (paragraph.length > 0 && paragraph[0]!.trim() === "") paragraph.shift();
    while (paragraph.length > 0 && paragraph.at(-1)!.trim() === "") paragraph.pop();
    if (paragraph.length > 0) blocks.push({ type: "rich_text_section", elements: inline(paragraph.join("\n"), dialect) });
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    const sections: Section[] = list.items.map((item) => ({ type: "rich_text_section", elements: inline(item, dialect) }));
    blocks.push({
      type: "rich_text_list",
      style: list.style,
      ...(list.indent > 0 && { indent: list.indent }),
      ...(list.start !== undefined && list.start !== 1 && { offset: list.start - 1 }),
      elements: sections,
    } as types.RichTextList);
    list = undefined;
  };
  const flushQuote = () => {
    if (quote.length > 0) blocks.push({ type: "rich_text_quote", elements: inline(quote.join("\n"), dialect) });
    quote = [];
  };
  const flushTable = () => {
    if (table.length > 0) blocks.push(markdownTable(table, dialect));
    table = [];
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
    flushTable();
  };

  for (const line of text.split("\n")) {
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    const isBullet = bullet !== null;
    if (isBullet || numbered) {
      const [indentText, body, start] = isBullet ? [bullet![1]!, bullet![2]!, undefined] : [numbered![1]!, numbered![3]!, Number(numbered![2])];
      const style = isBullet ? "bullet" : "ordered";
      const indent = Math.min(Math.floor(indentText.replace(/\t/g, "    ").length / 2), 8);
      flushParagraph();
      flushQuote();
      flushTable();
      if (list && (list.style !== style || list.indent !== indent)) flushList();
      if (!list) list = { style, indent, items: [], ...(start !== undefined && { start }) };
      list.items.push(body);
      continue;
    }
    const quoted = QUOTE.exec(line);
    if (quoted) {
      flushParagraph();
      flushList();
      flushTable();
      quote.push(quoted[1]!);
      continue;
    }
    if (TABLE.test(line)) {
      flushParagraph();
      flushList();
      flushQuote();
      table.push(line.trim());
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushAll();
      blocks.push({ type: "rich_text_section", elements: inline(heading[1]!, dialect, { bold: true }) });
      continue;
    }
    if (dialect === "markdown" && RULE.test(line)) {
      flushAll();
      continue;
    }
    // A blank line ends a list or quote; other lines carry on the paragraph.
    if (list || quote.length > 0 || table.length > 0) {
      flushList();
      flushQuote();
      flushTable();
    }
    paragraph.push(line);
  }
  flushAll();
  return blocks;
}

const SEPARATOR_CELL = /^:?-+:?$/;

/** A run of table lines, read into cells. */
function markdownTable(lines: readonly string[], dialect: RichTextDialect): MarkdownTable {
  const cells = lines.map((line) => tableCells(line, dialect));
  const separator = (row: readonly string[]) => row.length > 0 && row.every((cell) => SEPARATOR_CELL.test(cell));
  const headed = cells.length >= 2 && separator(cells[1]!);
  const align = headed ? cells[1]!.map((cell): Align | undefined => (cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "right") : cell.startsWith(":") ? "left" : undefined)) : [];
  const rows = cells.filter((row) => !separator(row));
  const width = rows[0]?.length ?? 0;
  const wellFormed = headed && cells.slice(2).every((row) => !separator(row)) && rows.every((row) => row.length === width) && align.length === width;
  return { type: "markdown_table", rows, align, headed, wellFormed };
}

/** A table line's cells, trimmed: split on `|`, but not an escaped `\|`, one in code, or one in a Slack `<url|text>` token. */
function tableCells(line: string, dialect: RichTextDialect): string[] {
  const body = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const cells: string[] = [];
  let cell = "";
  let code = false;
  let token = false;
  for (let i = 0; i < body.length; i += 1) {
    const character = body[i]!;
    if (character === "\\" && body[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (character === "`") code = !code;
    else if (dialect === "mrkdwn" && !code && character === "<") token = true;
    else if (dialect === "mrkdwn" && character === ">") token = false;
    if (character === "|" && !code && !token) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += character;
  }
  cells.push(cell.trim());
  return cells;
}

/** A well-formed table within Slack's limits as a table block: the header bold, each cell read as inline rich text. */
function tableBlock(table: MarkdownTable, dialect: RichTextDialect): TableBlock | undefined {
  if (!table.wellFormed || table.rows.length > TABLE_MAX_ROWS || table.align.length > TABLE_MAX_COLUMNS) return undefined;
  const rows = table.rows.map((row, index) =>
    row.map((cell): RichTextBlock => ({ type: "rich_text", elements: [{ type: "rich_text_section", elements: inline(cell, dialect, index === 0 ? { bold: true } : {}) }] })),
  );
  const block: TableBlock = {
    type: "table",
    ...(table.align.some((align) => align !== undefined) && { column_settings: table.align.map((align) => (align === undefined ? {} : { align })) }),
    rows,
  };
  return tableCharacters(block) > TABLE_MAX_CHARACTERS ? undefined : block;
}

/** How many characters a table block holds: its cells' words and link addresses. */
export function tableCharacters(table: TableBlock): number {
  let count = 0;
  for (const row of table.rows) {
    for (const cell of row) {
      if (cell.type !== "rich_text") {
        count += cell.text?.length ?? 0;
        continue;
      }
      count += richTextPlain(cell).length;
      for (const element of cell.elements) {
        if (element.type === "rich_text_section") for (const leaf of element.elements) if (leaf.type === "link") count += leaf.url.length;
      }
    }
  }
  return count;
}

/** A Markdown table as padded, aligned monospace columns, with no Markdown in it. */
function tableMonospaceElement(table: MarkdownTable, dialect: RichTextDialect): types.RichTextPreformatted {
  const rows = table.rows.map((row) => row.map((cell) => inline(cell, dialect).map(elementText).join("")));
  return preformatted(monospace(rows, table.align, table.headed));
}

/** A table block as the rich text that shows it in monospace columns: for when Slack won't take the table. */
export function tableAsMonospace(table: TableBlock): RichTextBlock {
  const rows = table.rows.map((row) => row.map((cell) => (cell.type === "rich_text" ? richTextPlain(cell) : (cell.text ?? ""))));
  return { type: "rich_text", elements: [preformatted(monospace(rows, (table.column_settings ?? []).map((setting) => setting.align), true))] };
}

/** Rows as columns padded to line up, a dashed rule under the header. */
function monospace(rows: readonly (readonly string[])[], align: readonly (Align | undefined)[], headed: boolean): string {
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const width = (text: string) => [...text].length;
  const widths = Array.from({ length: columns }, (_, column) => Math.max(1, ...rows.map((row) => width(row[column] ?? ""))));
  const pad = (text: string, column: number) => {
    const room = widths[column]! - width(text);
    switch (align[column]) {
      case "right":
        return " ".repeat(room) + text;
      case "center":
        return " ".repeat(Math.floor(room / 2)) + text + " ".repeat(Math.ceil(room / 2));
      default:
        return text + " ".repeat(room);
    }
  };
  const line = (row: readonly string[]) => widths.map((_, column) => pad(row[column] ?? "", column)).join("  ").trimEnd();
  const lines = rows.map(line);
  if (headed && lines.length > 0) lines.splice(1, 0, widths.map((size) => "-".repeat(size)).join("  "));
  return lines.join("\n") || " ";
}

/** Characters that may stand next to a style's marks: anything but a letter or digit. */
const BOUNDARY = /[^\p{L}\p{N}]/u;
const MARKS: Record<string, keyof Style> = { "*": "bold", _: "italic", "~": "strike" };
const URL_CHARS = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_~]/;

/** Inline text: styles, code, links, mentions and dates. */
function inline(text: string, dialect: RichTextDialect, style: Style = {}): Element[] {
  const out: Element[] = [];
  let plain = "";
  const pushText = (value: string, extra: Style = {}) => {
    const merged = { ...style, ...extra };
    const text = dialect === "mrkdwn" ? unescape(value) : value;
    if (text === "") return;
    const last = out.at(-1);
    if (last?.type === "text" && sameStyle(last.style ?? {}, merged)) {
      last.text += text;
      return;
    }
    out.push({ type: "text", text, ...(Object.keys(merged).length > 0 && { style: merged }) });
  };
  const flush = () => {
    pushText(plain);
    plain = "";
  };
  const withStyle = (element: Element): Element => (Object.keys(style).length > 0 ? ({ ...element, style } as Element) : element);

  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const before = i === 0 ? " " : text[i - 1]!;

    if (rest.startsWith("`")) {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        pushText(text.slice(i + 1, end), { code: true });
        i = end + 1;
        continue;
      }
    }

    if (rest.startsWith("<")) {
      const end = text.indexOf(">", i + 1);
      const token = end === -1 ? undefined : slackToken(text.slice(i + 1, end), dialect);
      if (token) {
        flush();
        out.push(withStyle(token));
        i = end + 1;
        continue;
      }
    }

    if (rest.startsWith("[")) {
      const markdownLink = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/.exec(rest);
      if (markdownLink) {
        flush();
        out.push(withStyle({ type: "link", url: markdownLink[2]!, text: markdownLink[1]! }));
        i += markdownLink[0].length;
        continue;
      }
    }

    if ((rest.startsWith("http://") || rest.startsWith("https://")) && BOUNDARY.test(before)) {
      const url = URL_CHARS.exec(rest);
      if (url) {
        flush();
        out.push(withStyle({ type: "link", url: dialect === "mrkdwn" ? unescape(url[0]) : url[0] }));
        i += url[0].length;
        continue;
      }
    }

    const mark = text[i]!;
    if (mark in MARKS && BOUNDARY.test(before)) {
      const width = text[i + 1] === mark ? 2 : 1;
      const fence = mark.repeat(width);
      const close = closingMark(text, i + width, fence);
      if (close !== -1) {
        flush();
        out.push(...inline(text.slice(i + width, close), dialect, { ...style, [MARKS[mark]!]: true }));
        i = close + width;
        continue;
      }
    }

    plain += text[i];
    i += 1;
  }
  flush();
  return out.length === 0 ? [{ type: "text", text: " " }] : out;
}

/** Where a style that opened just before `from` closes, or -1: never across a blank line, never on a space. */
function closingMark(text: string, from: number, fence: string): number {
  if (from >= text.length || /\s/.test(text[from]!)) return -1;
  let at = text.indexOf(fence, from);
  while (at !== -1) {
    const inner = text.slice(from, at);
    if (inner.includes("\n\n")) return -1;
    const after = text[at + fence.length] ?? " ";
    if (inner.length > 0 && !/\s/.test(text[at - 1]!) && BOUNDARY.test(after) && after !== fence[0]) return at;
    at = text.indexOf(fence, at + 1);
  }
  return -1;
}

/** A Slack `<…>` token as a rich text element, or undefined when it isn't one. */
function slackToken(token: string, dialect: RichTextDialect): Element | undefined {
  const [target, label] = splitOnce(token, "|");
  const user = /^@([UW][A-Z0-9]+)$/.exec(target);
  if (user) return { type: "user", user_id: user[1]! };
  const channel = /^#(C[A-Z0-9]+)$/.exec(target);
  if (channel) return { type: "channel", channel_id: channel[1]! };
  const date = /^!date\^(\d+)\^([^^]+)(?:\^(\S+))?$/.exec(target);
  if (date) {
    return {
      type: "date",
      timestamp: Number(date[1]),
      format: date[2]!,
      ...(date[3] !== undefined && { url: date[3] }),
      ...(label !== undefined && { fallback: label }),
    } as Element;
  }
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:)\S+$/i.test(target)) {
    const text = label === undefined ? undefined : dialect === "mrkdwn" ? unescape(label) : label;
    return { type: "link", url: target.replace(/&amp;/g, "&"), ...(text !== undefined && text !== "" && { text }) };
  }
  return undefined;
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const at = text.indexOf(separator);
  return at === -1 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

function sameStyle(a: Style, b: Style): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Style>;
  return [...keys].every((key) => Boolean(a[key]) === Boolean(b[key]));
}

/**
 * A rich text block written back as Slack mrkdwn: what `richText` reads,
 * so a test can say what a message shows in the words it was written in.
 */
export function richTextMrkdwn(block: RichTextBlock): string {
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const leaf = (element: Element): string => {
    switch (element.type) {
      case "text":
        return element.style?.code ? `\`${escape(element.text)}\`` : escape(element.text);
      case "link":
        return element.text === undefined ? `<${element.url}>` : `<${element.url}|${escape(element.text)}>`;
      case "user":
        return `<@${element.user_id}>`;
      case "channel":
        return `<#${element.channel_id}>`;
      case "date": {
        const date = element as types.RichTextDate & { url?: string; fallback?: string };
        return `<!date^${date.timestamp}^${date.format}${date.url ? `^${date.url}` : ""}${date.fallback === undefined ? "" : `|${date.fallback}`}>`;
      }
      default:
        return "";
    }
  };
  const marks: [keyof Style, string][] = [
    ["bold", "*"],
    ["italic", "_"],
    ["strike", "~"],
  ];
  // Each mark wraps the longest run of neighbours that carry it, its spaces outside, as it was written.
  const render = (elements: readonly Element[], depth: number): string => {
    if (depth === marks.length) return elements.map(leaf).join("");
    const [key, mark] = marks[depth]!;
    const runs: { on: boolean; elements: Element[] }[] = [];
    for (const element of elements) {
      const on = Boolean(element.style?.[key]);
      if (runs.at(-1)?.on === on) runs.at(-1)!.elements.push(element);
      else runs.push({ on, elements: [element] });
    }
    return runs
      .map(({ on, elements: run }) => {
        const text = render(run, depth + 1);
        if (!on) return text;
        const [, lead, body, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
        return body === "" ? text : `${lead}${mark}${body}${mark}${trail}`;
      })
      .join("");
  };
  const inlineText = (elements: readonly Element[]): string => render(elements, 0);
  return block.elements
    .map((element) => {
      switch (element.type) {
        case "rich_text_section":
          return inlineText(element.elements);
        case "rich_text_quote":
          return inlineText(element.elements)
            .split("\n")
            .map((line) => `>${line}`)
            .join("\n");
        case "rich_text_preformatted":
          return `\`\`\`${inlineText(element.elements)}\`\`\``;
        case "rich_text_list":
          return element.elements
            .map((item, index) => `${"  ".repeat(element.indent ?? 0)}${element.style === "bullet" ? "•" : `${index + 1 + ((element as { offset?: number }).offset ?? 0)}.`} ${inlineText(item.elements)}`)
            .join("\n");
      }
    })
    .join("\n");
}

/** The plain words of a rich text block, as a reader sees them: for tests and fallbacks. */
export function richTextPlain(block: RichTextBlock): string {
  return block.elements
    .map((element) => {
      switch (element.type) {
        case "rich_text_section":
        case "rich_text_quote":
        case "rich_text_preformatted":
          return element.elements.map((inner) => elementText(inner as Element)).join("");
        case "rich_text_list":
          return element.elements.map((item) => `• ${item.elements.map(elementText).join("")}`).join("\n");
      }
    })
    .join("\n");
}

/** An inline element's words, as a reader sees them. */
function elementText(element: Element): string {
  switch (element.type) {
    case "text":
      return element.text;
    case "link":
      return element.text ?? element.url;
    case "user":
      return `@${element.user_id}`;
    case "channel":
      return `#${element.channel_id}`;
    case "date":
      return (element as { fallback?: string }).fallback ?? String(element.timestamp);
    default:
      return "";
  }
}
