/**
 * The blocks a grilling PM ends its last message with, each between tags of
 * its own: the Holdout Scenarios (holdout.ts) and a small Order's plan
 * (small-orders.ts). Tags are read whatever their letter case.
 */

/** The first block of a tag: what is in it, and which of its tags is missing, if one is. */
export type TaggedBlock = { readonly body: string; readonly missing?: "end" } | { readonly missing: "beginning" };

/**
 * Takes every `<name>` block out of `text`. The rest never holds what could
 * have been in one: text after an opening tag goes up to the next tag, and so
 * does text before a closing tag that closes nothing. Only the first block
 * counts; what it holds runs to the first closing tag, or to the end.
 */
export function takeTaggedBlock(text: string, name: string): { readonly rest: string; readonly block?: TaggedBlock } {
  // Alternates: text, tag, text, tag, …, text.
  const parts = text.split(new RegExp(`(</?${name}>)`, "i"));
  if (parts.length === 1) return { rest: text };
  const closes = (tag: string | undefined) => tag?.startsWith("</") === true;
  const rest = parts
    .filter((_, index) => index % 2 === 0 && (index === 0 || closes(parts[index - 1])) && !closes(parts[index + 1]))
    .join("")
    .trim();
  const start = parts.findIndex((part, index) => index % 2 === 1 && !closes(part));
  if (start === -1) return { rest, block: { missing: "beginning" } };
  const end = parts.findIndex((part, index) => index % 2 === 1 && index > start && closes(part));
  const body = parts.slice(start + 1, end === -1 ? undefined : end).join("").trim();
  return { rest, block: end === -1 ? { body, missing: "end" } : { body } };
}
