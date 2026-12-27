import { describe, expect, it, vi } from "vitest";
import { DEFAULT_DIFF_CHECK_RULES, type FinishCheck, type RunEvent, type RunRequest } from "@software-factory/foreman";
import { SandcastleAgentRunner } from "./index.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const IMPLEMENTER: RunRequest = {
  role: "frontend",
  prompt: "/mattpocock-skills:tdd Implement Ticket #34: Checkout form",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
  ticketId: "34",
  finishCheck: { command: "npm test", timeoutSeconds: 600 },
};

const DONE = "Built the form.\n\n<promise>COMPLETE</promise>";

/** What the finish-check hook writes to stderr: its report line. */
const report = (check: FinishCheck) => `FACTORY_FINISH_CHECK ${JSON.stringify(check)}\n`;

function harness() {
  const sandbox = new ScriptedSandbox();
  const runner = new SandcastleAgentRunner({ sandbox });
  const events: RunEvent[] = [];
  const onEvent = async (event: RunEvent) => {
    events.push(event);
  };
  const ended = () =>
    vi.waitFor(() => {
      const found = events.find((event) => event.type === "RunFinished" || event.type === "RunFailed");
      if (!found) throw new Error("the Run hasn't ended yet");
      return found;
    });
  const checks = () =>
    events.flatMap((event) => (event.type === "RunProgressed" && event.activity.kind === "finishCheck" ? [event.activity.check] : []));
  return { sandbox, runner, events, onEvent, ended, checks };
}

describe("the runner's finish check", () => {
  it("passes an Implementer's test command to the sandbox, and nothing for a Run without one", async () => {
    const { sandbox, runner, onEvent } = harness();

    await runner.startRun(IMPLEMENTER, onEvent);
    const { finishCheck: _, ...reviewer } = IMPLEMENTER;
    await runner.startRun({ ...reviewer, readOnly: true }, onEvent);

    expect((await sandbox.next()).invocation.finishCheck).toEqual({ command: "npm test", timeoutSeconds: 600 });
    expect((await sandbox.next()).invocation.finishCheck).toBeUndefined();
  });

  it("passes the sandbox what the hook checks before the tests: the Diff check's rules and the Ticket's criteria count", async () => {
    const { sandbox, runner, onEvent } = harness();
    const rules = { ...DEFAULT_DIFF_CHECK_RULES, maxNewFileLines: 400 };

    await runner.startRun({ ...IMPLEMENTER, baseBranch: "factory/order-0c9e4f7a/integration", diffCheck: rules, criteriaCount: 4 }, onEvent);

    expect((await sandbox.next()).invocation).toMatchObject({ baseBranch: "factory/order-0c9e4f7a/integration", diffCheck: rules, criteriaCount: 4 });
  });

  it("reports each check the hook made as Run activity, and finishes once the tests pass", async () => {
    const { sandbox, runner, onEvent, ended, checks } = harness();
    await runner.startRun(IMPLEMENTER, onEvent);
    const failing: FinishCheck = { outcome: "failed", command: "npm test", output: "1 failed", continuation: 1 };

    (await sandbox.next())
      .stream(
        line.init("session-1"),
        line.text(DONE),
        line.stopHook(report(failing), JSON.stringify({ decision: "block", reason: "Finish check: ..." })),
        line.text(DONE),
        line.stopHook(report({ outcome: "passed", command: "npm test" })),
        line.result({ text: DONE }),
      )
      .exit({ commits: ["a1"] });

    expect(await ended()).toMatchObject({ type: "RunFinished", commits: ["a1"] });
    expect(checks()).toEqual([failing, { outcome: "passed", command: "npm test" }]);
  });

  it("fails the attempt as tests still failing when the turn ends with them failing, with the output's tail", async () => {
    const { sandbox, runner, onEvent, ended, checks } = harness();
    await runner.startRun(IMPLEMENTER, onEvent);
    const stillFailing: FinishCheck = { outcome: "failed", command: "npm test", output: "FAIL checkout.test.ts\n2 failed" };

    (await sandbox.next())
      .stream(line.init("session-1"), line.text(DONE), line.stopHook(report(stillFailing)), line.result({ text: DONE }))
      .exit({ commits: ["a1"] });

    const end = await ended();
    expect(end.type).toBe("RunFailed");
    expect(end.type === "RunFailed" && end.reason).toMatch(/^Tests still failing after 2 continuations.*npm test.*2 failed/s);
    expect(checks()).toEqual([stillFailing]);
  });

  it("says a timeout is why the tests still fail", async () => {
    const { sandbox, runner, onEvent, ended } = harness();
    await runner.startRun(IMPLEMENTER, onEvent);
    const timedOut: FinishCheck = { outcome: "failed", command: "npm test", output: "", timedOut: true, timeLimitSeconds: 600 };

    (await sandbox.next()).stream(line.init("session-1"), line.stopHook(report(timedOut)), line.result({ text: DONE })).exit();

    const end = await ended();
    expect(end.type === "RunFailed" && end.reason).toMatch(/^Tests still failing.*ran past their time limit of 10 minutes/s);
  });

  it("fails the attempt as Lint still failing, with Lint's output, when the turn ends with Lint failing", async () => {
    const { sandbox, runner, onEvent, ended } = harness();
    await runner.startRun({ ...IMPLEMENTER, finishCheck: { command: "npm test", timeoutSeconds: 600, lint: { command: "npm run lint", timeoutSeconds: 120 } } }, onEvent);
    const lintFailing: FinishCheck = { outcome: "failed", lint: { outcome: "failed", command: "npm run lint", output: "src/a.ts:1:1 no-unused-vars" } };

    (await sandbox.next()).stream(line.init("session-1"), line.stopHook(report(lintFailing)), line.result({ text: DONE })).exit();

    const end = await ended();
    expect(end.type === "RunFailed" && end.reason).toBe(
      "Lint still failing after 2 continuations: Lint (`npm run lint`) fails, so the tests didn't run.\n\nThe end of Lint's output:\n\nsrc/a.ts:1:1 no-unused-vars",
    );
  });

  it("says a timeout is why Lint still fails", async () => {
    const { sandbox, runner, onEvent, ended } = harness();
    await runner.startRun(IMPLEMENTER, onEvent);
    const timedOut: FinishCheck = { outcome: "failed", lint: { outcome: "failed", command: "npm run lint", timedOut: true, timeLimitSeconds: 300 } };

    (await sandbox.next()).stream(line.init("session-1"), line.stopHook(report(timedOut)), line.result({ text: DONE })).exit();

    const end = await ended();
    expect(end.type === "RunFailed" && end.reason).toBe(
      "Lint still failing after 2 continuations: Lint (`npm run lint`) ran past its time limit of 5 minutes, so the tests didn't run.",
    );
  });

  it("ignores other hooks' output and a Stop hook that reported nothing", async () => {
    const { sandbox, runner, onEvent, ended, checks } = harness();
    await runner.startRun(IMPLEMENTER, onEvent);

    (await sandbox.next())
      .stream(
        line.init("session-1"),
        line.stopHook(report({ outcome: "failed", command: "x" }), "", "SessionStart"),
        line.stopHook("some other Stop hook's chatter\n"),
        line.result({ text: DONE }),
      )
      .exit();

    expect(await ended()).toMatchObject({ type: "RunFinished" });
    expect(checks()).toEqual([]);
  });
});
