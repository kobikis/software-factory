import type { AppStartResult, RunEvent, RunHandle, RunRequest, TestRunRequest } from "@software-factory/foreman";
import { cannedCost, FakeClock, ScriptedAgentRunner, ScriptedSupervisor } from "@software-factory/foreman/fakes";
import { describe, expect, it } from "vitest";
import { orderLeash, type OrderLeash } from "./order-leash.ts";

const REQUEST: RunRequest = { role: "backend", prompt: "Work", orderId: "order-1", image: "image" };

/** An Order's Readiness check, as its Foreman asks for it. */
const READINESS: TestRunRequest = { orderId: "order-1", targetRepo: "local/one", branch: "abc", testBranch: "factory/readiness/order-1-1", test: { command: "true", timeoutSeconds: 60 }, image: "image" };

function setup(capUsd = 100) {
  const runner = Object.assign(new ScriptedAgentRunner(), { whenIdle: async () => {} });
  runner.holdsReadinessTests = true;
  const clock = new FakeClock();
  let changes = 0;
  const spent: number[] = [];
  const supervisor = new ScriptedSupervisor();
  const leash = orderLeash({ runner, supervisor, clock, runBudgetUsd: 5, capUsd, spent: (mostUsd) => void spent.push(mostUsd) }, () => void (changes += 1));
  const heard: string[] = [];
  const onEvent = async (event: RunEvent) => void heard.push(event.type);
  return { runner, supervisor, clock, leash, heard, onEvent, spent, changes: () => changes };
}

describe("an app the Foreman starts", () => {
  const APP = { orderId: "order-1", targetRepo: "acme/example-app", appBranch: "factory/readiness/order-1-1", image: "image", boot: { boot: "npm start", healthCheck: "true", healthCheckSeconds: 1 } };

  it("is started by the real runner, and isn't once the Order is over, nor heard of again", async () => {
    const { runner, leash } = setup();
    runner.holdsAppStarts = true;
    const results: string[] = [];
    const onResult = async ({ outcome }: AppStartResult) => void results.push(outcome);
    await leash.ports.agentRunner.startApp(APP, onResult);
    await runner.finishAppStart({ outcome: "healthy" });
    expect(results).toEqual(["healthy"]);
    await leash.ports.agentRunner.startApp(APP, onResult);

    await leash.letGo();

    await runner.finishAppStart({ outcome: "healthy" });
    await leash.ports.agentRunner.startApp(APP, onResult);
    expect(results).toEqual(["healthy"]);
    expect(runner.appStarts).toHaveLength(2);
  });
});

describe("letting go of an Order", () => {
  it("stops its Runs, starts no other, and hears only what they cost", async () => {
    const { runner, leash, heard, onEvent } = setup();
    const { agentRunner } = leash.ports;
    await agentRunner.startRun(REQUEST, onEvent);
    await agentRunner.startRun(REQUEST, onEvent);
    await runner.reportCost("run-2", cannedCost(1), ["a-model"]);
    await runner.ask("run-2", [{ question: "Which?" }]);

    await leash.letGo();

    expect([runner.state("run-1"), runner.state("run-2")]).toEqual(["Stopped", "Stopped"]);
    // The second had said all it spent.
    expect(leash.unreported).toBe(1);
    expect([...leash.modelsUsed]).toEqual(["a-model"]);
    await agentRunner.startRun(REQUEST, onEvent);
    await agentRunner.resumeRun("run-2", "This one.");
    await agentRunner.continueRun("run-2", "Go on.");
    await agentRunner.steerRun("run-1", "Go on.");
    expect([runner.runs.length, runner.replies, runner.continued, runner.steers]).toEqual([2, [], [], []]);
    expect(heard).toEqual(["RunCostUpdated", "RunAsked"]);
  });

  it("stops a Run that was just starting, and one that was just going on", async () => {
    const { runner, leash, onEvent } = setup();
    const { agentRunner } = leash.ports;
    await agentRunner.startRun(REQUEST, onEvent);
    await runner.finish("run-1", "Done.");
    let go = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    const [startRun, continueRun] = [runner.startRun.bind(runner), runner.continueRun.bind(runner)];
    runner.startRun = async (...args): Promise<RunHandle> => held.then(() => startRun(...args));
    runner.continueRun = async (...args) => held.then(() => continueRun(...args));

    const starting = agentRunner.startRun(REQUEST, onEvent);
    const continuing = agentRunner.continueRun("run-1", "Go on.");
    await leash.letGo();
    go();
    await Promise.all([starting, continuing]);

    expect([runner.state("run-1"), runner.state("run-2")]).toEqual(["Stopped", "Stopped"]);
  });

  it("drops its timers, and sets no more", async () => {
    const { clock, leash } = setup();
    const fired: string[] = [];
    leash.ports.clock.setTimer(1_000, () => fired.push("before"));
    expect(leash.pending).toBe(true);

    await leash.letGo();
    leash.ports.clock.setTimer(1_000, () => fired.push("after"));
    await clock.advance(10_000);

    expect([fired, leash.pending]).toEqual([[], false]);
  });

  it("hears nothing of a Readiness check at work, starts no other, and can be waited for until it is over", async () => {
    const { runner, leash } = setup();
    const results: string[] = [];
    await leash.ports.agentRunner.runTests(READINESS, async (result) => void results.push(result.outcome));
    expect(leash.pending).toBe(true);

    await leash.letGo();
    let over = false;
    const waiting = leash.checksOver().then(() => (over = true));
    await leash.ports.agentRunner.runTests(READINESS, async (result) => void results.push(result.outcome));
    expect([over, runner.testRuns.length]).toEqual([false, 1]);
    await runner.finishTests({ outcome: "passed" });
    await waiting;

    expect([results, leash.pending]).toEqual([[], false]);
  });

  it("refuses an assessment, which would spend", async () => {
    const { leash } = setup();
    await leash.letGo();

    await expect(leash.ports.supervisor.assess({ runId: "run-1", orderId: "order-1", model: "m", instructions: "", observation: "{}" })).rejects.toThrow(/over/);
  });
});

