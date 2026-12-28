import { describe, expect, it, vi } from "vitest";
import type { TestRunRequest, TestRunResult } from "@software-factory/foreman";
import { SandcastleAgentRunner } from "./index.ts";
import { SandboxGatewayDown, SandboxStartFailed } from "./sandbox.ts";
import { ScriptedSandbox } from "./scripted-sandbox.ts";

const REQUEST: TestRunRequest = {
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  targetRepo: "local/tools/offline",
  branch: "factory/order-0c9e4f7a/integration",
  testBranch: "factory/order-0c9e4f7a/local-tests-5e6f7a8b",
  test: { command: "npm ci && npm test", timeoutSeconds: 600 },
  image: "software-factory-sandbox:0123456789ab",
};

function harness() {
  const sandbox = new ScriptedSandbox();
  const runner = new SandcastleAgentRunner({ sandbox });
  const results: TestRunResult[] = [];
  const onResult = async (result: TestRunResult) => {
    results.push(result);
  };
  const ended = () =>
    vi.waitFor(() => {
      if (results.length === 0) throw new Error("the tests haven't ended yet");
      return results[0]!;
    });
  return { sandbox, runner, onResult, ended };
}

describe("the runner's test runs", () => {
  it("runs the command, with no agent and no secrets, on a throwaway branch cut from the branch under test", async () => {
    const { sandbox, runner, onResult } = harness();

    await runner.runTests(REQUEST, onResult);

    const command = (await sandbox.nextCommand()).command;
    expect(command).toMatchObject({
      targetRepo: "local/tools/offline",
      baseBranch: "factory/order-0c9e4f7a/integration",
      command: "npm ci && npm test",
      timeoutSeconds: 600,
      // In the image the Foreman chose for the repo's Runs (ADR-0018).
      image: "software-factory-sandbox:0123456789ab",
    });
    expect(command.branch).toBe("factory/order-0c9e4f7a/local-tests-5e6f7a8b");
    expect(Object.keys(command).sort()).toEqual(["baseBranch", "branch", "command", "image", "targetRepo", "timeoutSeconds"]);
    expect(sandbox.invocations).toEqual([]);
  });

  it("reports passing tests, with their output", async () => {
    const { sandbox, runner, onResult, ended } = harness();
    await runner.runTests(REQUEST, onResult);

    (await sandbox.nextCommand()).exit({ exitCode: 0, output: "12 passed" });

    expect(await ended()).toEqual({ outcome: "passed", output: "12 passed" });
  });

  it("reports failing tests, and tests past their time limit, as failed", async () => {
    const failing = harness();
    await failing.runner.runTests(REQUEST, failing.onResult);
    (await failing.sandbox.nextCommand()).exit({ exitCode: 1, output: "1 failed" });
    expect(await failing.ended()).toEqual({ outcome: "failed", output: "1 failed" });

    const slow = harness();
    await slow.runner.runTests(REQUEST, slow.onResult);
    (await slow.sandbox.nextCommand()).exit({ exitCode: 124, output: "still going", timedOut: true });
    expect(await slow.ended()).toEqual({ outcome: "failed", output: "still going", timedOut: true });
  });

  it("reports a sandbox that couldn't run the command as failed, saying why", async () => {
    const { sandbox, runner, onResult, ended } = harness();
    await runner.runTests(REQUEST, onResult);

    (await sandbox.nextCommand()).crash(new Error("docker: image sandcastle:offline not found"));

    expect(await ended()).toEqual({ outcome: "failed", error: "docker: image sandcastle:offline not found" });
  });

  it("says so when the sandbox failed to start, so the Foreman runs the tests again", async () => {
    const { sandbox, runner, onResult, ended } = harness();
    await runner.runTests(REQUEST, onResult);
    const reason = "The sandbox failed to start, before the command ran: Cannot connect to the Docker daemon.";

    (await sandbox.nextCommand()).crash(new SandboxStartFailed(reason));

    expect(await ended()).toEqual({ outcome: "failed", error: reason, sandbox: true });
  });

  it("says the same of a sandbox gateway that is down: nothing ran, and it may be back", async () => {
    const { sandbox, runner, onResult, ended } = harness();
    await runner.runTests(REQUEST, onResult);

    (await sandbox.nextCommand()).crash(new SandboxGatewayDown("The sandbox gateway isn't running."));

    expect(await ended()).toEqual({ outcome: "failed", error: "The sandbox gateway isn't running.", sandbox: true });
  });
});
