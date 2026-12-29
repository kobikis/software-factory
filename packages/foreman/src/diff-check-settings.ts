import { DEFAULT_DIFF_CHECK_RULES, type DiffCheckPattern, type DiffCheckRules, type DiffCheckSeverity } from "./diff-check.ts";
import { section } from "./run-recipe.ts";

/**
 * A Target Repo's Diff check settings, from its Run Recipe's `## Diff check`
 * section, which the Foreman reads on the default branch so a Ticket's own
 * changes can never loosen them:
 *
 * ```md
 * ## Diff check
 *
 * - new file lines: 400
 * - change lines: 1200
 * - mode: warn
 * - ignored: vendor/**
 * - generated: src/gen/**
 * - test files: **\/*.check.ts
 * - prose files: docs/**\/*.html
 * - pattern no-console: /console\.log\(/ in src/**
 * ```
 *
 * Limits replace the defaults; ignored, generated, test and prose globs add
 * to them; `mode` makes size and pattern findings fail or warn (without it, a
 * change over its limit only warns, and the rest fail). `- area …`
 * lines belong to the Lenses (lenses.ts) and are skipped here, and so is any
 * line that isn't a setting or a bullet. Nothing here touches the credential
 * rule. A section with any line it can't read fails closed: the whole
 * section falls back to the defaults, and `problem` says why, line by line.
 */
export interface DiffCheckSettings {
  /** The rules the section gives, or the defaults. A Ticket's removable tests are added per pass. */
  readonly rules: DiffCheckRules;
  /** Whether the recipe has a Diff check section at all. */
  readonly fromRecipe: boolean;
  /** Why the section couldn't be read, so the defaults apply. */
  readonly problem?: string;
  /** The same, line by line: each line it couldn't read (1 is the section's first line after its heading) and why. */
  readonly problems?: readonly DiffCheckLineProblem[];
}

/** A line of the Diff check section that couldn't be read, and why, in words. */
export interface DiffCheckLineProblem {
  readonly line: number;
  readonly why: string;
}

/** One `key: value` line of a Run Recipe's `## Diff check` section, as both its readers see it. */
export interface DiffCheckLine {
  /** The line's number in the section, from 1. */
  readonly number: number;
  /** Whether it is a bullet (`-`, `*` or `+`). */
  readonly bullet: boolean;
  /** Its key as written, without bold or backticks, spaces collapsed: "pattern no-console". */
  readonly written: string;
  /** The same, lower case: what a key is matched on. */
  readonly key: string;
  readonly value: string;
}

/** The longest regex a pattern may have: each one runs over every added line in its paths. */
export const MAX_PATTERN_LENGTH = 300;

/** "- key: value": maybe a bullet, the key maybe in bold or backticks, split at the first colon. */
const SETTING = /^\s*([-*+]\s+)?([^:]+?)\s*:(.*)$/;
const BULLET = /^\s*[-*+]\s/;
const PATTERN_KEY = /^pattern(?:\s+(.*))?$/i;
const PATTERN_NAME = /^[\w.-]+$/;
const PATTERN_VALUE = /^\/(.+?)\/([a-z]*)(?:\s+in\s+(.+))?$/i;
const ALLOWED_FLAGS = /^[imsu]*$/;

/** Comma-separated globs, each maybe in backticks. */
export function globs(text: string): string[] {
  return text
    .split(",")
    .map((glob) => glob.trim().replace(/^`+|`+$/g, "").trim())
    .filter((glob) => glob !== "");
}

