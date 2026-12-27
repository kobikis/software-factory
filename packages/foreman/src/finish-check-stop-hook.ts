// The finish check's Stop hook. This file is the hook's source: finish-check-hook-script.ts bundles it, with the modules it imports, into the one
// plain-Node file the Base image installs (finish-check-hook.ts says where and why). Never imported by the factory.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkDiff } from "./diff-check-patterns.ts";
import { diffCheckFailed, diffCheckText, type DiffCheckRules } from "./diff-check.ts";
import { checkEvidenceMap } from "./evidence-map.ts";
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
  FINISH_CHECK_REPORT_PREFIX,
  FINISH_CHECK_TIMEOUT_VAR,
  foundBeforeTestsText,
  MAX_FINISH_CHECK_CONTINUATIONS,
} from "./finish-check-hook.ts";
import { passDiffArgs, passHistoryArgs } from "./pass-diff.ts";
import type { FinishCheck, FinishCheckLint, FinishCheckLintResult, FinishCheckStage } from "./ports/agent-runner.ts";
import { timeLimitWords } from "./text.ts";

/**
 * The hook reads Claude Code's Stop input on stdin. It acts only when the
 * agent ends with the completion signal. Then, in order:
 *
 * 1. The cheap checks, when the runner passed the Integration Branch and the
 *    Diff check's rules: the Diff check of the branch's commits since the
 *    Integration Branch, and the evidence map in the agent's final message
 *    against the Ticket's criteria count. A failing finding continues the
 *    turn with what was found, and the tests don't run.
 * 2. Lint, when the Run Recipe has a `## Lint` section: at every stop, under
 *    its own time limit, even when the tests won't run again on an unchanged
 *    tree. Failing Lint (or Lint past its time limit) continues the turn with
 *    the bounded tail of its output, and the tests don't run; with no
 *    continuation left, it's the turn's last check. Its result is reported
 *    apart from the tests', as `lint`.
 * 3. The tests, when the Run has a test command: passing tests let the turn
 *    end; failing tests (or tests past their time limit) continue it with the
 *    bounded tail of their output. Tests that already passed on the same tree
 *    (the worktree's tracked files and its untracked ones that aren't
 *    ignored, by its tree hash) with the same command don't run again: the
 *    hook reports the earlier pass. An earlier pass of the Ticket, in another
 *    sandbox, counts too: the runner passes the tree it reported (which the
 *    Foreman keeps) in the environment. After a failure, the Run Recipe's
 *    `## Test (failed first)` command, if it has one, runs first, and the
 *    full test command only once it passes.
 *
 * Every continuation counts against the same budget, at most
 * MAX_FINISH_CHECK_CONTINUATIONS per turn, counted from the first stop that
 * isn't already a continuation (`stop_hook_active`). Once it's spent, the
 * cheap checks no longer block (the Foreman makes them again after the Run,
 * and its result is the one that counts) and the tests run as before; a turn
 * that ends with Lint or the tests failing fails the Run in the runner.
 *
 * Anything the hook can't do (read git, parse the rules) lets that step pass:
 * the hook never blocks on its own trouble.
 */

const COMPLETE = "<promise>COMPLETE</promise>";
const TAIL_CHARS = 4000;
const STATE_DIR = process.env.FACTORY_FINISH_CHECK_STATE_DIR || join(tmpdir(), "factory-finish-check");

/** What Claude Code gives a Stop hook on stdin (the fields the hook reads). */
interface StopInput {
  readonly session_id?: string;
  readonly transcript_path?: string;
  readonly cwd?: string;
  readonly hook_event_name?: string;
  readonly stop_hook_active?: boolean;
  readonly last_assistant_message?: string;
}

/** The turn's continuation count, kept in a file per session. */
interface Turn {
  readonly file: string;
  readonly active: boolean;
  readonly count: number;
}

