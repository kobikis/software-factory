import type { AssistantReport } from "@software-factory/foreman";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessAssistant } from "./process-assistant.ts";

const started: ProcessAssistant[] = [];
afterEach(() => {
  for (const assistant of started.splice(0)) assistant.stop();
});

function assistant() {
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-approvals-"))), "assistant");
  const instance = new ProcessAssistant({ dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
  started.push(instance);
  return instance;
}

async function runTask(instance: ProcessAssistant, text: string): Promise<AssistantReport[]> {
  const reports: AssistantReport[] = [];
  await instance.startTask({ taskId: "t1", text }, async (report) => void reports.push(report));
  await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"));
  return reports;
}

describe("the Assistant's process and the owner's approvals", () => {
  it("reports an Order suggestion as a proposal and starts nothing", async () => {
    const reports = await runTask(assistant(), "suggest an Order: Fix the CSV export crash repo:kobikis/example-app");

    expect(reports).toContainEqual({
      type: "OrderSuggested",
      taskId: "t1",
      suggestionId: "t1:suggestion:1",
      suggestion: { request: "Fix the CSV export crash", targetRepo: "kobikis/example-app", reason: "You asked the canned Assistant to suggest it." },
    });
  });

  it("proposes an action, and carries it out only when the owner approves it", async () => {
    const instance = assistant();
    const reports = await runTask(instance, "send dana@example.com: Friday at 10 works.");
    expect(reports).toContainEqual({
      type: "ActionProposed",
      taskId: "t1",
      actionId: "t1:action:1",
      action: { kind: "send", target: "dana@example.com", summary: "Send a message to dana@example.com", body: "Friday at 10 works." },
    });

    const outcome = await instance.decideAction({ actionId: "t1:action:1", approved: true });

    expect(outcome).toEqual({
      performed: true,
      detail: 'Canned: the canned Assistant would send "Send a message to dana@example.com" (dana@example.com) now.',
    });
    expect(await instance.decideAction({ actionId: "t1:action:1", approved: true })).toEqual({
      performed: false,
      detail: "The Assistant has no such action waiting.",
    });
  });

  it("drops a rejected action", async () => {
    const instance = assistant();
    await runTask(instance, "send dana@example.com: Friday at 10 works.");

    expect(await instance.decideAction({ actionId: "t1:action:1", approved: false })).toEqual({ performed: false, detail: "Rejected by the owner." });
  });

  it("doesn't start the process just to decide on an action it can no longer hold", async () => {
    const instance = assistant();

    expect(await instance.decideAction({ actionId: "t1:action:1", approved: true })).toEqual({
      performed: false,
      detail: "The Assistant restarted since it proposed this, so it no longer holds the action.",
    });
    expect(instance.processInfo()).toBeUndefined();
  });
});
