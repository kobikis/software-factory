/**
 * The body-text form of blocking links, used where native issue dependencies
 * aren't available. Matt Pocock's to-tickets writes either a
 * `Blocked by: #n, #n` line or a `## Blocked by` section of `- #n` bullets;
 * both are read. The tracker writes the line form, at the top of the body.
 * A blocker in another repo (a multi-repo Order's) is `owner/name#n` in both.
 */

const INLINE = /^\s*(?:[-*]\s+)?(?:\*\*)?blocked by\b(?:\*\*)?:?(?:\*\*)?(.*)$/i;
const HEADING = /^\s*#{1,6}\s+(.*)$/;
const REFERENCE = /(?<![\w/.-])(?:([\w.-]+\/[\w.-]+))?#(\d+)\b/g;

/**
 * The blockers the body names, in the order they appear: an issue number for
 * one in `repo` (however it is written), `owner/name#n` for one elsewhere.
 */
export function blockersInBody(body: string, repo?: string): string[] {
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
      const [, elsewhere, number] = match;
      if (!number) continue;
      const id = elsewhere === undefined || elsewhere.toLowerCase() === repo?.toLowerCase() ? number : `${elsewhere}#${number}`;
      if (!found.includes(id)) found.push(id);
    }
  }
  return found;
}

/** The body with its top `Blocked by:` line set to `blockerIds` (issue numbers, or `owner/name#n` for another repo's). */
export function withBlockedByLine(body: string, blockerIds: readonly string[]): string {
  const line = `Blocked by: ${[...new Set(blockerIds)].map((id) => (id.includes("#") ? id : `#${id}`)).join(", ")}`;
  const [first, ...rest] = body.split("\n");
  if (first !== undefined && /^Blocked by:/i.test(first)) return [line, ...rest].join("\n");
  return `${line}\n\n${body}`;
}
