import { pathMatchesAny } from "./path-globs.ts";
import { CREDENTIAL_SHAPES } from "./secret-shapes.ts";
import { plural } from "./text.ts";

/**
 * The Diff check (ADR-0014): a deterministic scan of an Implementer pass's
 * changes against the Integration Branch it started from, run by code, no
 * agent, before any Reviewer. The agent runner runs it over the pass's
 * unified diff (`git diff -M -U0`); the Foreman sends a failing pass back.
 *
 * Everything it enforces is data in `DiffCheckRules`, so a Target Repo's Run
 * Recipe can change limits, path classes and its own forbidden patterns
 * (diff-check-settings.ts); only the credential shapes are fixed, and
 * nothing turns them off.
 *
 * A finding names its rule, path and line, never what matched: a credential's
 * value is never shown, logged or stored.
 */

/** What tripped the Diff check. */
export type DiffCheckRule =
  /** A new lint or type suppression in a code file. */
  | "suppression"
  /** A new skipped or focused test in a test file. */
  | "skipped-test"
  /** A test file deleted, not renamed, that the Ticket didn't say to remove. */
  | "deleted-test"
  /** Something shaped like a credential, in any file. Always fails. */
  | "credential"
  /** A new file over the line limit. */
  | "file-too-long"
  /** The pass changes more lines than the limit, over all its files. */
  | "change-too-large"
  /** An added line matching one of the Run Recipe's own forbidden patterns. */
  | "pattern"
  /** A pattern that ran out of time, so the check stopped there: its detail is the pattern's name. */
  | "slow-pattern";

/** A finding that fails the pass, or only warns (size and pattern findings, when the rules say so). */
export type DiffCheckSeverity = "fail" | "warn";

/** One thing the Diff check found. Never carries the text that matched. */
export interface DiffCheckFinding {
  readonly rule: DiffCheckRule;
  readonly severity: DiffCheckSeverity;
  /** The file, relative to the repo root; none for the change as a whole. */
  readonly path?: string;
  /** The line in the new file; none for a whole file. */
  readonly line?: number;
  /** What the rule saw, in the rule's own words: its marker, a credential's kind, a count. */
  readonly detail?: string;
}

/** The Diff check of one pass, as the runner reports it on the Run. */
export interface DiffCheckResult {
  readonly findings: readonly DiffCheckFinding[];
  /** How many files the pass changed. */
  readonly files: number;
}

/** A fixed text no added line may carry: in any code file, or only in test files. */
export interface DiffCheckMarker {
  readonly rule: "suppression" | "skipped-test";
  /** Matched as written; one starting with a letter only where no letter, digit, `_` or `$` comes before it. */
  readonly text: string;
  readonly files: "code" | "tests";
}

/** A Target Repo's own forbidden pattern: no added line in its paths may match it. */
export interface DiffCheckPattern {
  /** What a finding calls it; never the text that matched. */
  readonly name: string;
  /** A JavaScript regular expression's source. */
  readonly regex: string;
  /** Its flags, of `i`, `m`, `s` and `u`. */
  readonly flags?: string;
  /** Globs of the files it applies to. */
  readonly paths: readonly string[];
}

