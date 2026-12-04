import type { FinishCheckRequest } from "./ports/index.ts";

/**
 * How the Verifier brings a Target Repo's app up, from its Run Recipe: each
 * section's text as the recipe has it, without its heading. Boot and Health
 * check are what the Verifier can't do without; Seed is optional.
 */
export interface BootSteps {
  readonly boot: string;
  readonly seed?: string;
  readonly healthCheck: string;
}

/** The text of the recipe's `## <heading>` section, up to the next heading of its level or above, or undefined if empty or missing. */
function section(recipe: string, heading: string): string | undefined {
  const lines = recipe.split("\n");
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  let end = 0;
  let fenced = false;
  for (; end < rest.length; end++) {
    if (/^\s*(```|~~~)/.test(rest[end]!)) fenced = !fenced;
    if (!fenced && /^#{1,2}\s/.test(rest[end]!)) break;
  }
  const text = rest.slice(0, end).join("\n").trim();
  return text === "" ? undefined : text;
}

/** The Run Recipe's Boot, Seed and Health check sections, or undefined if it lacks Boot or Health check. */
export function bootSteps(recipe: string): BootSteps | undefined {
  const boot = section(recipe, "Boot");
  const healthCheck = section(recipe, "Health check");
  if (boot === undefined || healthCheck === undefined) return undefined;
  const seed = section(recipe, "Seed");
  return { boot, healthCheck, ...(seed !== undefined && { seed }) };
}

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

/** The time limit when the Test section names none. */
export const DEFAULT_TEST_TIME_LIMIT_SECONDS = 10 * 60;
/** The longest time limit honoured: the tests run in silence, so they must end before the 20-minute stall. */
export const MAX_TEST_TIME_LIMIT_SECONDS = 15 * 60;

const TIME_LIMIT = /time limit\W*(\d+)\s*(minutes?|mins?|m|seconds?|secs?|s)\b/i;

/**
 * The Run Recipe's test command: its Test section's first code block, else its
 * first inline code, else its first line; with the section's "Time limit: N
 * minutes" (or seconds), 10 minutes by default and 15 at most. Undefined when
 * the recipe has no Test section, or it says None.
 */
export function testCommand(recipe: string): FinishCheckRequest | undefined {
  const text = section(recipe, "Test");
  if (text === undefined) return undefined;
  const lines = text.split("\n");
  const fence = lines.findIndex((line) => /^\s*(```|~~~)/.test(line));
  let command: string | undefined;
  if (fence !== -1) {
    const close = lines.findIndex((line, index) => index > fence && /^\s*(```|~~~)/.test(line));
    command = lines.slice(fence + 1, close === -1 ? undefined : close).join("\n").trim();
  } else {
    const inline = /`([^`]+)`/.exec(text)?.[1];
    command = (inline ?? lines.find((line) => line.trim() !== "")!).replace(/^\s*[-*+]\s+/, "").trim();
  }
  if (command === "" || /^none\.?$/i.test(command)) return undefined;
  const limit = TIME_LIMIT.exec(text);
  const seconds = limit ? Number(limit[1]) * (limit[2]!.toLowerCase().startsWith("m") ? 60 : 1) : DEFAULT_TEST_TIME_LIMIT_SECONDS;
  return { command, timeoutSeconds: Math.min(Math.max(seconds, 1), MAX_TEST_TIME_LIMIT_SECONDS) };
}
