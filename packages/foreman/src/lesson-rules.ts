import { diffCheckSettings, MAX_PATTERN_LENGTH, type DiffCheckSettings } from "./diff-check-settings.ts";
import { lessonId, type BrainLesson } from "./lessons.ts";
import { withSectionLine } from "./run-recipe.ts";
import { plural } from "./text.ts";

/**
 * Lessons that harden into rules: once a Brain lesson's mistake recurred
 * `promoteAfter` times despite the lesson, the Retro is asked for a Diff check
 * rule that catches it (a forbidden pattern or a lower limit) for the Target
 * Repo's Run Recipe instead of another repeat. Pure.
 */

/** A Diff check rule a Retro Run proposed: the lesson it enforces, and its line for the Run Recipe's `## Diff check` section. */
export interface ProposedRule {
  readonly lesson: string;
  readonly line: string;
}

const RULE_BLOCK = /<diff-check-rule(?:\s+lesson\s*=\s*"([^"]*)")?\s*>([\s\S]*?)<\/diff-check-rule>/g;

/** The Diff check rules a Retro Run proposed, and its retro without their blocks. */
export function takeDiffCheckRules(summary: string): { retro: string; rules: ProposedRule[] } {
  const rules = [...summary.matchAll(RULE_BLOCK)].map((match) => ({ lesson: (match[1] ?? "").trim(), line: match[2]!.trim() }));
  return { retro: summary.replace(RULE_BLOCK, "").trim(), rules };
}

/** True if the lesson recurred often enough to become a rule, and the Target Repo's Run Recipe doesn't enforce it yet. */
export function shouldEnforce(lesson: BrainLesson, targetRepo: string, promoteAfter: number): boolean {
  return lesson.recurrences >= promoteAfter && !(lesson.enforcedIn ?? []).includes(targetRepo);
}

/** The Diff check's limits and patterns in words, for the Retro to tighten. */
function settingsText(settings: DiffCheckSettings): string {
  const { rules } = settings;
  const patterns = rules.patterns.length === 0 ? "no forbidden patterns" : `forbidden patterns ${rules.patterns.map((pattern) => pattern.name).join(", ")}`;
  return `new files up to ${rules.maxNewFileLines} lines; a pass up to ${rules.maxChangeLines} changed lines; ${patterns}`;
}

/** Asks the Retro for a Diff check rule for each lesson to enforce, or nothing when there are none. */
export function ruleRequest(lessons: readonly BrainLesson[], targetRepo: string, settings: DiffCheckSettings, promoteAfter: number): string[] {
  if (lessons.length === 0) return [];
  return [
    "## Lessons to enforce",
    "",
    `These lessons recurred ${plural(promoteAfter, "time")} or more despite being taught, so advice isn't enough. For each one whose mistake a scan of the lines a pass adds could catch in ${targetRepo}, propose one rule for its Run Recipe's \`## Diff check\` section instead of another repeat, in a block of its own:`,
    `<diff-check-rule lesson="<lesson id>">pattern <name>: /<regex>/<flags> in <paths></diff-check-rule>`,
    `A pattern fails a pass that adds a line matching the JavaScript regex in the files the comma-separated globs name (e.g. \`src/**\`). Its name has only letters, digits, ".", "_" and "-"; its flags are any of i, m, s and u; its regex is at most ${MAX_PATTERN_LENGTH} characters. Make it narrow enough that correct code never trips it.`,
    "A rule may instead lower a limit: `new file lines: <N>` or `change lines: <N>`.",
    `The Diff check of ${targetRepo} today: ${settingsText(settings)}.`,
    "The owner approves each rule as a pull request against the Run Recipe. Leave out a lesson no such rule could catch.",
    "",
    ...lessons.map((lesson) => `- \`${lessonId(lesson.path)}\`: ${lesson.title} (recurred ${plural(lesson.recurrences, "time")})`),
    "",
  ];
}

/** The Run Recipe's section a rule joins. */
const DIFF_CHECK = "Diff check";
const LIMITS = { "new file lines": "maxNewFileLines", "change lines": "maxChangeLines" } as const;
const PROBLEM_PREFIX = /^The Run Recipe's Diff check section couldn't be read, so the default Diff check applies: /;

/** Why the Diff check settings can't read a section, without their preamble or line numbers. */
function problemText(problem: string): string {
  return problem.replace(PROBLEM_PREFIX, "").replace(/\.$/, "").replace(/line \d+: /g, "");
}

/**
 * The Run Recipe with the rule in its `## Diff check` section, as one bullet:
 * a new forbidden pattern, or a limit lower than the one that applies today
 * (replacing the section's line for it). Anything else, or a rule the Diff
 * check settings (diff-check-settings.ts) can't read, is refused with why.
 */
export function withDiffCheckRule(recipe: string, rule: string): { ok: true; recipe: string; line: string } | { ok: false; error: string } {
  const written = rule.trim().replace(/^[-*+]\s+/, "").trim();
  if (written === "") return { ok: false, error: "it names no rule" };
  if (written.includes("\n")) return { ok: false, error: "a rule is one line" };
  const line = `- ${written}`;
  const alone = diffCheckSettings(`## ${DIFF_CHECK}\n\n${line}\n`);
  if (alone.problem !== undefined) return { ok: false, error: problemText(alone.problem) };
  const before = diffCheckSettings(recipe);
  if (before.problem !== undefined) return { ok: false, error: "the Run Recipe's Diff check section can't be read today, so no rule can join it" };
  const key = written.slice(0, written.indexOf(":")).replace(/\*\*|`/g, "").trim().toLowerCase().replace(/\s+/g, " ");
  let after: string;
  if (/^pattern\s/.test(key)) {
    after = withSectionLine(recipe, DIFF_CHECK, line);
  } else if (key in LIMITS) {
    const limit = LIMITS[key as keyof typeof LIMITS];
    const value = alone.rules[limit];
    if (value >= before.rules[limit]) return { ok: false, error: `a rule may only lower the ${key} limit, which is ${before.rules[limit]} today` };
    after = withSectionLine(recipe, DIFF_CHECK, line, (candidate) => sameSetting(candidate, key));
  } else {
    return { ok: false, error: `a rule is a pattern or a lower limit (new file lines, change lines), not “${key}”` };
  }
  const read = diffCheckSettings(after);
  if (read.problem !== undefined) return { ok: false, error: problemText(read.problem) };
  return { ok: true, recipe: after, line };
}

/** True for a section line that sets `key`, e.g. "- **change lines**: 1200". */
function sameSetting(line: string, key: string): boolean {
  const setting = /^\s*(?:[-*+]\s+)?([^:]+?)\s*:/.exec(line);
  return setting !== null && setting[1]!.replace(/\*\*|`/g, "").trim().toLowerCase().replace(/\s+/g, " ") === key;
}
