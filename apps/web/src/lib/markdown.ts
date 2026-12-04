/**
 * A small Markdown reader for Brain pages: the CommonMark and GFM subset the
 * Foreman and its agents write (headings, paragraphs, lists, quotes, fenced
 * code, rules, pipe tables; code, emphasis, strong, strikethrough and links
 * inline). Raw HTML is never interpreted: it stays text. A paragraph keeps its
 * line breaks, so a transcript reads as it was said.
 *
 * It returns a tree; the page decides how each node and each link renders.
 */

export type Inline =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "em" | "strong" | "del"; readonly content: readonly Inline[] }
  | { readonly type: "link"; readonly href: string; readonly content: readonly Inline[] }
  | { readonly type: "break" };

export type Block =
  | { readonly type: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly content: readonly Inline[] }
  | { readonly type: "paragraph"; readonly content: readonly Inline[] }
  | { readonly type: "list"; readonly ordered: boolean; readonly start: number; readonly items: readonly (readonly Block[])[] }
  | { readonly type: "code"; readonly lang?: string; readonly text: string }
  | { readonly type: "quote"; readonly blocks: readonly Block[] }
  | { readonly type: "rule" }
  | {
      readonly type: "table";
      readonly align: readonly ("left" | "center" | "right" | undefined)[];
      readonly head: readonly (readonly Inline[])[];
      readonly rows: readonly (readonly (readonly Inline[])[])[];
    };

export function parseMarkdown(markdown: string): Block[] {
  return parseBlocks(markdown.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"));
}

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:( +)(.*)|$)/;
const TABLE_DELIMITER = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

const isBlank = (line: string) => line.trim() === "";

function parseBlocks(lines: readonly string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \\t]*$`).test(lines[i]!)) body.push(lines[i++]!);
      i++;
      blocks.push({ type: "code", ...(fence[2] ? { lang: fence[2] } : {}), text: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6, content: parseInline(heading[2] ?? "") });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) quoted.push(lines[i++]!.replace(QUOTE, ""));
      blocks.push({ type: "quote", blocks: parseBlocks(quoted) });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      i = readList(lines, i, blocks);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_DELIMITER.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const head = cells(line);
      const align = cells(lines[i + 1]!).map((cell) =>
        cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : undefined,
      );
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && !isBlank(lines[i]!) && lines[i]!.includes("|")) {
        const row = cells(lines[i++]!);
        rows.push(head.map((_, column) => parseInline(row[column] ?? "")));
      }
      blocks.push({ type: "table", align, head: head.map((cell) => parseInline(cell)), rows });
      continue;
    }

    const paragraph: string[] = [];
    while (i < lines.length && !interruptsParagraph(lines[i]!)) paragraph.push(lines[i++]!.trim());
    blocks.push({ type: "paragraph", content: paragraphInline(paragraph) });
  }
  return blocks;
}

function interruptsParagraph(line: string): boolean {
  return isBlank(line) || FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);
}

/** Reads the list starting at `start` into `blocks`, and returns the line after it. */
function readList(lines: readonly string[], start: number, blocks: Block[]): number {
  const first = LIST_ITEM.exec(lines[start]!)!;
  const ordered = /\d/.test(first[2]!);
  const items: Block[][] = [];
  let i = start;
  while (i < lines.length) {
    const item = LIST_ITEM.exec(lines[i]!);
    if (!item || /\d/.test(item[2]!) !== ordered) break;
    // The item's content starts after its marker and up to four spaces.
    const spaces = item[3]?.length ?? 1;
    const indent = item[1]!.length + item[2]!.length + (spaces > 4 ? 1 : spaces);
    const content = [spaces > 4 ? `${" ".repeat(spaces - 1)}${item[4]}` : (item[4] ?? "")];
    i++;
    while (i < lines.length) {
      const line = lines[i]!;
      if (isBlank(line)) {
        // A blank line ends the item unless indented content follows it.
        const next = lines.slice(i + 1).find((candidate) => !isBlank(candidate));
        if (next === undefined || indentOf(next) < indent) break;
        content.push("");
        i++;
      } else if (indentOf(line) >= indent) {
        content.push(line.slice(indent));
        i++;
      } else if (!interruptsParagraph(line) && !isBlank(content.at(-1)!)) {
        // A lazy continuation of the item's paragraph.
        content.push(line.trim());
        i++;
      } else break;
    }
    items.push(parseBlocks(content));
    // Blank lines between items keep the list going.
    let next = i;
    while (next < lines.length && isBlank(lines[next]!)) next++;
    if (next < lines.length && LIST_ITEM.test(lines[next]!)) i = next;
  }
  blocks.push({ type: "list", ordered, start: ordered ? Number.parseInt(first[2]!, 10) : 1, items });
  return i;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function cells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function paragraphInline(lines: readonly string[]): Inline[] {
  const content: Inline[] = [];
  lines.forEach((line, index) => {
    if (index > 0) content.push({ type: "break" });
    content.push(...parseInline(line));
  });
  return merged(content);
}

const ESCAPABLE = /[!-/:-@[-`{-~]/;
const URL = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_~]/;
const WORD = /[\p{L}\p{N}]/u;

