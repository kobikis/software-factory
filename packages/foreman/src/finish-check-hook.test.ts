import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FINISH_CHECK_COMMAND_VAR,
  FINISH_CHECK_HOOK,
  FINISH_CHECK_SETTINGS,
  FINISH_CHECK_TIMEOUT_VAR,
  parseFinishCheckReport,
} from "./finish-check-hook.ts";

const COMPLETE = "All done.\n\n<promise>COMPLETE</promise>";

let dir: string;
let script: string;
let repo: string;
let state: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sf-finish-check-"));
  script = join(dir, "finish-check.mjs");
  writeFileSync(script, FINISH_CHECK_HOOK);
  repo = join(dir, "repo");
  state = join(dir, "state");
  mkdirSync(repo);
  mkdirSync(state);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the hook as Claude Code would at a Stop: the input on stdin, the Run's test command in its environment. */
function stop(options: { command?: string; timeoutSeconds?: number; message?: string; active?: boolean; session?: string } = {}) {
  const input = {
    session_id: options.session ?? "session-1",
    transcript_path: "/dev/null",
    cwd: repo,
    hook_event_name: "Stop",
    stop_hook_active: options.active ?? false,
    last_assistant_message: options.message ?? COMPLETE,
  };
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", FACTORY_FINISH_CHECK_STATE_DIR: state };
  if (options.command !== undefined) env[FINISH_CHECK_COMMAND_VAR] = options.command;
  if (options.timeoutSeconds !== undefined) env[FINISH_CHECK_TIMEOUT_VAR] = String(options.timeoutSeconds);
  const result = spawnSync(process.execPath, [script], { input: JSON.stringify(input), env, encoding: "utf8", timeout: 20_000 });
  const decision = result.stdout.trim() === "" ? undefined : (JSON.parse(result.stdout) as { decision?: string; reason?: string });
  return { status: result.status, decision, report: parseFinishCheckReport(result.stderr) };
}

describe("the finish-check Stop hook", () => {
  it("lets the Implementer finish when the tests pass, and reports the pass", () => {
    const outcome = stop({ command: "echo all 12 tests passed" });

    expect(outcome.status).toBe(0);
    expect(outcome.decision).toBeUndefined();
    expect(outcome.report).toEqual({ outcome: "passed", command: "echo all 12 tests passed" });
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

  it("is installed as a Stop hook whose own timeout outlasts the longest test time limit", () => {
    const settings = JSON.parse(FINISH_CHECK_SETTINGS) as {
      hooks: { Stop: { hooks: { type: string; command: string; timeout: number }[] }[] };
    };
    const hook = settings.hooks.Stop[0]!.hooks[0]!;

    expect(hook.type).toBe("command");
    expect(hook.command).toMatch(/^node \/\S+finish-check\.mjs$/);
    expect(hook.timeout).toBeGreaterThan(15 * 60);
  });
});