/** What the cheap checks found that fails: which checks, and the text to hand the agent. */
interface Found {
  readonly stages: readonly FinishCheckStage[];
  readonly text: string;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

/** When this stop's checks started, for the report's `durationMs`. */
let checksStarted: number | undefined;

function report(check: FinishCheck): void {
  const timed = checksStarted === undefined ? check : { ...check, durationMs: Date.now() - checksStarted };
  process.stderr.write(FINISH_CHECK_REPORT_PREFIX + JSON.stringify(timed) + "\n");
}

function block(reason: string): void {
  process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
}

/** The end of the output, from a line start, at most TAIL_CHARS long. */
function tail(output: string): string {
  const trimmed = output.trimEnd();
  if (trimmed.length <= TAIL_CHARS) return trimmed;
  const end = trimmed.slice(-TAIL_CHARS);
  const newline = end.indexOf("\n");
  return newline === -1 ? end : end.slice(newline + 1);
}

/** The agent's final message: as the Stop input carries it, else the last assistant text in the session's transcript. */
function finalMessage(input: StopInput): string {
  if (typeof input.last_assistant_message === "string") return input.last_assistant_message;
  let transcript: string;
  try {
    transcript = readFileSync(input.transcript_path || "/dev/null", "utf8");
  } catch {
    return "";
  }
  for (const line of transcript.split("\n").reverse()) {
    let entry: { type?: string; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "assistant" || !Array.isArray(entry.message?.content)) continue;
    const texts = (entry.message.content as { type?: string; text?: unknown }[]).filter((part) => part.type === "text" && typeof part.text === "string");
    if (texts.length > 0) return texts.map((part) => part.text).join("\n");
  }
  return "";
}

function countFile(session: string | undefined): string {
  return join(STATE_DIR, String(session || "session").replace(/[^A-Za-z0-9_-]/g, "_") + ".json");
}

function readCount(file: string): number {
  try {
    const count = JSON.parse(readFileSync(file, "utf8")).continuations;
    return typeof count === "number" ? count : 0;
  } catch {
    return 0;
  }
}

function writeCount(file: string, count: number): boolean {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify({ continuations: count }));
    return true;
  } catch {
    return false;
  }
}

/** The turn this stop belongs to. A stop that isn't a continuation starts the turn's count again. */
function startTurn(input: StopInput): Turn {
  const file = countFile(input.session_id);
  const active = input.stop_hook_active === true;
  const count = active ? readCount(file) : 0;
  if (!active) writeCount(file, 0);
  return { file, active, count };
}

/**
 * The continuation this stop may take, counted, or undefined when the turn's
 * are spent. A continuation it can't count is never taken, so the hook can't loop.
 */
function takeContinuation(turn: Turn): number | undefined {
  if (turn.count >= MAX_FINISH_CHECK_CONTINUATIONS) return undefined;
  const continuation = turn.count + 1;
  return writeCount(turn.file, continuation) || !turn.active ? continuation : undefined;
}

/** A git command's output in the repo, or undefined if git failed. */
function git(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv): string | undefined {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...(env && { env }) });
  return result.status === 0 ? result.stdout : undefined;
}

/**
 * What the hook remembers about one test command in one worktree: the trees
 * it last passed on (before and after the run) and when, or that it last failed.
 */
interface TestRecord {
  readonly passed?: { readonly trees: readonly string[]; readonly at: string };
  readonly failed?: boolean;
}

/** The tests of one worktree with one test command: where their record is kept, and the record. */
interface Tested {
  readonly cwd: string;
  readonly file: string;
  readonly record: TestRecord;
}

/** The record of `command` in the worktree, or undefined when cwd isn't a git worktree. */
function tested(cwd: string, command: string): Tested | undefined {
  const top = git(cwd, ["rev-parse", "--show-toplevel"])?.trim();
  if (!top) return undefined;
  const file = join(STATE_DIR, "tests-" + createHash("sha256").update(top + "\0" + command).digest("hex").slice(0, 32));
  let record: TestRecord = {};
  try {
    const read = JSON.parse(readFileSync(file + ".json", "utf8"));
    if (read !== null && typeof read === "object") record = read;
  } catch {}
  return { cwd: top, file, record };
}

function writeRecord(tests: Tested, record: TestRecord): void {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(tests.file + ".json", JSON.stringify(record));
  } catch {}
}

/**
 * When the tests last passed on `tree` with `command`, if they did: in an
 * earlier pass of the Ticket, as the Foreman keeps it and the runner passes it
 * in the environment, else earlier in this sandbox, as its temp folder keeps it.
 */