/** What the Diff check enforces, as plain JSON: the defaults, which a Run Recipe can change. */
export interface DiffCheckRules {
  readonly markers: readonly DiffCheckMarker[];
  /** A new file may have at most this many lines. */
  readonly maxNewFileLines: number;
  /** A pass may add and remove at most this many lines in all. */
  readonly maxChangeLines: number;
  /** Whether a new file over its limit fails the pass or only warns. Credentials fail whatever this says. */
  readonly sizeMode: DiffCheckSeverity;
  /**
   * Whether a pass over the change limit fails or only warns. It warns unless the Run Recipe says otherwise: an
   * Implementer can't split its Ticket, so sent back it cuts tests and undoes its own design to get under the limit
   * (ADR-0029). A Run that started before this rule has none, and keeps `sizeMode`.
   */
  readonly changeMode?: DiffCheckSeverity;
  /** The Run Recipe's own forbidden patterns. */
  readonly patterns: readonly DiffCheckPattern[];
  /** Whether pattern findings fail the pass or only warn. */
  readonly patternMode: DiffCheckSeverity;
  /** Globs of test files: skip markers count there, and deleting one is a finding. */
  readonly testFiles: readonly string[];
  /** Globs of prose files, which may mention every marker. */
  readonly proseFiles: readonly string[];
  /** Globs of generated files (lockfiles, snapshots): never counted toward the size limits. */
  readonly generatedFiles: readonly string[];
  /** Globs of files no rule but the credential rule looks at. */
  readonly ignoredFiles: readonly string[];
  /** Globs of test files this Ticket says to remove: deleting them is no finding. */
  readonly removableTests: readonly string[];
}

/** Package managers' lockfiles: generated, so never counted toward size, and a dependency change for the Lenses (lenses.ts). */
export const LOCKFILE_GLOBS: readonly string[] = [
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/pnpm-lock.yaml",
  "**/bun.lockb",
  "**/Cargo.lock",
  "**/poetry.lock",
  "**/uv.lock",
  "**/Pipfile.lock",
  "**/Gemfile.lock",
  "**/composer.lock",
  "**/go.sum",
];

export const DEFAULT_DIFF_CHECK_RULES: DiffCheckRules = {
  markers: [
    ...["@ts-ignore", "@ts-expect-error", "eslint-disable", "# noqa", "# type: ignore", "//nolint"].map(
      (text) => ({ rule: "suppression", text, files: "code" }) as const,
    ),
    ...[".skip(", ".only(", "xit(", "xdescribe(", "test.todo("].map((text) => ({ rule: "skipped-test", text, files: "tests" }) as const),
  ],
  maxNewFileLines: 500,
  maxChangeLines: 800,
  sizeMode: "fail",
  changeMode: "warn",
  patterns: [],
  patternMode: "fail",
  testFiles: [
    "**/*.test.*",
    "**/*.spec.*",
    "**/*_test.*",
    "**/test_*.py",
    "**/__tests__/**",
    "**/test/**",
    "**/tests/**",
    "**/spec/**",
    "**/e2e/**",
  ],
  proseFiles: ["**/*.md", "**/*.mdx", "**/*.markdown", "**/*.rst", "**/*.adoc", "**/*.txt"],
  generatedFiles: [
    ...LOCKFILE_GLOBS,
    "**/*.min.js",
    "**/*.min.css",
    "**/__snapshots__/**",
    "**/*.snap",
  ],
  ignoredFiles: [],
  removableTests: [],
};

/** One file of a pass's diff, or of one of its commits. */
interface ChangedFile {
  path: string;
  /** The commit that changed it, in a pass's history. */
  readonly commit?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  /** Each added line, by its number in the new file. */
  readonly added: { readonly line: number; readonly text: string }[];
  removed: number;
}

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * A path as git prints it in a diff header, unquoted, without its `a/` or
 * `b/`, and without the tab git puts after a `---`/`+++` path with a space.
 */