/** A setting's key as a line writes it, without bold or backticks, spaces collapsed: "**Change  lines**" is "Change lines". */
export function writtenKey(key: string): string {
  return key.replace(/\*\*|`/g, "").trim().replace(/\s+/g, " ");
}

/** A setting's key as it is matched: written, in lower case. */
export function settingKey(key: string): string {
  return writtenKey(key).toLowerCase();
}

/** One line of the section read as `key: value`, or undefined for a line that isn't one. */
export function diffCheckLine(line: string, number = 1): DiffCheckLine | undefined {
  const setting = SETTING.exec(line);
  if (!setting) return undefined;
  const written = writtenKey(setting[2]!);
  return { number, bullet: setting[1] !== undefined, written, key: written.toLowerCase(), value: setting[3]!.trim() };
}

/**
 * The `- area <name>: <globs>` lines of a Run Recipe's Diff check section,
 * which belong to the Lenses (lenses.ts): the area as written, in lower case,
 * and its globs.
 */
export function diffCheckAreaLines(recipe: string | undefined): { readonly area: string; readonly globs: readonly string[] }[] {
  const text = recipe === undefined ? undefined : section(recipe, "Diff check");
  return (text?.split("\n") ?? []).flatMap((line) => {
    const read = diffCheckLine(line);
    const area = read === undefined ? null : /^area\s+(\S+)$/.exec(read.key);
    return area ? [{ area: area[1]!, globs: globs(read!.value) }] : [];
  });
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The Diff check settings of a Run Recipe (undefined: no recipe). Pure. */
export function diffCheckSettings(recipe: string | undefined): DiffCheckSettings {
  const text = recipe === undefined ? undefined : section(recipe, "Diff check");
  if (text === undefined) return { rules: DEFAULT_DIFF_CHECK_RULES, fromRecipe: false };
  const rules: Mutable<DiffCheckRules> = { ...DEFAULT_DIFF_CHECK_RULES };
  const patterns: DiffCheckPattern[] = [];
  const seen = new Set<string>();
  const problems: DiffCheckLineProblem[] = [];
  text.split("\n").forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line) || line.trim() === "") return;
    const problem = (why: string) => problems.push({ line: index + 1, why });
    const setting = diffCheckLine(line, index + 1);
    if (!setting) {
      if (BULLET.test(line)) problem(`“${line.trim().replace(BULLET, "").trim()}” isn't a Diff check setting`);
      return;
    }
    const { written, key, value } = setting;
    if (key === "area" || key.startsWith("area ")) return;
    const patternKey = PATTERN_KEY.exec(written);
    if (patternKey) {
      const name = patternKey[1]?.trim().replace(/^`+|`+$/g, "");
      if (name === undefined || name === "") return void problem("a pattern needs a name: pattern <name>: /regex/flags in <paths>");
      if (!PATTERN_NAME.test(name)) return void problem(`pattern names may only have letters, digits, “.”, “_” and “-”, not “${name}”`);
      if (seen.has(`pattern ${name}`)) return void problem(`pattern ${name} is given twice`);
      seen.add(`pattern ${name}`);
      const parts = PATTERN_VALUE.exec(value.replace(/^`(\/.*\/[a-z]*)`/i, "$1"));
      if (!parts) return void problem(`pattern ${name} needs its regex as /regex/flags`);
      const [, regex, flags, paths] = parts;
      if (!ALLOWED_FLAGS.test(flags!)) return void problem(`pattern ${name} may only use the flags i, m, s and u`);
      if (regex!.length > MAX_PATTERN_LENGTH) return void problem(`pattern ${name}'s regex is longer than ${MAX_PATTERN_LENGTH} characters`);
      try {
        new RegExp(regex!, flags);
      } catch {
        return void problem(`pattern ${name}'s regex doesn't compile`);
      }
      const risk = regexRisk(regex!);
      if (risk === "backreference") return void problem(`pattern ${name} uses a backreference, which isn't allowed`);
      if (risk === "nested") {
        return void problem(
          `pattern ${name} repeats a group that itself repeats or has alternatives, which can take forever on some lines; rewrite it without the nesting`,
        );
      }
      const where = paths === undefined ? ["**"] : globs(paths);
      if (where.length === 0) return void problem(`pattern ${name} names no paths after “in”`);
      patterns.push({ name, regex: regex!, ...(flags !== "" && { flags }), paths: where });
      return;
    }
    if (!SETTINGS.has(key)) {
      // A line of prose with a colon is fine; a bullet must be a setting.
      if (setting.bullet) problem(`${key} isn't a Diff check setting`);
      return;
    }
    const name = SETTINGS.get(key)!;
    if (seen.has(name)) return void problem(`${name} is given twice`);
    seen.add(name);
    const read = SETTING_READERS[name](value, rules);
    if (read !== undefined) problem(read);
  });
  if (problems.length > 0) {
    return {
      rules: DEFAULT_DIFF_CHECK_RULES,
      fromRecipe: true,
      problem: `The Run Recipe's Diff check section couldn't be read, so the default Diff check applies: ${problems.map(({ line, why }) => `line ${line}: ${why}`).join("; ")}.`,
      problems,
    };
  }
  return { rules: { ...rules, ...(patterns.length > 0 && { patterns }) }, fromRecipe: true };
}

