import type { RunEvent, RunHandle, RunRequest } from "@software-factory/foreman";
import { cannedCost, FakeClock, ScriptedAgentRunner, ScriptedSupervisor } from "@software-factory/foreman/fakes";
import { describe, expect, it } from "vitest";
import { orderLeash } from "./order-leash.ts";

const REQUEST: RunRequest = { role: "backend", prompt: "Work", orderId: "order-1", image: "image" };

function setup() {
  const runner = Object.assign(new ScriptedAgentRunner(), { whenIdle: async () => {} });
  const clock = new FakeClock();
  let changes = 0;
  const leash = orderLeash({ runner, supervisor: new ScriptedSupervisor(), clock }, () => void (changes += 1));
  const heard: string[] = [];
  const onEvent = async (event: RunEvent) => void heard.push(event.type);
  return { runner, clock, leash, heard, onEvent, changes: () => changes };
}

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
    expect([...leash.unreported]).toEqual(["run-1"]);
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

  it("refuses an assessment, which would spend", async () => {
    const { leash } = setup();
    await leash.letGo();

    await expect(leash.ports.supervisor.assess({ runId: "run-1", orderId: "order-1", model: "m", instructions: "", observation: "{}" })).rejects.toThrow(/over/);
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

  it("knows a Run's Cost is unreported when the runner says so, and not when it never started", async () => {
    const { runner, leash, onEvent } = setup();
    for (let run = 0; run < 3; run += 1) await leash.ports.agentRunner.startRun(REQUEST, onEvent);

    await runner.failAs("run-1", { reason: "The sandbox died", costUnknown: true });
    await runner.failSandbox("run-2", "No space left");
    await runner.reportCost("run-3", cannedCost(1));
    await leash.ports.agentRunner.stopRun("run-3");

    expect([...leash.unreported]).toEqual(["run-1"]);
    expect(leash.failures.get("run-2")).toEqual({ reason: "No space left", sandbox: true });
  });
});