function passedOn(tree: string, command: string, record: TestRecord | undefined): string | undefined {
  if (process.env[FINISH_CHECK_PASSED_TREE_VAR] === tree && process.env[FINISH_CHECK_PASSED_COMMAND_VAR] === command) {
    return process.env[FINISH_CHECK_PASSED_AT_VAR] || new Date().toISOString();
  }
  const passed = record?.passed;
  return passed !== undefined && Array.isArray(passed.trees) && passed.trees.includes(tree) ? passed.at : undefined;
}

/**
 * The tree hash of the worktree as it is: its tracked files and its untracked
 * ones that aren't ignored. Made from a copy of the repo's index in the temp
 * folder (`git add -A`, then `git write-tree`), with the new objects kept
 * there too, so the repo itself is never written to. Undefined if git failed.
 */
function worktreeTree(tests: Tested): string | undefined {
  const at = (path: string | undefined) => (path?.trim() ? resolve(tests.cwd, path.trim()) : undefined);
  const objects = at(git(tests.cwd, ["rev-parse", "--git-path", "objects"]));
  const index = at(git(tests.cwd, ["rev-parse", "--git-path", "index"]));
  if (objects === undefined || index === undefined) return undefined;
  const ownObjects = join(STATE_DIR, "objects");
  try {
    mkdirSync(ownObjects, { recursive: true });
    rmSync(tests.file + ".index", { force: true });
    // Starting from the repo's index keeps tracked files that are also ignored, and git's record of which files it need not hash again.
    try {
      copyFileSync(index, tests.file + ".index");
    } catch {}
  } catch {
    return undefined;
  }
  const env = { ...process.env, GIT_INDEX_FILE: tests.file + ".index", GIT_OBJECT_DIRECTORY: ownObjects, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
  if (git(tests.cwd, ["add", "-A"], env) === undefined) return undefined;
  return git(tests.cwd, ["write-tree"], env)?.trim() || undefined;
}

function diffRules(): DiffCheckRules | undefined {
  try {
    const rules = JSON.parse(process.env[FINISH_CHECK_DIFF_RULES_VAR] || "");
    return rules !== null && typeof rules === "object" && Array.isArray(rules.markers) ? rules : undefined;
  } catch {
    return undefined;
  }
}

/** The Diff check of the branch's commits since the Integration Branch, as the runner makes it after the Run. */
async function diffCheckFound(cwd: string, baseBranch: string, rules: DiffCheckRules): Promise<string | undefined> {
  const work = { branch: "HEAD", baseBranch };
  const diff = git(cwd, passDiffArgs(work));
  const history = git(cwd, passHistoryArgs(work));
  if (diff === undefined || history === undefined) return undefined;
  let result;
  try {
    result = await checkDiff(diff, rules, history);
  } catch {
    return undefined;
  }
  return diffCheckFailed(result) ? diffCheckText(result) : undefined;
}

/**
 * The evidence map's problems, checked as the Foreman checks it: against the
 * Ticket's criteria (by count) and the branch's commits since the Integration
 * Branch and the files they changed.
 */
function evidenceFound(cwd: string, baseBranch: string, criteria: number, message: string): string | undefined {
  const listed = git(cwd, ["rev-list", baseBranch + "..HEAD"]);
  if (listed === undefined) return undefined;
  const commits = listed.split("\n").filter((sha) => sha !== "");
  const files = new Set<string>();
  for (const sha of commits) {
    const names = git(cwd, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "--no-renames", sha]);
    if (names === undefined) return undefined;
    for (const path of names.split("\n")) if (path !== "") files.add(path);
  }
  const check = checkEvidenceMap(message, Array.from({ length: criteria }, () => ""), { changedFiles: [...files], commits });
  if (check.ok) return undefined;
  return ["Evidence map: it doesn't hold up.", "", ...check.problems.map((problem) => "- " + problem)].join("\n");
}

