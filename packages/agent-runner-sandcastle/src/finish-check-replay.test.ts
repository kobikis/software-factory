import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DIFF_CHECK_RULES, diffCheckFailed, parseFinishCheckReport, passDiffArgs, passHistoryArgs, type RunEvent, type RunRequest } from "@software-factory/foreman";
import { finishCheckHookScript } from "@software-factory/foreman/finish-check-hook-script";
import { SandcastleAgentRunner } from "./index.ts";
import { finishCheckEnv } from "./sandcastle-sandbox.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";
import type { SandboxInvocation } from "./sandbox.ts";

/**
 * Order 0f3a6976, replayed through the runner with the Base image's real
 * finish-check hook in a real git repo: the Implementer's first stop has a
 * `# noqa`. Before, the turn ended, the runner's Diff check found it, and
 * the Foreman started a second Implementer Run (and a second full test run)
 * to take one line out. Now the hook finds it in the turn.
 */

const BASE = "factory/order-0f3a6976/integration";
const BRANCH = "factory/order-0f3a6976/ticket-556";
const DONE = "Adopted the new pipeline.\n\n<promise>COMPLETE</promise>";
const TESTS = "echo ran >> ../tests-ran.txt";

let dir: string;
let repo: string;
let hook: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sf-finish-replay-"));
  repo = join(dir, "repo");
  hook = join(dir, "finish-check.mjs");
  mkdirSync(repo);
  writeFileSync(hook, finishCheckHookScript());
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function git(...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=Agent", "-c", "user.email=agent@example.com", ...args], { cwd: repo, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function commit(path: string, content: string, message: string): string {
  writeFileSync(join(repo, path), content);
  git("add", path);
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD").trim();
}

/** Claude Code at a stop: runs the image's hook with the environment the sandbox gives the agent. */
function stopHook(invocation: SandboxInvocation, active: boolean, message = DONE, session = "session-1") {
  const input = { session_id: session, transcript_path: "/dev/null", cwd: repo, hook_event_name: "Stop", stop_hook_active: active, last_assistant_message: message };
  const env = { PATH: process.env.PATH ?? "", FACTORY_FINISH_CHECK_STATE_DIR: join(dir, "state"), ...finishCheckEnv(invocation) };
  const result = spawnSync(process.execPath, [hook], { input: JSON.stringify(input), env, encoding: "utf8", timeout: 30_000 });
  return line.stopHook(result.stderr, result.stdout);
}

