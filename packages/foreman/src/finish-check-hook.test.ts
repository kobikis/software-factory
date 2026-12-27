import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_DIFF_CHECK_RULES, diffCheckFailed, diffCheckText, type DiffCheckRules } from "./diff-check.ts";
import { checkDiff } from "./diff-check-patterns.ts";
import { passDiffArgs, passHistoryArgs } from "./pass-diff.ts";
import type { FinishCheck } from "./ports/index.ts";
import {
  FINISH_CHECK_BASE_BRANCH_VAR,
  FINISH_CHECK_COMMAND_VAR,
  FINISH_CHECK_CRITERIA_VAR,
  FINISH_CHECK_DIFF_RULES_VAR,
  FINISH_CHECK_FAILED_FIRST_VAR,
  FINISH_CHECK_LINT_COMMAND_VAR,
  FINISH_CHECK_LINT_TIMEOUT_VAR,
  FINISH_CHECK_PASSED_AT_VAR,
  FINISH_CHECK_PASSED_COMMAND_VAR,
  FINISH_CHECK_PASSED_TREE_VAR,
  FINISH_CHECK_SETTINGS,
  FINISH_CHECK_TIMEOUT_VAR,
  parseFinishCheckReport,
} from "./finish-check-hook.ts";
import { finishCheckHookScript } from "./finish-check-hook-script.ts";
import { MAX_LINT_TIME_LIMIT_SECONDS, MAX_TEST_TIME_LIMIT_SECONDS } from "./run-recipe.ts";

const HOOK = finishCheckHookScript();

const COMPLETE = "All done.\n\n<promise>COMPLETE</promise>";

let dir: string;
let script: string;
let repo: string;
let state: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sf-finish-check-"));
  script = join(dir, "finish-check.mjs");
  writeFileSync(script, HOOK);
  repo = join(dir, "repo");
  state = join(dir, "state");
  mkdirSync(repo);
  mkdirSync(state);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the hook as Claude Code would at a Stop: the input on stdin, the Run's test command in its environment. */
interface StopOptions {
  command?: string;
  timeoutSeconds?: number;
  /** The agent's final message, as Claude Code gives it in the Stop input; null: not given, so the hook reads the transcript. */
  message?: string | null;
  /** The session's transcript, as Claude Code writes it: one JSON entry a line. */
  transcript?: readonly object[];
  active?: boolean;
  session?: string;
  /** The Integration Branch the pass started from, as the runner passes it with the Diff check's rules. */
  base?: string;
  rules?: DiffCheckRules;
  criteria?: number;
  /** The Run Recipe's `## Test (failed first)` command. */
  failedFirst?: string;
  /** The Run Recipe's Lint command and its time limit. */
  lint?: { command: string; timeoutSeconds?: number };
  /** The tree an earlier pass's tests passed on, as the runner hands it over from the Foreman. */
  passed?: { tree: string; command: string; at: string };
}