function headerPath(printed: string): string {
  const raw = printed.endsWith("\t") ? printed.slice(0, -1) : printed;
  const text = raw.startsWith('"') && raw.endsWith('"') ? unquote(raw.slice(1, -1)) : raw;
  return text.replace(/^[ab]\//, "");
}

function unquote(text: string): string {
  return text.replace(/\\(["\\tn])/g, (_, char: string) => (char === "t" ? "\t" : char === "n" ? "\n" : char));
}

const COMMIT = /^commit ([0-9a-f]{7,64})$/;

/** The files of a unified diff, as `git diff -M -U0` prints it, or of each commit in a `git log -p` with `commit <sha>` lines. */
function parseDiff(diff: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  let file: ChangedFile | undefined;
  let commit: string | undefined;
  /** Lines still due in the current hunk: removed (old side) and added or kept (new side). */
  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    if (file && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith("+")) {
        file.added.push({ line: newLine++, text: line.slice(1) });
        newLeft--;
      } else if (line.startsWith("-")) {
        file.removed++;
        oldLeft--;
      } else if (line.startsWith(" ")) {
        newLine++;
        newLeft--;
        oldLeft--;
      }
      continue;
    }
    const commitLine = COMMIT.exec(line);
    if (commitLine) {
      commit = commitLine[1]!;
      file = undefined;
      continue;
    }
    if (line.startsWith("diff --git ")) {
      const halves = / b\/(.*)$/.exec(line);
      file = { path: halves ? headerPath(halves[1]!) : "", status: "modified", added: [], removed: 0, ...(commit !== undefined && { commit }) };
      files.push(file);
      continue;
    }
    if (!file) continue;
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newLine = Number(hunk[2]);
      newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
    } else if (line.startsWith("new file mode")) file.status = "added";
    else if (line.startsWith("deleted file mode")) file.status = "deleted";
    else if (line.startsWith("rename to ")) {
      file.status = "renamed";
      file.path = headerPath(line.slice("rename to ".length));
    } else if (line.startsWith("+++ ") && line !== "+++ /dev/null") file.path = headerPath(line.slice(4));
    else if (line.startsWith("--- ") && line !== "--- /dev/null" && file.status === "deleted") file.path = headerPath(line.slice(4));
  }
  return files;
}

const IDENTIFIER = /[A-Za-z0-9_$]/;

/** Where `marker` first appears in `text` as a marker, not inside a longer name (`exit(` isn't `xit(`); -1 if nowhere. */
function markerAt(text: string, marker: string): number {
  const bounded = IDENTIFIER.test(marker[0]!);
  for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + 1)) {
    if (!bounded || at === 0 || !IDENTIFIER.test(text[at - 1]!)) return at;
  }
  return -1;
}

/** The longest part of a line a pattern is tested against: a longer line is tested on its first this many characters. */
export const MAX_SCANNED_LINE = 2000;

/** One pattern and the added lines (each cut to `MAX_SCANNED_LINE`) it must be tested against. */
export interface PatternScan {
  readonly name: string;
  readonly regex: string;
  readonly flags?: string;
  readonly lines: readonly string[];
}

/** What testing one pattern found: the indexes of its lines that matched, or that time ran out while it ran or before it started. */
export type PatternScanOutcome = { readonly matches: readonly number[] } | { readonly timedOut: "running" | "not reached" };

/** Tests each pattern against its lines, bounded in time (diff-check-patterns.ts runs them off the main thread). */
export type PatternScanner = (scans: readonly PatternScan[]) => Promise<readonly PatternScanOutcome[]>;

/**
 * The Diff check of a pass's unified diff (`git diff -M -U0 <base>...<branch>`)
 * under `rules`, with the Run Recipe's patterns tested by `scanPatterns`, so
 * no regex runs unbounded on the caller's thread: callers use `checkDiff`
 * (diff-check-patterns.ts), which tests them in a worker with a time limit.
 * `history`, each of the pass's commits as `git log -p` prints them after a
 * `commit <sha>` line, is where credentials are looked for when given: a
 * credential a later commit took out of the file is still on the branch.
 * Without it, they are looked for in `diff`.
 */
