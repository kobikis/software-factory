// The finish check's Stop hook. This file is the hook's source: finish-check-hook-script.ts bundles it, with the modules it imports, into the one
// plain-Node file the Base image installs (finish-check-hook.ts says where and why). Never imported by the factory.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDiff } from "./diff-check-patterns.ts";
import { diffCheckFailed, diffCheckText, type DiffCheckRules } from "./diff-check.ts";
import { checkEvidenceMap } from "./evidence-map.ts";
import {
  FINISH_CHECK_BASE_BRANCH_VAR,
  FINISH_CHECK_COMMAND_VAR,
  FINISH_CHECK_CRITERIA_VAR,
  FINISH_CHECK_DIFF_RULES_VAR,
  FINISH_CHECK_REPORT_PREFIX,
  FINISH_CHECK_TIMEOUT_VAR,
  foundBeforeTestsText,
  MAX_FINISH_CHECK_CONTINUATIONS,
} from "./finish-check-hook.ts";
import { passDiffArgs, passHistoryArgs } from "./pass-diff.ts";
import type { FinishCheck, FinishCheckStage } from "./ports/agent-runner.ts";

/**
 * The hook reads Claude Code's Stop input on stdin. It acts only when the
 * agent ends with the completion signal. Then, in order:
 *
 * 1. The cheap checks, when the runner passed the Integration Branch and the
 *    Diff check's rules: the Diff check of the branch's commits since the
 *    Integration Branch, and the evidence map in the agent's final message
 *    against the Ticket's criteria count. A failing finding continues the
 *    turn with what was found, and the tests don't run.
 * 2. The tests, when the Run has a test command: passing tests let the turn
 *    end; failing tests (or tests past their time limit) continue it with the
 *    bounded tail of their output.
 *
 * Every continuation counts against the same budget, at most
 * MAX_FINISH_CHECK_CONTINUATIONS per turn, counted from the first stop that
 * isn't already a continuation (`stop_hook_active`). Once it's spent, the
 * cheap checks no longer block (the Foreman makes them again after the Run,
 * and its result is the one that counts) and the tests run as before; a turn
 * that ends with them failing fails the Run in the runner.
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

function report(check: FinishCheck): void {
  process.stderr.write(FINISH_CHECK_REPORT_PREFIX + JSON.stringify(check) + "\n");
}

function block(reason: string): void {
  process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
}

function plural(count: number, noun: string): string {
  return count + " " + noun + (count === 1 ? "" : "s");
}

function duration(seconds: number): string {
  return seconds % 60 === 0 ? plural(seconds / 60, "minute") : plural(seconds, "second");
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
function git(cwd: string, args: readonly string[]): string | undefined {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : undefined;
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

  // 2. The tests.
  const timeoutSeconds = Number(process.env[FINISH_CHECK_TIMEOUT_VAR]) || 600;
  const result = await runTests(command, cwd, timeoutSeconds);
  if (result.passed) {
    report({ outcome: "passed", command });
    return;
  }
  const output = tail(result.output);
  const failed: FinishCheck = { outcome: "failed", command, output, ...(result.timedOut && { timedOut: true, timeLimitSeconds: timeoutSeconds }) };
  const continuation = takeContinuation(turn);
  if (continuation === undefined) {
    report(failed);
    return;
  }
  report({ ...failed, continuation });
  const why = result.timedOut ? "ran past their time limit of " + duration(timeoutSeconds) + ", which counts as failing" : "fail";
  block(
    [
      "Finish check: the repo's tests (" +
        JSON.stringify(command) +
        ") " +
        why +
        ", so you can't finish yet (continuation " +
        continuation +
        " of " +
        MAX_FINISH_CHECK_CONTINUATIONS +
        ").",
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
