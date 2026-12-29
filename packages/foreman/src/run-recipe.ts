import type { FinishCheckLint, FinishCheckRequest, SyncStep } from "./ports/index.ts";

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

/** Where the recipe's `## <heading>` section is: its heading's line, and the line after its last. Undefined if missing. */
function sectionBounds(lines: readonly string[], heading: string): { start: number; end: number } | undefined {
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (start === -1) return undefined;
  let end = start + 1;
  let fenced = false;
  for (; end < lines.length; end++) {
    if (/^\s*(```|~~~)/.test(lines[end]!)) fenced = !fenced;
    if (!fenced && /^#{1,2}\s/.test(lines[end]!)) break;
  }
  return { start, end };
}

/** The text of the recipe's `## <heading>` section, up to the next heading of its level or above, or undefined if empty or missing. */
export function section(recipe: string, heading: string): string | undefined {
  const lines = recipe.split("\n");
  const bounds = sectionBounds(lines, heading);
  if (bounds === undefined) return undefined;
  const text = lines.slice(bounds.start + 1, bounds.end).join("\n").trim();
  return text === "" ? undefined : text;
}

/** Whether the recipe has a `## <heading>` section at all, even an empty one or one that says None. */
export function hasSection(recipe: string, heading: string): boolean {
  return sectionBounds(recipe.split("\n"), heading) !== undefined;
}

/** A Run Recipe section `## <heading>` that runs `command`. */
function commandSection(heading: string, command: string): string {
  return `## ${heading}\n\n\`\`\`sh\n${command.trim()}\n\`\`\``;
}

/** A Run Recipe's Test section that runs `command`. */
export function testSection(command: string): string {
  return commandSection("Test", command);
}

/** A Run Recipe's Lint section that runs `command`, with the default time limit. */
export function lintSection(command: string): string {
  return commandSection("Lint", command);
}

/**
 * The recipe with `lintSectionText` (a whole `## Lint` section) added right
 * after its Test section, else at its end. The recipe should have no Lint
 * section yet: one it has is left as it is, beside the new one.
 */
export function withLintSection(recipe: string, lintSectionText: string): string {
  const lines = recipe.split("\n");
  const test = sectionBounds(lines, "Test");
  const after = test === undefined ? [] : lines.slice(test.end);
  if (test === undefined || after.every((line) => line.trim() === "")) {
    return recipe.trim() === "" ? `${lintSectionText}\n` : `${recipe.trimEnd()}\n\n${lintSectionText}\n`;
  }
  const before = lines.slice(0, test.end);
  while (before.length > 0 && before.at(-1)!.trim() === "") before.pop();
  return [...before, "", lintSectionText, "", ...after.slice(after.findIndex((line) => line.trim() !== ""))].join("\n");
}

/**
 * The recipe with `testSectionText` (a whole `## Test` section) as its Test
 * section: in place of the one it has (one that says None), else at its end.
 */
export function withTestSection(recipe: string, testSectionText: string): string {
  const lines = recipe.split("\n");
  const bounds = sectionBounds(lines, "Test");
  if (bounds === undefined) return recipe.trim() === "" ? `${testSectionText}\n` : `${recipe.trimEnd()}\n\n${testSectionText}\n`;
  const after = lines.slice(bounds.end);
  return [...lines.slice(0, bounds.start), testSectionText, ...(after.length > 0 ? ["", ...after] : [""])].join("\n");
}

/**
 * The recipe with `line` in its `## <heading>` section: in place of the first
 * line `replaces` picks, else after the section's last line of text. A recipe
 * without the section gets it at its end.
 */
export function withSectionLine(recipe: string, heading: string, line: string, replaces: (line: string) => boolean = () => false): string {
  const lines = recipe.split("\n");
  const bounds = sectionBounds(lines, heading);
  if (bounds === undefined) return `${recipe.trimEnd()}${recipe.trim() === "" ? "" : "\n\n"}## ${heading}\n\n${line}\n`;
  const inSection = lines.slice(bounds.start + 1, bounds.end);
  const replaced = inSection.findIndex(replaces);
  if (replaced !== -1) {
    lines[bounds.start + 1 + replaced] = line;
    return lines.join("\n");
  }
  const lastText = inSection.findLastIndex((candidate) => candidate.trim() !== "");
  if (lastText === -1) {
    // A section that is only its heading: the line goes between blank lines.
    return [...lines.slice(0, bounds.start + 1), "", line, "", ...lines.slice(bounds.start + 1).filter((_, index) => index >= inSection.length)].join("\n");
  }
  const at = bounds.start + 1 + lastText + 1;
  return [...lines.slice(0, at), line, ...lines.slice(at)].join("\n");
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

/** "None." opening a section, maybe with more after it: "None. Orders are started from the UI, with a repo such as `you/demo`". */
const OPENS_WITH_NONE = /^\s*(?:[-*+]\s+)?none\s*(?:[.,;:(–—-]|$)/im;

/**
 * A section's command: its first code block, else its first inline code, else
 * its first line. Undefined if empty or None: code named in the words after a
 * "None." isn't the command.
 */
export function sectionCommand(text: string): string | undefined {
  const block = codeBlock(text);
  if (block === undefined && OPENS_WITH_NONE.test(text.trimStart().split("\n", 1)[0]!)) return undefined;
  const command = block ?? (/`([^`]+)`/.exec(text)?.[1] ?? text.split("\n").find((line) => line.trim() !== "")!).replace(/^\s*[-*+]\s+/, "").trim();
  return saysNone(command) ? undefined : command;
}

/** A section's first fenced code block (``` or ~~~), trimmed; undefined when it has none. */
function codeBlock(text: string): string | undefined {
  const lines = text.split("\n");
  const fence = lines.findIndex((line) => /^\s*(```|~~~)/.test(line));
  if (fence === -1) return undefined;
  const close = lines.findIndex((line, index) => index > fence && /^\s*(```|~~~)/.test(line));
  return lines.slice(fence + 1, close === -1 ? undefined : close).join("\n").trim();
}

/** Whether a section's command or script is empty, or says None. */
function saysNone(command: string): boolean {
  return command === "" || /^none\.?$/i.test(command);
}

/**
 * The Run Recipe's test command: its Test section's first code block, else its
 * first inline code, else its first line; with the section's "Time limit: N
 * minutes" (or seconds), 10 minutes by default and 15 at most. Undefined when
 * the recipe has no Test section, or it says None. An optional `## Test
 * (failed first)` section, read the same way, gives the command the finish
 * check runs first after a failure (rerunning only the tests that failed).
 */
export function testCommand(recipe: string): FinishCheckRequest | undefined {
  const test = timedSectionCommand(recipe, "Test", DEFAULT_TEST_TIME_LIMIT_SECONDS, MAX_TEST_TIME_LIMIT_SECONDS);
  if (test === undefined) return undefined;
  const failedFirstText = section(recipe, "Test (failed first)");
  const failedFirstCommand = failedFirstText === undefined ? undefined : sectionCommand(failedFirstText);
  return { ...test, ...(failedFirstCommand !== undefined && { failedFirstCommand }), ...lintPart(recipe) };
}

/** The time limit when the Lint section names none. */
export const DEFAULT_LINT_TIME_LIMIT_SECONDS = 2 * 60;
/**
 * The longest Lint time limit honoured. The hook says nothing until its end, so
 * Lint and the tests at their longest must both end before the 20-minute stall
 * (`STALL_TIMEOUT_MS`), with time to spare for the cheap checks.
 */
export const MAX_LINT_TIME_LIMIT_SECONDS = 3 * 60;

/**
 * The Run Recipe's Lint command, read like the Test section's: its `## Lint`
 * section's first code block, else its first inline code, else its first
 * line; with the section's own "Time limit:", 2 minutes by default and 3 at
 * most. Undefined when the recipe has no Lint section, or it says None. The
 * finish check runs it before the tests, and a failure stops them.
 */
export function lintCommand(recipe: string): FinishCheckLint | undefined {
  return timedSectionCommand(recipe, "Lint", DEFAULT_LINT_TIME_LIMIT_SECONDS, MAX_LINT_TIME_LIMIT_SECONDS);
}

/** `{ lint }` when the recipe has a Lint command, else nothing: a request without Lint is as it was. */
export function lintPart(recipe: string): { lint: FinishCheckLint } | Record<string, never> {
  const lint = lintCommand(recipe);
  return lint === undefined ? {} : { lint };
}

/** The time limit when the Test (one file) section names none. */
export const DEFAULT_ONE_FILE_TIME_LIMIT_SECONDS = 5 * 60;
/** The longest Test (one file) time limit honoured: the review waits for it. */
export const MAX_ONE_FILE_TIME_LIMIT_SECONDS = 10 * 60;

/**
 * The Run Recipe's command for running one named test file (#358), read like
 * the Test section's: `{file}` is where the file's path goes, `{report}` where
 * it writes its JUnit report. Lines before the first with `{file}` run once.
 * Its own "Time limit:" is for all the files together, 5 minutes by default
 * and 10 at most. Undefined without the section, one that says None, or one
 * that lacks either place.
 */
export function oneFileTestCommand(recipe: string): { readonly command: string; readonly timeoutSeconds: number } | undefined {
  const test = timedSectionCommand(recipe, "Test (one file)", DEFAULT_ONE_FILE_TIME_LIMIT_SECONDS, MAX_ONE_FILE_TIME_LIMIT_SECONDS);
  return test !== undefined && test.command.includes("{file}") && test.command.includes("{report}") ? test : undefined;
}

/** The time limit when the Sync section names none. */
export const DEFAULT_SYNC_TIME_LIMIT_SECONDS = 5 * 60;
/** The longest Sync time limit honoured: a Run is silent until it ends, so it must be well inside the 20-minute stall. */
export const MAX_SYNC_TIME_LIMIT_SECONDS = 10 * 60;

/**
 * The Run Recipe's Sync step (#361), read like the Test section's: the
 * command that brings the packages its Warm step installed in line with a
 * branch whose Warm inputs differ, with its own "Time limit:", 5 minutes by
 * default and 10 at most. Undefined when the recipe has no Sync section, it
 * says None, or there is no Warm step with inputs to tell a difference by.
 */
export function syncStep(recipe: string): SyncStep | undefined {
  const inputs = warmStep(recipe)?.inputs ?? [];
  const sync = timedSectionCommand(recipe, "Sync", DEFAULT_SYNC_TIME_LIMIT_SECONDS, MAX_SYNC_TIME_LIMIT_SECONDS);
  return sync === undefined || inputs.length === 0 ? undefined : { ...sync, inputs };
}

/** A section's command with its "Time limit: N minutes" (or seconds): `fallback` without one, `max` at most. */
function timedSectionCommand(recipe: string, heading: string, fallback: number, max: number): { command: string; timeoutSeconds: number } | undefined {
  const text = section(recipe, heading);
  if (text === undefined) return undefined;
  const command = sectionCommand(text);
  if (command === undefined) return undefined;
  const limit = TIME_LIMIT.exec(text);
  const seconds = limit ? Number(limit[1]) * (limit[2]!.toLowerCase().startsWith("m") ? 60 : 1) : fallback;
  return { command, timeoutSeconds: Math.min(Math.max(seconds, 1), max) };
}

/**
 * What a Repo image runs warm (spec #175, change 6): the Run Recipe's
 * `## Warm` script, run as the image's last repo layer, as the sandbox user,
 * with only the repo paths its `## Warm inputs` section lists copied in.
 */
export interface WarmStep {
  /** The Warm section's first code block, else its whole text. */
  readonly script: string;
  /** Repo-relative paths (files or folders, without a trailing `/`), in the order listed, each once. */
  readonly inputs: readonly string[];
}

/** A list item's path, maybe in backticks. */
const INPUT_ITEM = /^\s*[-*+]\s+`?([^`\s]+)`?/;

/**
 * A Warm input as a clean repo-relative path (no `./`, no trailing `/`), or
 * undefined for one that isn't inside the repo (absolute, or climbing out
 * with `..`).
 */
export function warmInputPath(raw: string): string | undefined {
  if (raw.startsWith("/") || raw.startsWith("\\")) return undefined;
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) return undefined;
  return parts.join("/");
}

/**
 * The Run Recipe's Warm step: its `## Warm` section's first code block (else
 * the section's text) and the paths its `## Warm inputs` section lists, one
 * per bullet. Undefined without a Warm section, or one that says None. An
 * input outside the repo is left out.
 */
export function warmStep(recipe: string): WarmStep | undefined {
  const text = section(recipe, "Warm");
  if (text === undefined) return undefined;
  const script = codeBlock(text) ?? text;
  if (saysNone(script)) return undefined;
  const inputs: string[] = [];
  for (const line of (section(recipe, "Warm inputs") ?? "").split("\n")) {
    const raw = INPUT_ITEM.exec(line)?.[1];
    const path = raw === undefined ? undefined : warmInputPath(raw);
    if (path !== undefined && !inputs.includes(path)) inputs.push(path);
  }
  return { script, inputs };
}