/** One line (or table cell, or heading) of inline Markdown. */
export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text !== "") out.push({ type: "text", text });
    text = "";
  };

  let i = 0;
  while (i < source.length) {
    const char = source[i]!;

    if (char === "\\" && ESCAPABLE.test(source[i + 1] ?? "")) {
      text += source[i + 1];
      i += 2;
      continue;
    }

    if (char === "`") {
      const run = /^`+/.exec(source.slice(i))![0];
      const close = findRun(source, "`", run.length, i + run.length);
      if (close !== -1) {
        flush();
        let code = source.slice(i + run.length, close);
        if (code.length > 1 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") code = code.slice(1, -1);
        out.push({ type: "code", text: code });
        i = close + run.length;
      } else {
        text += run;
        i += run.length;
      }
      continue;
    }

    if (char === "[") {
      const link = readLink(source, i);
      if (link) {
        flush();
        out.push({ type: "link", href: link.href, content: parseInline(link.label) });
        i = link.end;
        continue;
      }
    }

    if (char === "h" && !WORD.test(source[i - 1] ?? "")) {
      const url = URL.exec(source.slice(i))?.[0];
      if (url) {
        flush();
        out.push({ type: "link", href: url, content: [{ type: "text", text: url }] });
        i += url.length;
        continue;
      }
    }

    const delimited = readDelimited(source, i);
    if (delimited) {
      flush();
      out.push({ type: delimited.type, content: parseInline(delimited.inner) });
      i = delimited.end;
      continue;
    }

    text += char;
    i++;
  }
  flush();
  return merged(out);
}

/** The index of the next run of exactly `length` `char`s from `from`, or -1. */
function findRun(source: string, char: string, length: number, from: number): number {
  for (let at = source.indexOf(char, from); at !== -1; at = source.indexOf(char, at + 1)) {
    let end = at;
    while (source[end] === char) end++;
    if (end - at === length) return at;
    at = end - 1;
  }
  return -1;
}

function readLink(source: string, start: number): { label: string; href: string; end: number } | undefined {
  let depth = 0;
  for (let at = start; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") at++;
    else if (char === "[") depth++;
    else if (char === "]" && --depth === 0) {
      const target = /^\(\s*<?([^\s()<>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(source.slice(at + 1));
      if (!target) return undefined;
      return { label: source.slice(start + 1, at), href: target[1]!, end: at + 1 + target[0].length };
    }
  }
  return undefined;
}

const DELIMITERS = [
  { marker: "**", type: "strong" },
  { marker: "__", type: "strong" },
  { marker: "~~", type: "del" },
  { marker: "*", type: "em" },
  { marker: "_", type: "em" },
] as const;

/** Emphasis, strong or strikethrough opening at `start`, if it closes later on the line. */
function readDelimited(source: string, start: number): { type: "em" | "strong" | "del"; inner: string; end: number } | undefined {
  for (const { marker, type } of DELIMITERS) {
    if (!source.startsWith(marker, start)) continue;
    const after = source[start + marker.length];
    // It opens only before a non-space, and an underscore never inside a word.
    if (after === undefined || /\s/.test(after) || after === marker[0]) continue;
    if (marker[0] === "_" && WORD.test(source[start - 1] ?? "")) continue;
    for (let close = source.indexOf(marker, start + marker.length + 1); close !== -1; close = source.indexOf(marker, close + 1)) {
      if (/\s/.test(source[close - 1]!)) continue;
      // A single marker doesn't close on half of a double one.
      if (marker.length === 1 && (source[close + 1] === marker || source[close - 1] === marker)) continue;
      if (marker[0] === "_" && WORD.test(source[close + marker.length] ?? "")) continue;
      return { type, inner: source.slice(start + marker.length, close), end: close + marker.length };
    }
  }
  return undefined;
}

/** Joins neighbouring text nodes. */
function merged(content: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const node of content) {
    const last = out.at(-1);
    if (node.type === "text" && last?.type === "text") out[out.length - 1] = { type: "text", text: last.text + node.text };
    else out.push(node);
  }
  return out;
}