function stop(options: StopOptions = {}) {
  let transcriptPath = "/dev/null";
  if (options.transcript !== undefined) {
    transcriptPath = join(dir, "transcript.jsonl");
    writeFileSync(transcriptPath, options.transcript.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  }
  const input = {
    session_id: options.session ?? "session-1",
    transcript_path: transcriptPath,
    cwd: repo,
    hook_event_name: "Stop",
    stop_hook_active: options.active ?? false,
    ...(options.message !== null && { last_assistant_message: options.message ?? COMPLETE }),
  };
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", FACTORY_FINISH_CHECK_STATE_DIR: state };
  if (options.command !== undefined) env[FINISH_CHECK_COMMAND_VAR] = options.command;
  if (options.timeoutSeconds !== undefined) env[FINISH_CHECK_TIMEOUT_VAR] = String(options.timeoutSeconds);
  if (options.base !== undefined) env[FINISH_CHECK_BASE_BRANCH_VAR] = options.base;
  if (options.rules !== undefined) env[FINISH_CHECK_DIFF_RULES_VAR] = JSON.stringify(options.rules);
  if (options.criteria !== undefined) env[FINISH_CHECK_CRITERIA_VAR] = String(options.criteria);
  if (options.failedFirst !== undefined) env[FINISH_CHECK_FAILED_FIRST_VAR] = options.failedFirst;
  if (options.lint !== undefined) {
    env[FINISH_CHECK_LINT_COMMAND_VAR] = options.lint.command;
    if (options.lint.timeoutSeconds !== undefined) env[FINISH_CHECK_LINT_TIMEOUT_VAR] = String(options.lint.timeoutSeconds);
  }
  if (options.passed !== undefined) {
    env[FINISH_CHECK_PASSED_TREE_VAR] = options.passed.tree;
    env[FINISH_CHECK_PASSED_COMMAND_VAR] = options.passed.command;
    env[FINISH_CHECK_PASSED_AT_VAR] = options.passed.at;
  }
  const result = spawnSync(process.execPath, [script], { input: JSON.stringify(input), env, encoding: "utf8", timeout: 20_000 });
  const decision = result.stdout.trim() === "" ? undefined : (JSON.parse(result.stdout) as { decision?: string; reason?: string });
  const parsed = parseFinishCheckReport(result.stderr);
  if (parsed === undefined) return { status: result.status, decision, report: parsed };
  // Every report says how long the hook's checks took; the tests below compare the rest.
  const { durationMs, ...report } = parsed;
  expect(durationMs).toEqual(expect.any(Number));
  expect(durationMs).toBeGreaterThanOrEqual(0);
  return { status: result.status, decision, report: report as FinishCheck, durationMs: durationMs! };
}

describe("the finish-check hook's report line", () => {
  it("carries Lint's result apart from the tests'", () => {
    const check = { outcome: "failed", continuation: 1, lint: { outcome: "failed", command: "npm run lint", output: "1 problem" } };

    expect(parseFinishCheckReport(`noise\nFACTORY_FINISH_CHECK ${JSON.stringify(check)}\n`)).toEqual(check);
  });

  it("still parses a report from a hook built before Lint, as it was", () => {
    const check = { outcome: "failed", command: "npm test", output: "1 failed", continuation: 1 };

    expect(parseFinishCheckReport(`FACTORY_FINISH_CHECK ${JSON.stringify(check)}\n`)).toEqual(check);
  });
});

describe("the finish-check hook's bundle", () => {
  it("holds only the modules its checks need: nothing of the Surfaces or the Foreman's state", () => {
    const modules = [...HOOK.matchAll(/^\/\/ --- (\S+) ---$/gm)].map((match) => match[1]);

    expect(modules).toContain("secret-shapes.ts");
  });
});

describe("the finish-check Stop hook", { timeout: 30_000 }, () => {
  it("lets the Implementer finish when the tests pass, and reports the pass", () => {
    const outcome = stop({ command: "echo all 12 tests passed" });

    expect(outcome.status).toBe(0);
    expect(outcome.decision).toBeUndefined();
    expect(outcome.report).toEqual({ outcome: "passed", command: "echo all 12 tests passed" });
  });

  it("reports how long its checks took, so the time report needn't estimate it", () => {
    const outcome = stop({ command: "sleep 1 && echo passed" });

    expect(outcome.report).toMatchObject({ outcome: "passed" });
    expect(outcome.durationMs).toBeGreaterThanOrEqual(900);
  });

  it("runs the tests in the repo the agent works in", () => {
    writeFileSync(join(repo, "marker.txt"), "here");

    expect(stop({ command: "test -f marker.txt" }).report?.outcome).toBe("passed");
  });

  it("blocks the stop when the tests fail, handing the agent the tail of their output", () => {
    const outcome = stop({ command: "for i in $(seq 1 3000); do echo line $i; done; echo 'FAIL checkout.test.ts' >&2; exit 1" });

    expect(outcome.status).toBe(0);
    expect(outcome.decision?.decision).toBe("block");
    expect(outcome.decision?.reason).toContain("FAIL checkout.test.ts");
    expect(outcome.decision?.reason).toContain("line 3000");
    expect(outcome.decision?.reason).not.toContain("line 1\n");
    expect(outcome.decision!.reason!.length).toBeLessThan(5000);
    expect(outcome.report).toMatchObject({ outcome: "failed", continuation: 1 });
    expect(outcome.report?.output).toContain("FAIL checkout.test.ts");
  });

  it("continues the turn at most twice, then lets it stop with the tests still failing", () => {
    const failing = { command: "echo 2 failed; exit 1" };

    const first = stop(failing);
    const second = stop({ ...failing, active: true });
    const third = stop({ ...failing, active: true });

    expect([first, second].map((outcome) => outcome.decision?.decision)).toEqual(["block", "block"]);
    expect([first, second].map((outcome) => outcome.report?.continuation)).toEqual([1, 2]);
    expect(third.decision).toBeUndefined();
    expect(third.report).toMatchObject({ outcome: "failed", output: expect.stringContaining("2 failed") });
    expect(third.report?.continuation).toBeUndefined();
  });

  it("starts counting again in the next turn, when the stop isn't a continuation", () => {
    const failing = { command: "exit 1" };
    stop(failing);
    stop({ ...failing, active: true });

    expect(stop(failing).report?.continuation).toBe(1);
  });

  it("keeps each session's count apart", () => {
    const failing = { command: "exit 1" };
    stop(failing);
    stop({ ...failing, active: true });

    expect(stop({ ...failing, active: true, session: "session-2" }).report?.continuation).toBe(1);
  });

  it("never blocks a continuation it can't count, so it can never loop", () => {
    rmSync(state, { recursive: true, force: true });
    writeFileSync(state, "not a folder");

    const outcome = stop({ command: "exit 1", active: true });

    expect(outcome.status).toBe(0);
    expect(outcome.decision).toBeUndefined();
    expect(outcome.report).toMatchObject({ outcome: "failed" });
    expect(outcome.report?.continuation).toBeUndefined();
  });

  it("counts a test command that runs past its time limit as failing, and says so", () => {
    const started = Date.now();
    const outcome = stop({ command: "echo starting; sleep 30", timeoutSeconds: 1 });

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(outcome.decision?.decision).toBe("block");
    expect(outcome.decision?.reason).toMatch(/time limit of 1 second/);
    expect(outcome.report).toMatchObject({ outcome: "failed", timedOut: true });
  });

  it("does nothing when the agent stops without the completion signal, e.g. to ask the owner", () => {
    const outcome = stop({ command: "exit 1", message: "<questions>[]</questions>" });

    expect(outcome.decision).toBeUndefined();
    expect(outcome.report).toBeUndefined();
  });

  it("does nothing in a Run without a test command: Reviewers, the Verifier, PM and Onboarding Runs", () => {
    const outcome = stop();

    expect(outcome.status).toBe(0);
    expect(outcome.decision).toBeUndefined();
    expect(outcome.report).toBeUndefined();
  });

  it("is installed as a Stop hook whose own timeout outlasts the longest Lint and test time limits together", () => {
    const settings = JSON.parse(FINISH_CHECK_SETTINGS) as {
      hooks: { Stop: { hooks: { type: string; command: string; timeout: number }[] }[] };
    };
    const hook = settings.hooks.Stop[0]!.hooks[0]!;

    expect(hook.type).toBe("command");
    expect(hook.command).toMatch(/^node \/\S+finish-check\.mjs$/);
    expect(hook.timeout).toBeGreaterThan(MAX_LINT_TIME_LIMIT_SECONDS + MAX_TEST_TIME_LIMIT_SECONDS);
  });
});

const BASE = "factory/order-0c9e4f7a/integration";
/** What the scripted test command leaves behind, so a test can tell whether the tests ran. */
const RAN = "tests-ran.txt";
const TESTS = `echo ran >> ${RAN}`;

function git(...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: repo, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes the files and commits them on the Ticket branch; returns the commit's sha. */
function commit(files: Readonly<Record<string, string | null>>, message = "Work"): string {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) git("rm", "-q", path);
    else {
      mkdirSync(join(repo, path, ".."), { recursive: true });
      writeFileSync(join(repo, path), content);
      git("add", path);
    }
  }
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}

