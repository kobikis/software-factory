import type { FinishCheck } from "./ports/index.ts";

/**
 * The finish check (an idea from thruwire/foreman's stop-hook completion
 * check; no code taken): a Claude Code Stop hook, baked into the sandbox
 * image, that won't let an Implementer finish its Ticket while the Target
 * Repo's tests fail.
 *
 * It runs inside the sandbox only: it reads the Run's test command from the
 * agent process's environment (set by the runner for Implementer Runs, from
 * the Run Recipe on the default branch), runs it in the repo, and never
 * writes to the repo or commits. It keeps its continuation count in a temp
 * folder outside the repo. Each result goes to stderr as one report line,
 * which Claude Code's stream-json carries out as a `hook_response` event.
 */

/** The environment variable that carries the Run's test command; a Run without it isn't checked. */
export const FINISH_CHECK_COMMAND_VAR = "FACTORY_FINISH_CHECK_COMMAND";
/** The environment variable that carries the test command's time limit, in seconds. */
export const FINISH_CHECK_TIMEOUT_VAR = "FACTORY_FINISH_CHECK_TIMEOUT_SECONDS";
/** How many times one turn may be continued because the tests fail, before the turn ends with them failing. */
export const MAX_FINISH_CHECK_CONTINUATIONS = 2;
/** Where the sandbox image installs the hook script, root-owned, out of the agent's reach. */
export const FINISH_CHECK_HOOK_PATH = "/opt/factory/finish-check.mjs";
/**
 * Claude Code's managed settings on Linux. Hooks there can't be disabled by a
 * repo's own `.claude/settings.json` (not even with `disableAllHooks`), unlike
 * hooks in user-level settings, and the file is root-owned in the image.
 */
export const FINISH_CHECK_SETTINGS_PATH = "/etc/claude-code/managed-settings.json";

const REPORT_PREFIX = "FACTORY_FINISH_CHECK ";

/** The hook's entry in Claude Code's settings. Its own timeout outlasts the longest test time limit (15 minutes). */
export const FINISH_CHECK_SETTINGS = `${JSON.stringify(
  { hooks: { Stop: [{ hooks: [{ type: "command", command: `node ${FINISH_CHECK_HOOK_PATH}`, timeout: 1200 }] }] } },
  null,
  2,
)}\n`;

/** The finish check the hook reported on its stderr, if it reported one. */
export function parseFinishCheckReport(stderr: string): FinishCheck | undefined {
  const line = stderr
    .split("\n")
    .reverse()
    .find((candidate) => candidate.startsWith(REPORT_PREFIX));
  if (line === undefined) return undefined;
  try {
    const check = JSON.parse(line.slice(REPORT_PREFIX.length)) as FinishCheck;
    return check.outcome === "passed" || check.outcome === "failed" ? check : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The hook script, plain Node with no dependencies. It reads Claude Code's
 * Stop input on stdin. It acts only when the agent ends with the completion
 * signal and the Run has a test command: passing tests let the turn end;
 * failing tests (or tests past their time limit) block the stop with the
 * bounded tail of their output, at most twice per turn, counted from the
 * first stop that isn't already a continuation (`stop_hook_active`). Then the
 * turn ends with the tests still failing, and the runner fails the Run.
 */
export const FINISH_CHECK_HOOK = String.raw`// The Software Factory's finish check: a Claude Code Stop hook. Installed by the sandbox image; don't edit.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const COMPLETE = "<promise>COMPLETE</promise>";
const MAX_CONTINUATIONS = ${MAX_FINISH_CHECK_CONTINUATIONS};
const TAIL_CHARS = 4000;
const REPORT_PREFIX = "${REPORT_PREFIX}";
const STATE_DIR = process.env.FACTORY_FINISH_CHECK_STATE_DIR || join(tmpdir(), "factory-finish-check");

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

function report(check) {
  process.stderr.write(REPORT_PREFIX + JSON.stringify(check) + "\n");
}

function plural(count, noun) {
  return count + " " + noun + (count === 1 ? "" : "s");
}

function duration(seconds) {
  return seconds % 60 === 0 ? plural(seconds / 60, "minute") : plural(seconds, "second");
}

/** The end of the output, from a line start, at most TAIL_CHARS long. */
function tail(output) {
  const trimmed = output.trimEnd();
  if (trimmed.length <= TAIL_CHARS) return trimmed;
  const end = trimmed.slice(-TAIL_CHARS);
  const newline = end.indexOf("\n");
  return newline === -1 ? end : end.slice(newline + 1);
}

/** Runs the command in its own process group, which is killed whole past the time limit. */
function runTests(command, cwd, timeoutSeconds) {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const keep = (chunk) => {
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
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      // Something that left the process group may hold the output open: don't wait for it.
      setTimeout(() => settle({ passed: false, timedOut, output }), 2000).unref();
    }, timeoutSeconds * 1000);
    child.on("error", (error) => settle({ passed: false, timedOut: false, output: String(error.message) }));
    child.on("close", (code) => settle({ passed: !timedOut && code === 0, timedOut, output }));
  });
}

function countFile(session) {
  return join(STATE_DIR, String(session || "session").replace(/[^A-Za-z0-9_-]/g, "_") + ".json");
}

function readCount(file) {
  try {
    const count = JSON.parse(readFileSync(file, "utf8")).continuations;
    return typeof count === "number" ? count : 0;
  } catch {
    return 0;
  }
}

function writeCount(file, count) {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify({ continuations: count }));
    return true;
  } catch {
    return false;
  }
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return;
  }
  const command = process.env.${FINISH_CHECK_COMMAND_VAR};
  if (!command || input.hook_event_name !== "Stop") return;
  if (!String(input.last_assistant_message || "").includes(COMPLETE)) return;
  const timeoutSeconds = Number(process.env.${FINISH_CHECK_TIMEOUT_VAR}) || 600;

  const file = countFile(input.session_id);
  // A stop that isn't a continuation starts the turn's count again.
  const active = input.stop_hook_active === true;
  const count = active ? readCount(file) : 0;
  if (!active) writeCount(file, 0);

  const result = await runTests(command, input.cwd || process.cwd(), timeoutSeconds);
  if (result.passed) {
    report({ outcome: "passed", command });
    return;
  }
  const output = tail(result.output);
  const failed = { outcome: "failed", command, output, ...(result.timedOut && { timedOut: true, timeLimitSeconds: timeoutSeconds }) };
  // A continuation it can't count is never blocked, so the check can't loop.
  const continuation = count + 1;
  if (count >= MAX_CONTINUATIONS || !(writeCount(file, continuation) || !active)) {
    report(failed);
    return;
  }
  report({ ...failed, continuation });
  const why = result.timedOut
    ? "ran past their time limit of " + duration(timeoutSeconds) + ", which counts as failing"
    : "fail";
  const reason = [
    "Finish check: the repo's tests (" + JSON.stringify(command) + ") " + why + ", so you can't finish yet (continuation " + continuation + " of " + MAX_CONTINUATIONS + ").",
    "Fix what fails, commit, and end with " + COMPLETE + " again. If the tests still fail after this, the attempt fails as 'tests still failing'.",
    "",
    "The end of the test output:",
    "",
    output || "(no output)",
  ].join("\n");
  process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
}

main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write("finish check: " + (error && error.message ? error.message : String(error)) + "\n");
    process.exit(0);
  },
);
`;