/** What the cheap checks found that fails, if anything. Without the Integration Branch and the rules, they aren't made. */
async function cheapChecks(cwd: string, message: string): Promise<Found | undefined> {
  const baseBranch = process.env[FINISH_CHECK_BASE_BRANCH_VAR];
  const rules = diffRules();
  if (!baseBranch || rules === undefined) return undefined;
  const stages: FinishCheckStage[] = [];
  const texts: string[] = [];
  const diff = await diffCheckFound(cwd, baseBranch, rules);
  if (diff !== undefined) {
    stages.push("diffCheck");
    texts.push(diff);
  }
  const criteria = Number(process.env[FINISH_CHECK_CRITERIA_VAR]) || 0;
  const evidence = criteria > 0 ? evidenceFound(cwd, baseBranch, criteria, message) : undefined;
  if (evidence !== undefined) {
    stages.push("evidenceMap");
    texts.push(evidence);
  }
  return stages.length === 0 ? undefined : { stages, text: texts.join("\n\n") };
}

/** The Run Recipe's Lint command and its time limit, as the runner passes them; undefined without one. */
function lintToRun(): FinishCheckLint | undefined {
  const command = process.env[FINISH_CHECK_LINT_COMMAND_VAR];
  if (!command) return undefined;
  return { command, timeoutSeconds: Number(process.env[FINISH_CHECK_LINT_TIMEOUT_VAR]) || 120 };
}

/** Runs the command in its own process group, which is killed whole past the time limit. */
function runTests(command: string, cwd: string, timeoutSeconds: number): Promise<{ passed: boolean; timedOut: boolean; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    const settle = (result: { passed: boolean; timedOut: boolean; output: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const keep = (chunk: string) => {
      output = (output + chunk).slice(-TAIL_CHARS * 4);
    };
    const child = spawn("sh", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
      // Something that left the process group may hold the output open: don't wait for it.
      setTimeout(() => settle({ passed: false, timedOut, output }), 2000).unref();
    }, timeoutSeconds * 1000);
    child.on("error", (error) => settle({ passed: false, timedOut: false, output: String(error.message) }));
    child.on("close", (code) => settle({ passed: !timedOut && code === 0, timedOut, output }));
  });
}

/**
 * The tests this stop runs. After a failure, with a Run Recipe's `## Test
 * (failed first)` command, that runs first, and the full command only once
 * it passes; both within the one time limit. `ran`: the command whose result
 * this is.
 */
async function testsToRun(
  command: string,
  cwd: string,
  timeoutSeconds: number,
  failedBefore: boolean,
): Promise<{ ran: string; failedFirst: boolean; result: { passed: boolean; timedOut: boolean; output: string } }> {
  const failedFirstCommand = process.env[FINISH_CHECK_FAILED_FIRST_VAR];
  if (!failedBefore || !failedFirstCommand) return { ran: command, failedFirst: false, result: await runTests(command, cwd, timeoutSeconds) };
  const started = Date.now();
  const first = await runTests(failedFirstCommand, cwd, timeoutSeconds);
  if (!first.passed) return { ran: failedFirstCommand, failedFirst: true, result: first };
  const left = Math.max(1, timeoutSeconds - Math.floor((Date.now() - started) / 1000));
  return { ran: command, failedFirst: false, result: await runTests(command, cwd, left) };
}