describe("what an Order may have cost", () => {
  it("counts each Run at work for its whole budget before it starts, and for its Cost once it said it", async () => {
    const { runner, supervisor, leash, onEvent, spent } = setup();
    const { agentRunner } = leash.ports;
    const before: (number | undefined)[] = [];
    const [startRun, resumeRun] = [runner.startRun.bind(runner), runner.resumeRun.bind(runner)];
    runner.startRun = (...args) => (before.push(spent.at(-1)), startRun(...args));
    runner.resumeRun = (...args) => (before.push(spent.at(-1)), resumeRun(...args));

    await agentRunner.startRun(REQUEST, onEvent);
    await agentRunner.startRun(REQUEST, onEvent);
    expect(before).toEqual([5, 10]);
    await runner.reportCost("run-1", cannedCost(1.5));
    expect(spent.at(-1)).toBe(6.5);
    await runner.ask("run-1", [{ question: "Which?" }]);
    await agentRunner.resumeRun("run-1", "This one.");
    expect(before.at(-1)).toBe(11.5);
    // Its Cost is over all its turns.
    await runner.reportCost("run-1", cannedCost(2));
    await runner.reportCost("run-2", cannedCost(1));
    supervisor.script({ scores: {}, cost: cannedCost(0.25) });
    await leash.ports.supervisor.assess({ runId: "run-1", orderId: "order-1", model: "m", instructions: "", observation: "{}" });
    expect(spent.at(-1)).toBe(3.25);
    expect(leash.unreported).toBe(0);
  });

  it("counts a Run that speaks before the runner answers, unless it failed at once", async () => {
    const { runner, leash, onEvent, spent } = setup();
    const startRun = runner.startRun.bind(runner);
    let first = (runId: string) => runner.progress(runId, { kind: "text", text: "Reading." });
    runner.startRun = async (...args) => {
      const handle = await startRun(...args);
      await first(handle.runId);
      return handle;
    };

    await leash.ports.agentRunner.startRun(REQUEST, onEvent);
    expect(spent.at(-1)).toBe(5);
    first = (runId) => runner.failSandbox(runId, "No space left");
    await leash.ports.agentRunner.startRun(REQUEST, onEvent);
    expect(spent.at(-1)).toBe(5);
  });

  it.each([
    ["the Supervisor steered", (leash: OrderLeash) => leash.ports.agentRunner.steerRun("run-1", "Go on.")],
    ["the Supervisor held for the owner", async (leash: OrderLeash, runner: ScriptedAgentRunner) => {
      await leash.ports.agentRunner.holdRun("run-1");
      await leash.ports.agentRunner.resumeRun("run-1", "Go on.");
      expect(runner.state("run-1")).toBe("Running");
    }],
  ])("keeps counting a turn that %s for a whole budget, whatever the Run says later", async (_what, cut) => {
    const { runner, leash, onEvent, spent } = setup();
    await leash.ports.agentRunner.startRun(REQUEST, onEvent);

    await cut(leash, runner);
    // The lost turn and the one at work.
    expect(spent.at(-1)).toBe(10);
    await runner.reportCost("run-1", cannedCost(1));

    expect([spent.at(-1), leash.unreported]).toEqual([6, 1]);
  });

  it("keeps counting a Run that was stopped or died at work, and forgets one that never started", async () => {
    const { runner, leash, onEvent, spent } = setup();
    for (let run = 0; run < 4; run += 1) await leash.ports.agentRunner.startRun(REQUEST, onEvent);

    await runner.failSandbox("run-1", "No space left");
    await runner.failAs("run-2", { reason: "The sandbox died", costUnknown: true });
    await leash.ports.agentRunner.stopRun("run-3");
    await runner.reportCost("run-4", cannedCost(1));
    await leash.ports.agentRunner.stopRun("run-4");

    expect([spent.at(-1), leash.unreported]).toEqual([11, 2]);
    expect(leash.failures.get("run-1")).toEqual({ reason: "No space left", sandbox: true });

    runner.startRun = () => Promise.reject(new Error("EMFILE"));
    await expect(leash.ports.agentRunner.startRun(REQUEST, onEvent)).rejects.toThrow("EMFILE");
    expect([spent.at(-1), leash.startProblem]).toEqual([11, "EMFILE"]);
  });
});

