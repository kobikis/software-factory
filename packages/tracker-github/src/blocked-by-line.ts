/**
 * The body-text form of blocking links, used where native issue dependencies
 * aren't available. Matt Pocock's to-tickets writes either a
 * `Blocked by: #n, #n` line or a `## Blocked by` section of `- #n` bullets;
 * both are read. The tracker writes the line form, at the top of the body.
 */

const INLINE = /^\s*(?:[-*]\s+)?(?:\*\*)?blocked by\b(?:\*\*)?:?(?:\*\*)?(.*)$/i;
const HEADING = /^\s*#{1,6}\s+(.*)$/;
const REFERENCE = /(?<![\w/])#(\d+)\b/g;

/** Issue numbers the body names as blockers, in the order they appear. */
export function blockersInBody(body: string): string[] {
  const found: string[] = [];
  let inSection = false;
  for (const line of body.split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading) {
      inSection = /^blocked by\b/i.test((heading[1] ?? "").trim());
      continue;
    }
    const text = INLINE.exec(line)?.[1] ?? (inSection ? line : undefined);
    for (const match of text?.matchAll(REFERENCE) ?? []) {
      const number = match[1];
      if (number && !found.includes(number)) found.push(number);
    }
  }
  return found;
}

/** The body with its top `Blocked by:` line set to `blockerIds`. */
export function withBlockedByLine(body: string, blockerIds: readonly string[]): string {
  const line = `Blocked by: ${[...new Set(blockerIds)].map((id) => `#${id}`).join(", ")}`;
  const [first, ...rest] = body.split("\n");
  if (first !== undefined && /^Blocked by:/i.test(first)) return [line, ...rest].join("\n");
  return `${line}\n\n${body}`;
}