const QUANTIFIER = /^(?:[*+?]|\{\d+(?:,\d*)?\})/;

/**
 * Why a compiling regex could still freeze the process that runs it, or
 * undefined: a backreference, or a nested quantifier (a group repeated by
 * `*`, `+` or `{n,}`/`{n,m}` that itself holds a quantifier or alternatives:
 * `(a+)+`, `(a*)*`, `(a|aa)+`), the shapes that backtrack exponentially.
 * Deliberately strict: `(foo|bar)+` is refused too. The scan is still bounded
 * at run time (diff-check-patterns.ts); this keeps the slow shapes out of a
 * Run Recipe in the first place. Pure.
 */
export function regexRisk(source: string): "nested" | "backreference" | undefined {
  /** Each open group: whether it holds a quantifier or an alternative. */
  const groups: boolean[] = [false];
  let i = 0;
  while (i < source.length) {
    const char = source[i]!;
    if (char === "(") {
      groups.push(false);
      i++;
      const opening = /^\?(?:[:=!]|<[=!]|<[A-Za-z_$][\w$]*>)/.exec(source.slice(i));
      if (opening) i += opening[0].length;
    } else if (char === ")") {
      const risky = groups.length > 1 ? groups.pop()! : false;
      i++;
      const quantifier = QUANTIFIER.exec(source.slice(i))?.[0];
      if (quantifier !== undefined) {
        const bounds = /^\{(\d+)(?:,(\d*))?\}$/.exec(quantifier);
        const repeats = quantifier === "*" || quantifier === "+" || (bounds !== null && (bounds[2] === undefined ? Number(bounds[1]) > 1 : bounds[2] === "" || Number(bounds[2]) > 1));
        if (repeats && risky) return "nested";
        i += quantifier.length;
        if (source[i] === "?") i++;
      }
      if (risky || quantifier !== undefined) groups[groups.length - 1] = true;
    } else if (char === "|") {
      groups[groups.length - 1] = true;
      i++;
    } else {
      // One atom: an escape, a character class, or a character.
      if (char === "\\") {
        const next = source[i + 1] ?? "";
        if (/[1-9]/.test(next) || (next === "k" && source[i + 2] === "<")) return "backreference";
        i += 2;
      } else if (char === "[") {
        // Skip to the class's closing bracket.
        i++;
        while (i < source.length && source[i] !== "]") i += source[i] === "\\" ? 2 : 1;
        i++;
      } else i++;
      const quantifier = QUANTIFIER.exec(source.slice(i))?.[0];
      if (quantifier !== undefined) {
        groups[groups.length - 1] = true;
        i += quantifier.length;
        if (source[i] === "?") i++;
      }
    }
  }
  return undefined;
}

type SettingName = "new file lines" | "change lines" | "mode" | "ignored" | "generated" | "test files" | "prose files";

/** Each key a line may use, and the setting it names. */
const SETTINGS = new Map<string, SettingName>([
  ["new file lines", "new file lines"],
  ["change lines", "change lines"],
  ["mode", "mode"],
  ["ignored", "ignored"],
  ["ignore", "ignored"],
  ["generated", "generated"],
  ["test files", "test files"],
  ["prose files", "prose files"],
]);

/** A limit: a whole number of at least 1. */
function limit(name: SettingName, value: string): number | string {
  return /^\d+$/.test(value) && Number(value) >= 1 ? Number(value) : `${name} must be a whole number of at least 1, not “${value}”`;
}

