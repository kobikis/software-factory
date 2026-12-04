const SECTION = "## Required secrets";

/** An environment variable's name at the start of a list item or a table row, maybe in backticks or bold. */
const LIST_ITEM = /^\s*[-*+]\s+(?:\*\*|`)*([A-Z][A-Z0-9_]+)(?![\w])/;
const TABLE_ROW = /^\s*\|\s*(?:\*\*|`)*([A-Z][A-Z0-9_]+)(?![\w])/;

/**
 * The environment variables a Target Repo's Run Recipe declares in its
 * `## Required secrets` section, in the order listed. The section lists them
 * one per bullet or table row, each starting with the variable's name; it holds
 * only what each is for and where a dev value comes from, never a value.
 */
export function requiredSecrets(recipe: string): readonly string[] {
  const lines = recipe.split("\n");
  const start = lines.findIndex((line) => line.trim().toLowerCase() === SECTION.toLowerCase());
  if (start === -1) return [];
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const name = (LIST_ITEM.exec(line) ?? TABLE_ROW.exec(line))?.[1];
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}
