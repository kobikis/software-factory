import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { FINISH_CHECK_HOOK_PATH, FINISH_CHECK_SETTINGS, FINISH_CHECK_SETTINGS_PATH, parseFinishCheckReport } from "@software-factory/foreman";

/**
 * Opt-in: the finish-check Stop hook inside a real sandbox image, built from
 * the factory's sandbox/Dockerfile. It needs Docker and spends no tokens (no
 * Claude Code turn runs; the hook is fed Claude Code's Stop input directly):
 *
 *   npx sandcastle docker build-image   # in a clone of a throwaway repo whose .sandcastle/Dockerfile is the template
 *   SF_FINISH_CHECK_IMAGE=sandcastle:<repo-dir-name> \
 *     npx vitest run packages/agent-runner-sandcastle/src/finish-check.contract.test.ts
 */
const image = process.env.SF_FINISH_CHECK_IMAGE;

/** Runs the hook in a fresh container of the image as its agent user, with this test command (and Lint command) and Stop input. */
function stopInImage(command: string, stopHookActive = false, lint?: string) {
  const input = JSON.stringify({
    session_id: "contract",
    cwd: "/tmp",
    hook_event_name: "Stop",
    stop_hook_active: stopHookActive,
    last_assistant_message: "Done.\n\n<promise>COMPLETE</promise>",
  });
  const result = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "-i",
      "-e",
      `FACTORY_FINISH_CHECK_COMMAND=${command}`,
      "-e",
      "FACTORY_FINISH_CHECK_TIMEOUT_SECONDS=60",
      ...(lint === undefined ? [] : ["-e", `FACTORY_FINISH_CHECK_LINT_COMMAND=${lint}`, "-e", "FACTORY_FINISH_CHECK_LINT_TIMEOUT_SECONDS=60"]),
      "--entrypoint",
      "node",
      image!,
      FINISH_CHECK_HOOK_PATH,
    ],
    { input, encoding: "utf8", timeout: 120_000 },
  );
  return { status: result.status, stdout: result.stdout, report: parseFinishCheckReport(result.stderr) };
}

if (!image) {
  describe.skip("the finish-check hook in a real sandbox image (set SF_FINISH_CHECK_IMAGE to a built image)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  describe(`the finish-check hook in ${image}`, () => {
    it("is installed in root-owned managed settings the agent user can't change", () => {
      const run = (script: string) => execFileSync("docker", ["run", "--rm", "--entrypoint", "sh", image, "-c", script], { encoding: "utf8" });

      expect(run(`cat ${FINISH_CHECK_SETTINGS_PATH}`)).toBe(FINISH_CHECK_SETTINGS);
      expect(run(`stat -c %U ${FINISH_CHECK_SETTINGS_PATH} ${FINISH_CHECK_HOOK_PATH}`).trim().split("\n")).toEqual(["root", "root"]);
      expect(run(`test -w ${FINISH_CHECK_SETTINGS_PATH} || test -w ${FINISH_CHECK_HOOK_PATH} && echo writable || echo read-only`).trim()).toBe("read-only");
    });

    it("lets a passing test command finish, and blocks a failing one with its output", () => {
      const passing = stopInImage("echo ok");
      const failing = stopInImage("echo 'FAIL one.test.js'; exit 1");

      expect(passing).toMatchObject({ status: 0, stdout: "", report: { outcome: "passed" } });
      expect(failing.status).toBe(0);
      expect(JSON.parse(failing.stdout)).toMatchObject({ decision: "block", reason: expect.stringContaining("FAIL one.test.js") });
      expect(failing.report).toMatchObject({ outcome: "failed", continuation: 1 });
    });

    it("runs Lint before the tests: a failing Lint blocks with its output and the tests don't run", () => {
      const passing = stopInImage("echo ok", false, "echo linted");
      const failing = stopInImage("echo 'tests ran'", false, "echo 'src/a.js:1:1 no-unused-vars'; exit 1");

      expect(passing).toMatchObject({ status: 0, stdout: "", report: { outcome: "passed", lint: { outcome: "passed", command: "echo linted" } } });
      expect(failing.status).toBe(0);
      expect(JSON.parse(failing.stdout)).toMatchObject({ decision: "block", reason: expect.stringContaining("src/a.js:1:1 no-unused-vars") });
      expect(failing.stdout).not.toContain("tests ran");
      expect(failing.report).toMatchObject({ outcome: "failed", continuation: 1, lint: { outcome: "failed" } });
    });
  });
}