/** Each setting's reader: it sets the rules from the line's value, or returns why it can't. */
const SETTING_READERS: Readonly<Record<SettingName, (value: string, rules: Mutable<DiffCheckRules>) => string | undefined>> = {
  "new file lines"(value, rules) {
    const read = limit("new file lines", value);
    if (typeof read === "string") return read;
    rules.maxNewFileLines = read;
  },
  "change lines"(value, rules) {
    const read = limit("change lines", value);
    if (typeof read === "string") return read;
    rules.maxChangeLines = read;
  },
  mode(value, rules) {
    const mode = value.replace(/^`+|`+$/g, "").toLowerCase();
    if (mode !== "fail" && mode !== "warn") return `mode must be fail or warn, not “${value}”`;
    rules.sizeMode = mode satisfies DiffCheckSeverity;
    rules.changeMode = mode;
    rules.patternMode = mode;
  },
  ignored: (value, rules) => addGlobs("ignored", value, (more) => (rules.ignoredFiles = [...rules.ignoredFiles, ...more])),
  generated: (value, rules) => addGlobs("generated", value, (more) => (rules.generatedFiles = [...rules.generatedFiles, ...more])),
  "test files": (value, rules) => addGlobs("test files", value, (more) => (rules.testFiles = [...rules.testFiles, ...more])),
  "prose files": (value, rules) => addGlobs("prose files", value, (more) => (rules.proseFiles = [...rules.proseFiles, ...more])),
};

/** One line of a Target Repo's Diff check settings on the Settings page; `items` lists what `value` counts. */
export interface DiffCheckSettingsRow {
  readonly label: string;
  readonly value: string;
  readonly items?: readonly string[];
}

/** A Target Repo's effective Diff check settings, as the Settings page shows them. */
export interface DiffCheckSettingsView {
  /** Where they come from: the recipe's section, or the defaults and why. */
  readonly source: string;
  /** Whether the recipe's section or the recipe couldn't be read. */
  readonly problem: boolean;
  readonly rows: readonly DiffCheckSettingsRow[];
}

/** A path class: the recipe's globs beside the defaults. */
function globsText(globs: readonly string[], defaults: readonly string[]): string {
  const extra = globs.slice(defaults.length);
  if (defaults.length === 0) return extra.length === 0 ? "None" : extra.join(", ");
  return extra.length === 0 ? "The defaults" : `The defaults, plus ${extra.join(", ")}`;
}

/** The settings in words, for the Settings page. Pure. */
export function diffCheckSettingsView(settings: DiffCheckSettings): DiffCheckSettingsView {
  const { rules } = settings;
  const defaults = DEFAULT_DIFF_CHECK_RULES;
  const source =
    settings.problem ??
    (settings.fromRecipe ? "From the Run Recipe's Diff check section on the default branch." : "The defaults: the Run Recipe has no Diff check section.");
  const mode = (severity: DiffCheckSeverity) => (severity === "fail" ? "Fail" : "Warn");
  return {
    source,
    problem: settings.problem !== undefined,
    rows: [
      { label: "Limits", value: `New files up to ${rules.maxNewFileLines} lines; a pass up to ${rules.maxChangeLines} changed lines` },
      // The recipe's one mode sets them all; without it, a change over its limit only warns.
      ...(rules.changeMode === undefined || rules.changeMode === rules.sizeMode
        ? [{ label: "Size and pattern findings", value: mode(rules.sizeMode) }]
        : [
            { label: "Long new files and pattern findings", value: mode(rules.sizeMode) },
            { label: "Large changes", value: mode(rules.changeMode) },
          ]),
      { label: "Credentials", value: "Always fail" },
      rules.patterns.length === 0
        ? { label: "Forbidden patterns", value: "None" }
        : {
            label: "Forbidden patterns",
            value: String(rules.patterns.length),
            items: rules.patterns.map(
              (pattern) =>
                `${pattern.name}: /${pattern.regex}/${pattern.flags ?? ""} in ${pattern.paths.length === 1 && pattern.paths[0] === "**" ? "every file" : pattern.paths.join(", ")}`,
            ),
          },
      { label: "Ignored files", value: globsText(rules.ignoredFiles, defaults.ignoredFiles) },
      { label: "Generated files", value: globsText(rules.generatedFiles, defaults.generatedFiles) },
      { label: "Test files", value: globsText(rules.testFiles, defaults.testFiles) },
      { label: "Prose files", value: globsText(rules.proseFiles, defaults.proseFiles) },
    ],
  };
}

function addGlobs(name: SettingName, value: string, add: (more: string[]) => void): string | undefined {
  const more = globs(value);
  if (more.length === 0) return `${name} names no paths`;
  add(more);
  return undefined;
}