export async function checkDiffWith(scanPatterns: PatternScanner, diff: string, rules: DiffCheckRules, history?: string): Promise<DiffCheckResult> {
  const files = parseDiff(diff);
  const findings: DiffCheckFinding[] = [];
  // Credentials first, everywhere: no class of file and no setting lets one through.
  for (const file of history === undefined ? files : parseDiff(history)) {
    const added = file.commit === undefined ? "" : `, added in commit ${file.commit.slice(0, 7)}`;
    for (const { line, text } of file.added) {
      const shape = CREDENTIAL_SHAPES.find(({ pattern }) => pattern.test(text));
      if (shape) findings.push({ rule: "credential", severity: "fail", path: file.path, line, detail: `${shape.name}${added}` });
    }
  }
  const matched = await patternMatches(scanPatterns, files, rules);
  const sizeSeverity = rules.sizeMode;
  let changeLines = 0;
  for (const file of files) {
    const { path } = file;
    if (pathMatchesAny(path, rules.ignoredFiles)) continue;
    const prose = pathMatchesAny(path, rules.proseFiles);
    const test = pathMatchesAny(path, rules.testFiles);
    if (file.status === "deleted" && test && !pathMatchesAny(path, rules.removableTests)) {
      findings.push({ rule: "deleted-test", severity: "fail", path });
    }
    if (!prose) {
      const markers = rules.markers.filter((marker) => marker.files === "code" || test);
      for (const { line, text } of file.added) {
        const marker = markers.find((candidate) => markerAt(text, candidate.text) !== -1);
        if (marker) findings.push({ rule: marker.rule, severity: "fail", path, line, detail: marker.text });
      }
    }
    for (const pattern of rules.patterns) {
      for (const { line } of file.added) {
        if (matched.lines.has(matchKey(pattern.name, file, line))) findings.push({ rule: "pattern", severity: rules.patternMode, path, line, detail: pattern.name });
      }
    }
    if (pathMatchesAny(path, rules.generatedFiles)) continue;
    changeLines += file.added.length + file.removed;
    if (file.status === "added" && file.added.length > rules.maxNewFileLines) {
      findings.push({ rule: "file-too-long", severity: sizeSeverity, path, detail: `${file.added.length} lines; the limit is ${rules.maxNewFileLines}` });
    }
  }
  if (matched.slow !== undefined) findings.push({ rule: "slow-pattern", severity: rules.patternMode, detail: matched.slow });
  if (changeLines > rules.maxChangeLines) {
    findings.push({ rule: "change-too-large", severity: rules.changeMode ?? rules.sizeMode, detail: `${changeLines} changed lines; the limit is ${rules.maxChangeLines}` });
  }
  return { findings, files: files.length };
}

const matchKey = (pattern: string, file: ChangedFile, line: number) => `${pattern}\0${file.path}\0${line}`;

/**
 * Which added lines match which pattern, and the pattern that ran out of
 * time, if one did. A pattern looks only at its paths, never at ignored or
 * generated files, and at each line's first `MAX_SCANNED_LINE` characters.
 */
async function patternMatches(scanPatterns: PatternScanner, files: readonly ChangedFile[], rules: DiffCheckRules): Promise<{ lines: Set<string>; slow?: string }> {
  const lines = new Set<string>();
  const scanned = files.filter((file) => !pathMatchesAny(file.path, rules.ignoredFiles) && !pathMatchesAny(file.path, rules.generatedFiles));
  const scans = rules.patterns.map((pattern) => {
    const keys: string[] = [];
    const texts: string[] = [];
    for (const file of scanned.filter((candidate) => pathMatchesAny(candidate.path, pattern.paths))) {
      for (const { line, text } of file.added) {
        keys.push(matchKey(pattern.name, file, line));
        texts.push(text.slice(0, MAX_SCANNED_LINE));
      }
    }
    return { keys, scan: { name: pattern.name, regex: pattern.regex, ...(pattern.flags !== undefined && { flags: pattern.flags }), lines: texts } };
  });
  if (scans.every(({ keys }) => keys.length === 0)) return { lines };
  const outcomes = await scanPatterns(scans.map(({ scan }) => scan));
  const unfinished = (index: number) => {
    const outcome = outcomes[index];
    return outcome === undefined || "timedOut" in outcome;
  };
  scans.forEach(({ keys }, index) => {
    const outcome = outcomes[index];
    if (outcome !== undefined && "matches" in outcome) for (const match of outcome.matches) lines.add(keys[match]!);
  });
  const running = scans.findIndex((_, index) => {
    const outcome = outcomes[index];
    return outcome !== undefined && "timedOut" in outcome && outcome.timedOut === "running";
  });
  // Time ran out on the pattern that was running, or (between two) on the first that didn't finish.
  const slow = scans[running !== -1 ? running : scans.findIndex((_, index) => unfinished(index))]?.scan.name;
  return { lines, ...(slow !== undefined && { slow }) };
}

