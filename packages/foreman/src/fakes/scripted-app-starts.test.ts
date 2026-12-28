import { describe, expect, it, vi } from "vitest";
import type { AppStartRequest, AppStartResult } from "../index.ts";
import { ScriptedAgentRunner } from "./index.ts";

const REQUEST: AppStartRequest = {
  orderId: "order-1",
  targetRepo: "acme/example-app",
  appBranch: "factory/readiness/order-1-1",
  image: "software-factory-sandbox:0123456789ab",
  boot: { boot: "npm start", healthCheck: "curl -fsS localhost:3000", healthCheckSeconds: 60 },
};

describe("the scripted agent runner's app starts", () => {
  it("get healthy at once by default, without holding up whoever asked", async () => {
    const runner = new ScriptedAgentRunner();
    const results: AppStartResult[] = [];
    let handled = () => {};

    // The Foreman may handle a result only after the step that asked for it.
    await runner.startApp(REQUEST, async (result) => {
      results.push(result);
      await new Promise<void>((resolve) => (handled = resolve));
    });

    await vi.waitFor(() => expect(results).toEqual([{ outcome: "healthy" }]));
    handled();
    expect(runner.appStarts.map((start) => [start.request, start.ended])).toEqual([[REQUEST, true]]);
  });

  it("wait for the test to end them, with any outcome, once it holds them", async () => {
    const runner = new ScriptedAgentRunner();
    runner.holdsAppStarts = true;
    const results: AppStartResult[] = [];
    const onResult = async (result: AppStartResult) => void results.push(result);
    for (let start = 0; start < 3; start++) await runner.startApp(REQUEST, onResult);
    await new Promise((resolve) => setImmediate(resolve));
    expect(results).toEqual([]);

    const down = { outcome: "failed", reason: "Seed failed (exit 1)", output: "no such table" } as const;
    const notStarted = { outcome: "failed", error: "Docker isn't running.", sandbox: true } as const;
    await runner.finishAppStart(down);
    await runner.finishAppStart(notStarted, 0);
    await runner.finishAppStart({ outcome: "healthy" }, 1);

    expect(results).toEqual([down, notStarted, { outcome: "healthy" }]);
    expect(() => runner.finishAppStart(down, 0)).toThrow("App start 0 already ended");
  });
});