const testRuns = () => {
  try {
    return readFileSync(join(dir, "tests-ran.txt"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};

describe("replay: a first stop with a `# noqa`", { timeout: 60_000 }, () => {
  it("is fixed in the same turn: one Implementer Run, one test run, and a clean Diff check for the Foreman", async () => {
    git("init", "-q", "-b", "main");
    commit("README.md", "# turncall\n", "Start");
    git("branch", BASE);
    git("checkout", "-q", "-b", BRANCH);
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox });
    const events: RunEvent[] = [];
    const request: RunRequest = {
      role: "backend",
      prompt: "/mattpocock-skills:tdd Implement Ticket #556: Adopt pipecat 1.18",
      orderId: "0f3a6976-1111-2222-3333-444455556666",
      ticketId: "556",
      targetRepo: "kobikis/turncall",
      image: "software-factory-sandbox:0123456789ab",
      baseBranch: BASE,
      finishCheck: { command: TESTS, timeoutSeconds: 600 },
      diffCheck: DEFAULT_DIFF_CHECK_RULES,
      criteriaCount: 0,
    };

    await runner.startRun(request, async (event) => {
      events.push(event);
    });
    const turn = await sandbox.next();
    const first = commit("pipeline.py", "import pipecat  # noqa\n", "Adopt pipecat 1.18");
    const blocked = stopHook(turn.invocation, false);
    // The agent reads the hook's reason, takes the `# noqa` out, commits, and stops again.
    const fixed = commit("pipeline.py", "import pipecat\n", "Drop the noqa");
    const passed = stopHook(turn.invocation, true);
    const work = { branch: BRANCH, baseBranch: BASE };
    sandbox.passDiffs.set(BRANCH, git(...passDiffArgs(work)));
    sandbox.passHistories.set(BRANCH, git(...passHistoryArgs(work)));
    turn.stream(line.init("session-1"), line.text(DONE), blocked, line.text(DONE), passed, line.result({ text: DONE })).exit({ commits: [first, fixed] });

    const end = await vi.waitFor(() => {
      const found = events.find((event) => event.type === "RunFinished" || event.type === "RunFailed");
      if (!found) throw new Error("the Run hasn't ended yet");
      return found;
    });
    expect(JSON.parse(blocked.stdout).reason).toContain("`pipeline.py` line 1: a new suppression (`# noqa`).");
    expect(parseFinishCheckReport(blocked.stderr)).toMatchObject({ outcome: "failed", foundBeforeTests: ["diffCheck"], continuation: 1 });
    expect(parseFinishCheckReport(passed.stderr)).toEqual({ outcome: "passed", command: TESTS });
    expect(testRuns()).toBe(1);
    expect(end.type).toBe("RunFinished");
    // A clean Diff check: the Foreman sends the work to its Reviewers, with no second Implementer Run.
    expect(end.type === "RunFinished" && end.diffCheck !== undefined && !diffCheckFailed(end.diffCheck)).toBe(true);
    expect(sandbox.invocations).toHaveLength(1);
  });
});

/**
 * Order 0f3a6976 again: 7 passes fixed only a `# noqa` or an evidence-map
 * line, and each paid a full test run. Here the second pass changes no file,
 * so the hook reports the first pass's result without running the tests.
 * Both passes' hooks share one temp folder (FACTORY_FINISH_CHECK_STATE_DIR),
 * as they do when that folder outlives the sandbox.
 */
describe("replay: an evidence-map-only pass after a passing run", { timeout: 60_000 }, () => {
  /** The pass's final message, with its evidence map for the one criterion. */
  const done = (evidence: string) => ["Adopted the new pipeline.", "", "```evidence-map", `1. ${evidence}`, "```", "", "<promise>COMPLETE</promise>"].join("\n");

  async function pass(runner: SandcastleAgentRunner, sandbox: ScriptedSandbox, runId: string, play: (invocation: SandboxInvocation) => { stop: ReturnType<typeof stopHook>; message: string; commits: string[] }) {
    const events: RunEvent[] = [];
    const request: RunRequest = {
      role: "backend",
      prompt: `/mattpocock-skills:tdd Implement Ticket #557 (${runId})`,
      orderId: "0f3a6976-1111-2222-3333-444455556666",
      ticketId: "557",
      targetRepo: "kobikis/turncall",
      image: "software-factory-sandbox:0123456789ab",
      baseBranch: BASE,
      finishCheck: { command: TESTS, timeoutSeconds: 600 },
      diffCheck: DEFAULT_DIFF_CHECK_RULES,
      criteriaCount: 1,
    };
    await runner.startRun(request, async (event) => {
      events.push(event);
    });
    const turn = await sandbox.next();
    const { stop, message, commits } = play(turn.invocation);
    const work = { branch: BRANCH, baseBranch: BASE };
    sandbox.passDiffs.set(BRANCH, git(...passDiffArgs(work)));
    sandbox.passHistories.set(BRANCH, git(...passHistoryArgs(work)));
    turn.stream(line.init(runId), line.text(message), stop, line.result({ text: message })).exit({ commits });
    await vi.waitFor(() => {
      if (!events.some((event) => event.type === "RunFinished" || event.type === "RunFailed")) throw new Error("the Run hasn't ended yet");
    });
    return { stop, events };
  }

  it("takes no test run when the pass only rewrote its evidence map", async () => {
    git("init", "-q", "-b", "main");
    commit("README.md", "# turncall\n", "Start");
    git("branch", BASE);
    git("checkout", "-q", "-b", BRANCH);
    mkdirSync(join(repo, "tests"));
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox });

    // The first pass: the code, its test, and the tests pass.
    const first = await pass(runner, sandbox, "session-1", (invocation) => {
      commit("pipeline.py", "import pipecat\n", "Adopt pipecat 1.18");
      const sha = commit("tests/test_pipeline.py", "def test_pipeline(): pass\n", "Test the pipeline");
      const message = done(`tests/test_pipeline.py @ ${sha.slice(0, 7)}`);
      return { stop: stopHook(invocation, false, message, "session-1"), message, commits: [sha] };
    });
    // The second pass (the Reviewers asked for a clearer evidence line): no file changes, only the final message.
    const sha = git("rev-parse", "HEAD").trim();
    const second = await pass(runner, sandbox, "session-2", (invocation) => {
      const message = done(`tests/test_pipeline.py @ ${sha.slice(0, 7)} — the pipeline starts on pipecat 1.18`);
      return { stop: stopHook(invocation, false, message, "session-2"), message, commits: [] };
    });

    expect(parseFinishCheckReport(first.stop.stderr)).toEqual({ outcome: "passed", command: TESTS });
    expect(parseFinishCheckReport(second.stop.stderr)).toEqual({ outcome: "passed", command: TESTS, unchangedSince: expect.any(String) });
    expect(testRuns()).toBe(1);
    expect(second.events.find((event) => event.type === "RunFinished")).toBeDefined();
    expect(sandbox.invocations).toHaveLength(2);
  });
});