/** Whether the pass fails its Diff check: any finding that isn't only a warning. */
export function diffCheckFailed(result: DiffCheckResult): boolean {
  return result.findings.some((finding) => finding.severity === "fail");
}

const RULE_TEXT: Readonly<Record<DiffCheckRule, string>> = {
  suppression: "a new suppression",
  "skipped-test": "a skipped or focused test",
  "deleted-test": "a deleted test file the Ticket doesn't say to remove",
  credential: "something shaped like a credential",
  "file-too-long": "a new file too long",
  "change-too-large": "too large",
  pattern: "a forbidden pattern",
  "slow-pattern": "a pattern that took too long",
};

/** One finding in words: where, and what the rule saw, never what matched. */
export function diffCheckFindingText(finding: DiffCheckFinding): string {
  if (finding.rule === "slow-pattern") {
    return `The whole change: pattern ${finding.detail} took too long, so the Diff check stopped there: it and any pattern after it weren't fully checked. Simplify it in the Run Recipe.`;
  }
  const where = finding.path === undefined ? "The whole change" : `\`${finding.path}\`${finding.line === undefined ? "" : ` line ${finding.line}`}`;
  const detail =
    finding.detail === undefined ? "" : finding.rule === "suppression" || finding.rule === "skipped-test" ? ` (\`${finding.detail}\`)` : ` (${finding.detail})`;
  const after =
    finding.rule === "credential"
      ? "; its value is never shown. Remove it from the branch's history, not just the file."
      : finding.severity === "warn"
        ? ". A warning."
        : ".";
  return `${where}: ${RULE_TEXT[finding.rule]}${detail}${after}`;
}

/**
 * The Diff check in words, for the Ticket comment, the Run page and the
 * Implementer's next prompt: "Diff check: clean (3 files)." or its findings,
 * numbered, by file and line.
 */
export function diffCheckText(result: DiffCheckResult): string {
  const failing = result.findings.filter((finding) => finding.severity === "fail").length;
  const warnings = result.findings.length - failing;
  const files = result.files === 0 ? "no files changed" : plural(result.files, "file");
  const heading =
    result.findings.length === 0
      ? `Diff check: clean (${files}).`
      : failing === 0
        ? `Diff check: clean, ${plural(warnings, "warning")} (${files}).`
        : `Diff check: ${plural(result.findings.length, "finding")}.`;
  if (result.findings.length === 0) return heading;
  return [heading, "", ...result.findings.map((finding, index) => `${index + 1}. ${diffCheckFindingText(finding)}`)].join("\n");
}

const REMOVAL = /\b(remove|removes|removing|delete|deletes|deleting|drop|drops|dropping)\b/i;

/**
 * The paths a Ticket's text says to remove, as globs, so the Diff check lets
 * their tests be deleted: each path in backticks on a line that says to
 * remove, delete or drop something. A folder (`src/legacy/`) means
 * everything in it.
 */
export function testsToRemove(ticketBody: string): string[] {
  const paths: string[] = [];
  for (const line of ticketBody.split("\n")) {
    if (!REMOVAL.test(line)) continue;
    for (const [, token] of line.matchAll(/`([^`\s]+)`/g)) {
      if (token!.startsWith("-") || !/[./]/.test(token!)) continue;
      const glob = token!.endsWith("/") ? `${token}**` : token!;
      if (!paths.includes(glob)) paths.push(glob);
    }
  }
  return paths;
}
