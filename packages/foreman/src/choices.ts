/** How an Implementer lists the choices it made: the info string of the fenced block it ends with. */
export const CHOICES_FENCE = "choices";
export const MAX_CHOICES = 5;

const CHOICES_BLOCK = new RegExp(String.raw`^\`\`\`${CHOICES_FENCE}[^\S\n]*\n([\s\S]*?)^\`\`\`[^\S\n]*$`, "gm");

/** What an Implementer is told about it. */
export const CHOICES_REQUEST = `Also end with a \`\`\`${CHOICES_FENCE} block: a line for each choice in this Ticket's work on the branch that neither the Ticket nor the repo's own rules settled and that the owner might have made another way, such as a default, a limit or a name people see. At most ${MAX_CHOICES}, the most important first, each one short sentence saying what you chose. If there were none, the block says "none".`;

/** The choices in an Implementer's last words, or undefined when it gave no block: what an earlier pass said then still holds. */
export function choicesIn(summary: string): readonly string[] | undefined {
  const block = [...summary.matchAll(CHOICES_BLOCK)].at(-1)?.[1];
  if (block === undefined) return undefined;
  return block
    .split("\n")
    .map((line) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
    .filter((line) => line !== "" && !/^none\.?$/i.test(line))
    .slice(0, MAX_CHOICES);
}