describe("an Order whose cut-short turns reach its cap", () => {
  it("starts no new turn, though little was reported, and lets those at work finish", async () => {
    const { runner, leash, onEvent, changes } = setup(15);
    const { agentRunner } = leash.ports;
    for (let run = 0; run < 5; run += 1) await agentRunner.startRun(REQUEST, onEvent);
    await runner.reportCost("run-1", cannedCost(0.1));
    await runner.ask("run-1", [{ question: "Which?" }]);
    await runner.finish("run-2", "Done.");
    for (const cut of ["run-3", "run-4"]) await agentRunner.stopRun(cut);
    expect(leash.atCap).toBe(false);
    const before = changes();

    // $0.10 reported, and $15 for three turns that said nothing: the last by a steer, whose new turn would be the first too many.
    await agentRunner.startRun(REQUEST, onEvent);
    await agentRunner.steerRun("run-6", "Go on.");

    expect([leash.atCap, leash.unreported]).toEqual([true, 3]);
    expect([runner.steers, runner.state("run-6")]).toEqual([[], "Stopped"]);
    // Whoever follows the Order is told, as no event may come any more.
    expect(changes()).toBeGreaterThan(before);
    await agentRunner.startRun(REQUEST, onEvent);
    await agentRunner.resumeRun("run-1", "This one.");
    await agentRunner.continueRun("run-2", "Go on.");
    expect([runner.runs.length, runner.replies, runner.continued]).toEqual([6, [], []]);
    expect(runner.state("run-5")).toBe("Running");
  });

  it("counts what was reported and what the Supervisor cost with them", async () => {
    const { runner, supervisor, leash, onEvent } = setup(10);
    const { agentRunner } = leash.ports;
    await agentRunner.startRun(REQUEST, onEvent);
    await runner.failAs("run-1", { reason: "The sandbox died", costUnknown: true });
    await agentRunner.startRun(REQUEST, onEvent);
    await runner.reportCost("run-2", cannedCost(4.9));
    expect(leash.atCap).toBe(false);

    supervisor.script({ scores: {}, cost: cannedCost(0.1) });
    await leash.ports.supervisor.assess({ runId: "run-1", orderId: "order-1", model: "m", instructions: "", observation: "{}" });

    expect(leash.atCap).toBe(true);
  });
});

describe("an Order at work", () => {
  it("has something pending until a timer's work is done, and says when it changed", async () => {
    const { clock, leash, changes } = setup();
    const during: boolean[] = [];
    leash.ports.clock.setTimer(1_000, () => during.push(leash.pending));

    await clock.advance(1_000);

    expect([during, leash.pending, changes()]).toEqual([[true], false, 1]);
  });

  it("has a Readiness check pending until the Foreman took its result, and says when it did", async () => {
    const { runner, leash, changes } = setup();
    const during: boolean[] = [];
    await leash.ports.agentRunner.runTests(READINESS, async () => void during.push(leash.pending));

    await runner.finishTests({ outcome: "passed" });

    expect([during, leash.pending, changes()]).toEqual([[true], false, 1]);
  });

  it("runs no other tests: the merge Gate's are run for the score", async () => {
    const { runner, leash } = setup();

    await leash.ports.agentRunner.runTests({ ...READINESS, testBranch: "factory/order-1/local-tests-1" }, async () => {});

    expect([runner.testRuns, leash.pending]).toEqual([[], false]);
  });
});
