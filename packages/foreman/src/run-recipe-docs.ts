import { diffCheckLine, globs } from "./diff-check-settings.ts";
import type { FinishCheckRequest } from "./ports/index.ts";
import { DEFAULT_TEST_TIME_LIMIT_SECONDS, lintPart, section, testCommand, warmInputPath } from "./run-recipe.ts";

/**
 * Where a Target Repo keeps its docs (#196), from its Run Recipe's optional
 * `## Docs` section, read on the default branch like the rest of the recipe:
 *
 * ```md
 * ## Docs
 *
 * - changelog: docs/changelog.mdx (under "Unreleased")
 * - docs: docs/**\/*.mdx, README.md
 * - surface: src/app/api/**, src/app/models.py
 * - generated: make check-openapi check-docs-nav
 * ```
 *
 * The docs Lens reviews Tickets that change the `surface` against the `docs`
 * (lenses.ts); the Order writes one `changelog` entry before Verifying
 * (changelog.ts); the finish check runs each `generated` command after the
 * tests (`finishCheckCommand`). A repo without the section gets none of these.
 */
export interface DocsSection {
  /** The changelog file, and where new entries go in it, as the recipe says ("under "Unreleased""). */
  readonly changelog?: { readonly path: string; readonly placement?: string };
  /** Repo-relative globs of the user docs. */
  readonly docs: readonly string[];
  /** Repo-relative globs of the paths whose change is user-visible. */
  readonly surface: readonly string[];
  /** Shell commands that fail when a generated doc is stale, in the order listed. */
  readonly generated: readonly string[];
}

/** The section, if the recipe has one, and why any line of it was left out. */
export interface DocsSectionRead {
  readonly docs?: DocsSection;
  /** Every line that couldn't be read, by its number in the section, in one sentence. */
  readonly problem?: string;
}

const KEYS = ["changelog", "docs", "surface", "generated"] as const;
const BULLET = /^\s*[-*+]\s/;
/** A changelog value: its path, maybe in backticks, then where entries go, maybe in parentheses. */
const CHANGELOG_VALUE = /^`?([^`\s]+)`?\s*(.*)$/;

/**
 * The Run Recipe's Docs section (undefined without one). Lines are `key:
 * value`, maybe bullets; prose without a known key is skipped. A bullet with
 * an unknown key, a path outside the repo, an empty value or a second
 * changelog is left out, and `problem` says why, line by line, as the Diff
 * check does; the rest of the section still counts. Pure.
 */
export function docsSection(recipe: string | undefined): DocsSectionRead {
  const text = recipe === undefined ? undefined : section(recipe, "Docs");
  if (text === undefined) return {};
  let changelog: DocsSection["changelog"];
  const docs: string[] = [];
  const surface: string[] = [];
  const generated: string[] = [];
  const problems: string[] = [];
  let fenced = false;
  text.split("\n").forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced || /^\s*(```|~~~)/.test(line) || line.trim() === "") return;
    const problem = (why: string) => problems.push(`line ${index + 1}: ${why}`);
    const setting = diffCheckLine(line, index + 1);
    if (setting === undefined || !(KEYS as readonly string[]).includes(setting.key)) {
      if (BULLET.test(line)) problem(`${setting?.written ?? line.replace(BULLET, "").trim()} isn't a Docs setting (${KEYS.join(", ")})`);
      return;
    }
    const value = setting.value;
    switch (setting.key as (typeof KEYS)[number]) {
      case "changelog": {
        const [, raw, rest] = CHANGELOG_VALUE.exec(value) ?? [];
        if (raw === undefined) return void problem("changelog names no file");
        if (changelog !== undefined) return void problem("changelog is given twice");
        const path = /[*?]/.test(raw) ? undefined : warmInputPath(raw);
        if (path === undefined) return void problem(`the changelog must be one file in the repo, not ${raw}`);
        const placement = rest!.trim().replace(/^\((.*)\)$/, "$1").trim();
        changelog = { path, ...(placement !== "" && { placement }) };
        return;
      }
      case "docs":
      case "surface": {
        const given = globs(value);
        if (given.length === 0) return void problem(`${setting.key} names no paths`);
        const into = setting.key === "docs" ? docs : surface;
        for (const glob of given) {
          if (inRepo(glob)) into.push(glob);
          else problem(`${glob} isn't a path in the repo`);
        }
        return;
      }
      case "generated": {
        const command = value.replace(/^`+|`+$/g, "").trim();
        if (command === "") return void problem("generated names no command");
        generated.push(command);
        return;
      }
    }
  });
  return {
    docs: { ...(changelog !== undefined && { changelog }), docs, surface, generated },
    ...(problems.length > 0 && { problem: `The Run Recipe's Docs section has lines that couldn't be read, which are left out: ${problems.join("; ")}.` }),
  };
}

/** A glob inside the repo: relative, never climbing out with `..`. */
function inRepo(glob: string): boolean {
  return !glob.startsWith("/") && !glob.startsWith("\\") && !glob.split("/").includes("..");
}

/** A command that may be joined with `&&` as it is: one line, commands joined by `&&` at most, no other lists, pipes, comments, subshells or substitutions. */
function simpleCommand(command: string): boolean {
  return !/[\n;&|#()`]|\$\(/.test(command.replaceAll("&&", ""));
}

/**
 * What an Implementer Run's finish check runs: the Run Recipe's Test command,
 * then each of its Docs section's `generated` commands, each only once
 * everything before it passed, so a stale generated doc fails the check with
 * its command's output and the agent regenerates it before it stops. A part
 * that isn't one simple command runs in its own subshell. The Test section's
 * time limit (or the default) covers them all, and its `## Test (failed
 * first)` command and its Lint command (which runs on its own, before
 * them) are kept. Undefined with neither a Test command nor a
 * generated one.
 */
export function finishCheckCommand(recipe: string): FinishCheckRequest | undefined {
  const test = testCommand(recipe);
  const generated = docsSection(recipe).docs?.generated ?? [];
  if (generated.length === 0) return test;
  const parts = [...(test === undefined ? [] : [test.command]), ...generated];
  const command = parts.length === 1 ? parts[0]! : parts.map((part) => (simpleCommand(part) ? part : `(\n${part}\n)`)).join(" && ");
  return { ...(test ?? { timeoutSeconds: DEFAULT_TEST_TIME_LIMIT_SECONDS, ...lintPart(recipe) }), command };
}