/** A repo whose Integration Branch has `files`, with the Ticket branch checked out on it. */
function ticketBranch(files: Readonly<Record<string, string>> = { "README.md": "# App\n" }): void {
  git("init", "-q", "-b", "main");
  commit(files, "Start");
  git("branch", BASE);
  git("checkout", "-q", "-b", "factory/order-0c9e4f7a/ticket-34");
}

const ran = () => spawnSync("test", ["-f", join(repo, RAN)]).status === 0;

/** The agent's final message: its summary, an evidence map, and the completion signal. */
function done(map: readonly string[] | undefined): string {
  return ["Built it.", ...(map === undefined ? [] : ["", "```evidence-map", ...map, "```"]), "", "<promise>COMPLETE</promise>"].join("\n");
}

const checked = (options: StopOptions) => stop({ command: TESTS, base: BASE, rules: DEFAULT_DIFF_CHECK_RULES, ...options });

describe("the finish-check hook's cheap checks, before the tests", { timeout: 30_000 }, () => {
  it("continues the turn with a new `# noqa`'s Diff check finding at its file and line, without running the tests", () => {
    ticketBranch();
    commit({ "app/main.py": "import os\nimport sys  # noqa\n" });

    const outcome = checked({});

    expect(outcome.decision?.decision).toBe("block");
    expect(outcome.decision?.reason).toContain("`app/main.py` line 2: a new suppression (`# noqa`).");
    expect(outcome.decision?.reason).toMatch(/continuation 1 of 2/);
    expect(outcome.decision?.reason).toMatch(/tests didn't run/);
    expect(ran()).toBe(false);
    expect(outcome.report).toMatchObject({ outcome: "failed", command: TESTS, foundBeforeTests: ["diffCheck"], continuation: 1 });
    expect(outcome.report?.output).toContain("`app/main.py` line 2");
  });

  it("continues the turn when the final message has no evidence map, without running the tests", () => {
    ticketBranch();
    commit({ "app/main.py": "print('hi')\n" });

    const outcome = checked({ criteria: 2, message: done(undefined) });

    expect(outcome.decision?.decision).toBe("block");
    expect(outcome.decision?.reason).toContain("There is no evidence map");
    expect(ran()).toBe(false);
    expect(outcome.report).toMatchObject({ outcome: "failed", foundBeforeTests: ["evidenceMap"], continuation: 1 });
  });

  it("continues the turn when the evidence map cites a commit that isn't on the Ticket branch", () => {
    ticketBranch();
    const start = git("rev-parse", BASE);
    const sha = commit({ "app/main.py": "print('hi')\n", "app/main_test.py": "def test_hi(): pass\n" });

    const outcome = checked({ criteria: 2, message: done([`1. app/main_test.py @ ${sha.slice(0, 7)}`, `2. app/main_test.py @ ${start.slice(0, 7)}`]) });

    expect(outcome.decision?.decision).toBe("block");
    expect(outcome.decision?.reason).toContain(`Commit ${start.slice(0, 7)} (criterion 2) isn't on this Ticket's branch`);
    expect(outcome.decision?.reason).not.toContain("criterion 1)");
    expect(ran()).toBe(false);
  });

  it("runs the tests as before when the Diff check is clean and the evidence map holds up", () => {
    ticketBranch();
    const sha = commit({ "app/main.py": "print('hi')\n", "app/main_test.py": "def test_hi(): pass\n" });

    const outcome = checked({ criteria: 1, message: done([`1. app/main_test.py @ ${sha.slice(0, 7)} — says hi`]) });

    expect(outcome.decision).toBeUndefined();
    expect(ran()).toBe(true);
    expect(outcome.report).toEqual({ outcome: "passed", command: TESTS, tree: expect.any(String) });
  });

  it("reads the agent's final message from the transcript when the Stop input doesn't carry it", () => {
    ticketBranch();
    const sha = commit({ "app/main_test.py": "def test_hi(): pass\n" });
    const assistant = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
    const transcript = [
      { type: "user", message: { role: "user", content: "Implement it" } },
      assistant(done(undefined)),
      { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
      assistant(done([`1. app/main_test.py @ ${sha}`])),
    ];

    expect(checked({ criteria: 1, message: null, transcript }).report).toEqual({ outcome: "passed", command: TESTS, tree: expect.any(String) });
    expect(checked({ criteria: 1, message: null, transcript: transcript.slice(0, 2) }).decision?.reason).toContain("There is no evidence map");
  });

  it("hands over the Diff check's findings and the evidence map's problems in one continuation", () => {
    ticketBranch();
    commit({ "app/main.py": "x = 1  # type: ignore\n" });

    const outcome = checked({ criteria: 1, message: done(undefined) });

    expect(outcome.decision?.reason).toContain("a new suppression (`# type: ignore`)");
    expect(outcome.decision?.reason).toContain("There is no evidence map");
    expect(outcome.report?.foundBeforeTests).toEqual(["diffCheck", "evidenceMap"]);
  });

  it("only warns, and runs the tests, for findings the rules make warnings", () => {
    ticketBranch();
    commit({ "app/big.py": "x = 1\n".repeat(30) });

    const outcome = checked({ rules: { ...DEFAULT_DIFF_CHECK_RULES, maxNewFileLines: 10, sizeMode: "warn" } });

    expect(outcome.decision).toBeUndefined();
    expect(ran()).toBe(true);
  });

  it("counts its continuations against the turn's, and once they're spent runs the tests as before", () => {
    ticketBranch();
    commit({ "app/main.py": "import sys  # noqa\n" });

    const first = checked({});
    const second = checked({ active: true });
    const third = checked({ active: true });

    expect([first, second].map((outcome) => outcome.report?.continuation)).toEqual([1, 2]);
    expect(third.decision).toBeUndefined();
    expect(ran()).toBe(true);
    expect(third.report).toEqual({ outcome: "passed", command: TESTS, tree: expect.any(String) });
  });

  it("skips the cheap checks it can't make, and runs the tests: no such Integration Branch, or rules it can't read", () => {
    ticketBranch();
    commit({ "app/main.py": "import sys  # noqa\n" });

    expect(checked({ base: "factory/order-gone/integration" }).decision).toBeUndefined();
    expect(stop({ command: TESTS, base: BASE }).decision).toBeUndefined();
    expect(ran()).toBe(true);
  });

  it("checks a Run without a test command too, ending silently when clean", () => {
    ticketBranch();
    commit({ "app/main.py": "print('hi')\n" });
    const clean = stop({ base: BASE, rules: DEFAULT_DIFF_CHECK_RULES });
    commit({ "app/main.py": "import sys  # noqa\n" });
    const found = stop({ base: BASE, rules: DEFAULT_DIFF_CHECK_RULES });

    expect(clean.decision).toBeUndefined();
    expect(clean.report).toBeUndefined();
    expect(found.decision?.decision).toBe("block");
    expect(found.report).toMatchObject({ outcome: "failed", foundBeforeTests: ["diffCheck"], continuation: 1 });
    expect(found.report?.command).toBeUndefined();
  });
});

/** A pass's commits on the Ticket branch, and the rules it is checked with: the same for the hook and the Foreman. */
interface DiffFixture {
  readonly name: string;
  readonly start?: Readonly<Record<string, string>>;
  readonly commits: readonly Readonly<Record<string, string | null>>[];
  readonly rules?: DiffCheckRules;
}

/** Planted at run time, never a real one. */
const awsKey = () => ["AKIA", "Q3EXAMPLE7KEY2ZZ"].join("");

const DIFF_FIXTURES: readonly DiffFixture[] = [
  { name: "a new # noqa", commits: [{ "app/main.py": "import os\nimport sys  # noqa\n" }] },
  { name: "a focused test", commits: [{ "src/cart.test.ts": 'it.only("adds", () => {});\n' }] },
  { name: "a deleted test file", start: { "src/old.test.ts": "it('works', () => {});\n" }, commits: [{ "src/old.test.ts": null }] },
  {
    name: "a test file the Ticket says to remove",
    start: { "src/old.test.ts": "it('works', () => {});\n" },
    commits: [{ "src/old.test.ts": null }],
    rules: { ...DEFAULT_DIFF_CHECK_RULES, removableTests: ["src/old.test.ts"] },
  },
  { name: "a credential a later commit took out again", commits: [{ "config.py": `KEY = "${awsKey()}"\n` }, { "config.py": "KEY = None\n" }] },
  {
    name: "a Run Recipe's own pattern, and a too-long new file as a warning",
    commits: [{ "src/log.ts": "console.log('x');\n", "src/big.ts": "export const x = 1;\n".repeat(12) }],
    rules: { ...DEFAULT_DIFF_CHECK_RULES, maxNewFileLines: 10, sizeMode: "warn", patterns: [{ name: "no-console", regex: "console\\.log\\(", paths: ["src/**"] }] },
  },
  { name: "a clean change", commits: [{ "app/main.py": "print('hi')\n" }] },
];

describe("the hook and the Foreman, on the same pass", { timeout: 30_000 }, () => {
  it.each(DIFF_FIXTURES)("find the same: $name", async (fixture) => {
    ticketBranch({ "README.md": "# App\n", ...fixture.start });
    fixture.commits.forEach((files, index) => commit(files, `Work ${index + 1}`));
    const rules = fixture.rules ?? DEFAULT_DIFF_CHECK_RULES;
    // The Foreman's Diff check, as the runner makes it on the host after the Run.
    const work = { branch: git("rev-parse", "--abbrev-ref", "HEAD"), baseBranch: BASE };
    const foreman = await checkDiff(`${git(...passDiffArgs(work))}\n`, rules, `${git(...passHistoryArgs(work))}\n`);

    const hook = checked({ rules });

    if (diffCheckFailed(foreman)) {
      expect(hook.report?.foundBeforeTests).toEqual(["diffCheck"]);
      expect(hook.report?.output).toBe(diffCheckText(foreman));
      expect(ran()).toBe(false);
    } else {
      expect(hook.decision).toBeUndefined();
      expect(ran()).toBe(true);
    }
  });
});

/** How many times the scripted test command ran: one line in RAN each time. */
const runs = () => {
  const result = spawnSync("cat", [join(repo, RAN)], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.split("\n").filter(Boolean).length : 0;
};

describe("the finish-check hook's Lint, before the tests", { timeout: 30_000 }, () => {
  const LINT = "echo linted >> lint-ran.txt";
  const linted = () => spawnSync("test", ["-f", join(repo, "lint-ran.txt")]).status === 0;

  it("runs Lint, then the tests, and records both passes apart", () => {
    const outcome = stop({ command: TESTS, lint: { command: LINT } });

    expect(outcome.decision).toBeUndefined();
    expect(linted()).toBe(true);
    expect(ran()).toBe(true);
    expect(outcome.report).toEqual({ outcome: "passed", command: TESTS, lint: { outcome: "passed", command: LINT } });
  });

  it("blocks the stop when Lint fails, handing the agent its command and output, and doesn't run the tests", () => {
    const outcome = stop({ command: TESTS, lint: { command: "echo 'src/app.ts:3:1 no-unused-vars'; exit 1" } });

    expect(ran()).toBe(false);
    expect(outcome.decision?.decision).toBe("block");
    expect(outcome.decision?.reason).toContain("Lint");
    expect(outcome.decision?.reason).toContain(JSON.stringify("echo 'src/app.ts:3:1 no-unused-vars'; exit 1"));
    expect(outcome.decision?.reason).toContain("src/app.ts:3:1 no-unused-vars");
    expect(outcome.decision?.reason).toContain("the tests didn't run");
    expect(outcome.decision?.reason).toContain("continuation 1 of 2");
    expect(outcome.report).toEqual({
      outcome: "failed",
      continuation: 1,
      lint: { outcome: "failed", command: "echo 'src/app.ts:3:1 no-unused-vars'; exit 1", output: "src/app.ts:3:1 no-unused-vars" },
    });
  });

  it("hands over only the bounded tail of Lint's output", () => {
    const outcome = stop({ command: TESTS, lint: { command: "for i in $(seq 1 3000); do echo warning $i; done; exit 1" } });

    expect(outcome.decision?.reason).toContain("warning 3000");
    expect(outcome.decision?.reason).not.toContain("warning 1\n");
    expect(outcome.decision!.reason!.length).toBeLessThan(5000);
  });

  it("counts Lint past its own time limit as failing, and says so, without running the tests", () => {
    const started = Date.now();
    const outcome = stop({ command: TESTS, timeoutSeconds: 600, lint: { command: "echo linting; sleep 30", timeoutSeconds: 1 } });

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(ran()).toBe(false);
    expect(outcome.decision?.reason).toMatch(/Lint .* ran past its time limit of 1 second/);
    expect(outcome.report).toMatchObject({ outcome: "failed", continuation: 1, lint: { outcome: "failed", timedOut: true, timeLimitSeconds: 1 } });
  });

  it("lets the turn end on the last continuation with Lint still failing, as its last check, without running the tests", () => {
    const failing = { command: TESTS, lint: { command: "echo 'lint: 2 problems'; exit 1" } };

    const first = stop(failing);
    const second = stop({ ...failing, active: true });
    const third = stop({ ...failing, active: true });

    expect([first, second].map((outcome) => outcome.report?.continuation)).toEqual([1, 2]);
    expect(third.decision).toBeUndefined();
    expect(third.report).toEqual({ outcome: "failed", lint: { outcome: "failed", command: failing.lint.command, output: "lint: 2 problems" } });
    expect(ran()).toBe(false);
  });

  it("runs the tests after Lint passes on a later stop", () => {
    stop({ command: TESTS, lint: { command: "test -f fixed.txt" } });
    writeFileSync(join(repo, "fixed.txt"), "");

    const outcome = stop({ command: TESTS, lint: { command: "test -f fixed.txt" }, active: true });

    expect(ran()).toBe(true);
    expect(outcome.report).toEqual({ outcome: "passed", command: TESTS, lint: { outcome: "passed", command: "test -f fixed.txt" } });
  });

  it("runs Lint at every stop, even when the tests needn't run again on an unchanged tree", () => {
    ticketBranch();
    commit({ "app/main.py": "print('hi')\n" });
    const count = join(dir, "lint-count.txt");
    const lint = { command: `echo linted >> ${count}` };

    stop({ command: TESTS, lint });
    const second = stop({ command: TESTS, lint });

    expect(runs()).toBe(1);
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(2);
    expect(second.report).toMatchObject({ outcome: "passed", unchangedSince: expect.any(String), lint: { outcome: "passed", command: lint.command } });
  });

  it("runs after the cheap checks: a finding continues the turn before Lint runs", () => {
    ticketBranch();
    commit({ "app/main.py": "print('hi')\n" });

    const outcome = checked({ criteria: 1, message: done(undefined), lint: { command: LINT } });

    expect(outcome.report?.foundBeforeTests).toEqual(["evidenceMap"]);
    expect(linted()).toBe(false);
    expect(outcome.report?.lint).toBeUndefined();
  });
});

describe("the finish-check hook on a tree it already tested", { timeout: 30_000 }, () => {
  it("runs no tests at a second stop with no file changed, and reports the earlier pass", () => {
    ticketBranch();
    commit({ "app/main.py": "print('hi')\n" });

    const first = stop({ command: TESTS });
    const second = stop({ command: TESTS });

    expect(first.report).toEqual({ outcome: "passed", command: TESTS, tree: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(runs()).toBe(1);
    expect(second.decision).toBeUndefined();
    expect(second.report).toEqual({ outcome: "passed", command: TESTS, tree: expect.any(String), unchangedSince: expect.any(String) });
    expect(Date.parse(second.report!.unchangedSince!)).not.toBeNaN();
  });

  it("counts what the tests leave in the worktree as no change, with or without it", () => {
    ticketBranch();
    stop({ command: TESTS });

    const withLeftovers = stop({ command: TESTS });
    rmSync(join(repo, RAN));
    const without = stop({ command: TESTS });

    expect(withLeftovers.report?.unchangedSince).toBeDefined();
    expect(without.report?.unchangedSince).toBeDefined();
    expect(spawnSync("test", ["-f", join(repo, RAN)]).status).not.toBe(0);
  });

  it.each([
    ["an uncommitted change to a tracked file", () => writeFileSync(join(repo, "app/main.py"), "print('bye')\n")],
    ["a new commit", () => commit({ "app/main.py": "print('bye')\n" })],
    ["a deleted tracked file", () => rmSync(join(repo, "app/main.py"))],
    ["a new untracked file", () => writeFileSync(join(repo, "app/new.py"), "x = 1\n")],
    ["a change to an ignored file that is tracked", () => writeFileSync(join(repo, "build/keep.txt"), "changed\n")],
  ])("runs the tests again after %s", (_, change) => {
    ticketBranch({ "README.md": "# App\n", "app/main.py": "print('hi')\n", ".gitignore": "build/\n" });
    mkdirSync(join(repo, "build"), { recursive: true });
    writeFileSync(join(repo, "build/keep.txt"), "kept\n");
    git("add", "-f", "build/keep.txt");
    git("commit", "-q", "-m", "Keep a built file");
    stop({ command: TESTS });

    change();
    const again = stop({ command: TESTS });

    expect(runs()).toBe(2);
    expect(again.report).toEqual({ outcome: "passed", command: TESTS, tree: expect.any(String) });
  });

  it("runs no tests after a change only to ignored files, and writes nothing into the repo's git objects", () => {
    ticketBranch({ "README.md": "# App\n", ".gitignore": "node_modules/\n" });
    stop({ command: TESTS });
    const objects = git("count-objects");

    mkdirSync(join(repo, "node_modules"));
    writeFileSync(join(repo, "node_modules/cache.js"), "x\n");
    const ignored = stop({ command: TESTS });
    writeFileSync(join(repo, "notes.md"), "untracked and not ignored\n");
    stop({ command: TESTS });

    expect(ignored.report?.unchangedSince).toBeDefined();
    expect(runs()).toBe(2);
    expect(git("count-objects")).toBe(objects);
  });

  it("runs the tests again when the test command changed", () => {
    ticketBranch();
    stop({ command: TESTS });

    const changed = stop({ command: `${TESTS} && true` });

    expect(runs()).toBe(2);
    expect(changed.report).toEqual({ outcome: "passed", command: `${TESTS} && true`, tree: expect.any(String) });
  });

  it("keeps each worktree's pass apart", () => {
    ticketBranch();
    stop({ command: TESTS });
    const other = join(dir, "other");
    git("worktree", "add", "-q", other, BASE);

    const outcome = spawnSync(process.execPath, [script], {
      input: JSON.stringify({ session_id: "session-1", cwd: other, hook_event_name: "Stop", last_assistant_message: COMPLETE }),
      env: { PATH: process.env.PATH ?? "", FACTORY_FINISH_CHECK_STATE_DIR: state, [FINISH_CHECK_COMMAND_VAR]: TESTS },
      encoding: "utf8",
    });

    expect(parseFinishCheckReport(outcome.stderr)).toEqual({ outcome: "passed", command: TESTS, tree: expect.any(String), durationMs: expect.any(Number) });
    expect(spawnSync("test", ["-f", join(other, RAN)]).status).toBe(0);
  });

  it("runs the tests again after they failed, even on the same tree", () => {
    ticketBranch();
    stop({ command: `${TESTS}; exit 1` });

    stop({ command: `${TESTS}; exit 1`, active: true });

    expect(runs()).toBe(2);
  });
});

/** What a scripted command logs to `log.txt` (outside the repo) when it runs, then whether it passes. */
const logged = (name: string, pass: boolean) => `echo ${name} >> ../log.txt; ${pass ? "true" : "exit 1"}`;
const log = () => {
  const result = spawnSync("cat", [join(dir, "log.txt")], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.split("\n").filter(Boolean) : [];
};

describe("the finish-check hook's failed tests first", { timeout: 30_000 }, () => {
  it("runs the full test command at the first stop, without the failed-first one", () => {
    ticketBranch();

    stop({ command: logged("full", false), failedFirst: logged("failed-first", true) });

    expect(log()).toEqual(["full"]);
  });

  it("after a failure, runs the failed tests first, and the full suite only once they pass", () => {
    ticketBranch();
    // Both pass once the agent has committed its fix.
    const tests = { command: "echo full >> ../log.txt; test -f app/fix.py", failedFirst: "echo failed-first >> ../log.txt; test -f app/fix.py" };
    stop(tests);

    const stillFailing = stop({ ...tests, active: true });
    commit({ "app/fix.py": "fixed = True\n" });
    const fixed = stop({ ...tests, active: true });

    expect(log()).toEqual(["full", "failed-first", "failed-first", "full"]);
    expect(stillFailing.decision?.reason).toContain(JSON.stringify(tests.failedFirst));
    expect(stillFailing.decision?.reason).toMatch(/the tests that failed before/);
    expect(stillFailing.report).toMatchObject({ outcome: "failed", command: tests.failedFirst, continuation: 2 });
    expect(fixed.report).toEqual({ outcome: "passed", command: tests.command, tree: expect.any(String) });
  });

  it("runs the full suite after the failed tests pass, and reports it when it fails", () => {
    ticketBranch();
    const tests = { command: "echo full >> ../log.txt; exit 1", failedFirst: logged("failed-first", true) };
    stop(tests);

    const outcome = stop({ ...tests, active: true });

    expect(log()).toEqual(["full", "failed-first", "full"]);
    expect(outcome.report).toMatchObject({ outcome: "failed", command: tests.command, continuation: 2 });
  });

  it("without a failed-first command, runs the full command after a failure as before", () => {
    ticketBranch();
    stop({ command: logged("full", false) });

    stop({ command: logged("full", false), active: true });

    expect(log()).toEqual(["full", "full"]);
  });
});

describe("the finish-check hook on a tree an earlier pass tested", { timeout: 30_000 }, () => {
  /** A pass in a fresh sandbox: its own temp folder, nothing recorded there. */
  const freshSandbox = () => {
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state);
  };

  it("reports the earlier pass's result without running the tests when the tree and the command match", () => {
    ticketBranch();
    commit({ "app/main.py": "print('hi')\n" });
    const first = stop({ command: TESTS });
    rmSync(join(repo, RAN));
    freshSandbox();

    const second = stop({ command: TESTS, passed: { tree: first.report!.tree!, command: TESTS, at: "2026-12-12T09:41:00.000Z" } });

    expect(runs()).toBe(0);
    expect(second.decision).toBeUndefined();
    expect(second.report).toEqual({ outcome: "passed", command: TESTS, tree: first.report!.tree, unchangedSince: "2026-12-12T09:41:00.000Z" });
  });

  it("runs the tests when the tree differs from the earlier pass's", () => {
    ticketBranch();
    const first = stop({ command: TESTS });
    rmSync(join(repo, RAN));
    freshSandbox();
    commit({ "app/main.py": "print('bye')\n" });

    const second = stop({ command: TESTS, passed: { tree: first.report!.tree!, command: TESTS, at: "2026-12-12T09:41:00.000Z" } });

    expect(runs()).toBe(1);
    expect(second.report?.unchangedSince).toBeUndefined();
  });

  it("runs the tests when the earlier pass ran another command", () => {
    ticketBranch();
    const first = stop({ command: TESTS });
    rmSync(join(repo, RAN));
    freshSandbox();

    stop({ command: TESTS, passed: { tree: first.report!.tree!, command: "npm test", at: "2026-12-12T09:41:00.000Z" } });

    expect(runs()).toBe(1);
  });
});