async function main(): Promise<void> {
  let input: StopInput;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return;
  }
  if (input.hook_event_name !== "Stop") return;
  const command = process.env[FINISH_CHECK_COMMAND_VAR];
  if (!command && !process.env[FINISH_CHECK_BASE_BRANCH_VAR]) return;
  const message = finalMessage(input);
  if (!message.includes(COMPLETE)) return;
  const cwd = input.cwd || process.cwd();
  checksStarted = Date.now();
  const turn = startTurn(input);

  // 1. The cheap checks: a finding continues the turn, and the tests wait for the next stop.
  const found = await cheapChecks(cwd, message);
  const foundContinuation = found === undefined ? undefined : takeContinuation(turn);
  if (found !== undefined && foundContinuation !== undefined) {
    report({ outcome: "failed", ...(command ? { command } : {}), output: found.text, foundBeforeTests: found.stages, continuation: foundContinuation });
    block(
      [
        "Finish check: " +
          foundBeforeTestsText(found.stages) +
          " found problems before the tests, so you can't finish yet and the tests didn't run (continuation " +
          foundContinuation +
          " of " +
          MAX_FINISH_CHECK_CONTINUATIONS +
          ").",
        "Fix them, commit, and end with " + COMPLETE + " again. The Foreman makes the same checks after the Run, and sends the work back if they still fail.",
        "",
        found.text,
      ].join("\n"),
    );
    return;
  }
  if (!command) return;

  // 2. Lint, at every stop: a failure continues the turn, and the tests wait for the next stop.
  const lint = lintToRun();
  let linted: { lint: FinishCheckLintResult } | Record<string, never> = {};
  if (lint !== undefined) {
    const result = await runTests(lint.command, cwd, lint.timeoutSeconds);
    if (result.passed) {
      linted = { lint: { outcome: "passed", command: lint.command } };
    } else {
      const output = tail(result.output);
      const failedLint: FinishCheckLintResult = {
        outcome: "failed",
        command: lint.command,
        ...(output !== "" && { output }),
        ...(result.timedOut && { timedOut: true, timeLimitSeconds: lint.timeoutSeconds }),
      };
      const continuation = takeContinuation(turn);
      if (continuation === undefined) {
        report({ outcome: "failed", lint: failedLint });
        return;
      }
      report({ outcome: "failed", continuation, lint: failedLint });
      const why = result.timedOut ? "ran past its time limit of " + timeLimitWords(lint.timeoutSeconds) + ", which counts as failing" : "fails";
      block(
        [
          "Finish check: Lint (" +
            JSON.stringify(lint.command) +
            ") " +
            why +
            ", so you can't finish yet and the tests didn't run (continuation " +
            continuation +
            " of " +
            MAX_FINISH_CHECK_CONTINUATIONS +
            ").",
          "Fix what it finds, commit, and end with " + COMPLETE + " again. The tests run once Lint passes. If Lint still fails after this, the attempt fails as 'Lint still failing'.",
          "",
          "The end of Lint's output:",
          "",
          output || "(no output)",
        ].join("\n"),
      );
      return;
    }
  }

  // 3. The tests, unless they already passed on this very tree.
  const tests = tested(cwd, command);
  const before = tests === undefined ? undefined : worktreeTree(tests);
  const unchangedSince = before === undefined ? undefined : passedOn(before, command, tests?.record);
  if (before !== undefined && unchangedSince !== undefined) {
    report({ outcome: "passed", command, tree: before, unchangedSince, ...linted });
    return;
  }
  const timeoutSeconds = Number(process.env[FINISH_CHECK_TIMEOUT_VAR]) || 600;
  const { ran, failedFirst, result } = await testsToRun(command, cwd, timeoutSeconds, tests?.record.failed === true);
  if (result.passed) {
    // The tree as tested, and as the tests left it: what they write in the worktree (a cache, a report) changes no code.
    const after = tests === undefined ? undefined : worktreeTree(tests);
    const trees = [...new Set([before, after].filter((tree): tree is string => tree !== undefined))];
    if (tests !== undefined && trees.length > 0) writeRecord(tests, { passed: { trees, at: new Date().toISOString() } });
    report({ outcome: "passed", command, ...(before !== undefined && { tree: before }), ...linted });
    return;
  }
  if (tests !== undefined) writeRecord(tests, { failed: true });
  const output = tail(result.output);
  const failed: FinishCheck = { outcome: "failed", command: ran, output, ...(result.timedOut && { timedOut: true, timeLimitSeconds: timeoutSeconds }), ...linted };
  const continuation = takeContinuation(turn);
  if (continuation === undefined) {
    report(failed);
    return;
  }
  report({ ...failed, continuation });
  const why = result.timedOut ? "ran past their time limit of " + timeLimitWords(timeoutSeconds) + ", which counts as failing" : failedFirst ? "still fail" : "fail";
  block(
    [
      "Finish check: " +
        (failedFirst ? "the tests that failed before (" : "the repo's tests (") +
        JSON.stringify(ran) +
        ") " +
        why +
        ", so you can't finish yet (continuation " +
        continuation +
        " of " +
        MAX_FINISH_CHECK_CONTINUATIONS +
        ").",
      ...(failedFirst ? ["The full suite (" + JSON.stringify(command) + ") runs once they pass."] : []),
      "Fix what fails, commit, and end with " + COMPLETE + " again. If the tests still fail after this, the attempt fails as 'tests still failing'.",
      "",
      "The end of the test output:",
      "",
      output || "(no output)",
    ].join("\n"),
  );
}

main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write("finish check: " + (error && error.message ? error.message : String(error)) + "\n");
    process.exit(0);
  },
);
