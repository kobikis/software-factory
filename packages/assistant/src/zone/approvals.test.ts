import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FromAssistant, OutboundAction } from "../protocol.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import type { ActionPerformer } from "./outbound.ts";
import type { AssistantRuntime } from "./runtime.ts";

const REPLY: OutboundAction = {
  kind: "send",
  target: "dana@example.com",
  summary: "Reply to Dana about Friday's demo",
  body: "Hi Dana, Friday at 10 works. Kobi",
};

/** A runtime that answers with whatever the test scripts, as the model would. */
function runtimeAnswering(answer: string): AssistantRuntime {
  return {
    async research() {
      return answer;
    },
  };
}

/** A connector that records what it was asked to carry out. */
function recordingPerformer(): ActionPerformer & { performed: OutboundAction[] } {
  const performed: OutboundAction[] = [];
  return {
    performed,
    async perform(action) {
      performed.push(action);
      return `Sent to ${action.target}.`;
    },
  };
}

function assistant(answer: string, performer = recordingPerformer()) {
  const sent: FromAssistant[] = [];
  const zone = createAssistant({
    runtime: runtimeAnswering(answer),
    memory: new InMemoryAssistantMemory(),
    now: () => new Date("2026-12-04T10:00:00Z"),
    send: (message) => sent.push(message),
    performer,
  });
  return { zone, sent, performer };
}

const block = (tag: string, value: unknown) => `<${tag}>${JSON.stringify(value)}</${tag}>`;

describe("the Assistant's outbound actions (ADR-0004)", () => {
  it("proposes an action for the owner's approval instead of carrying it out", async () => {
    const { zone, sent, performer } = assistant(`Drafted a reply for you.\n${block("outbound-action", REPLY)}`);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Reply to Dana" });

    expect(sent).toEqual([
      { type: "ActionProposed", taskId: "t1", actionId: "t1:action:1", action: REPLY },
      { type: "Answered", taskId: "t1", result: "Drafted a reply for you." },
    ]);
    expect(performer.performed).toEqual([]);
  });

  it("carries out an action once the owner approves it, and says what came of it", async () => {
    const { zone, sent, performer } = assistant(block("outbound-action", REPLY));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "Reply to Dana" });

    await zone.handle({ type: "DecideAction", actionId: "t1:action:1", approved: true });

    expect(performer.performed).toEqual([REPLY]);
    expect(sent.at(-1)).toEqual({ type: "ActionSettled", actionId: "t1:action:1", performed: true, detail: "Sent to dana@example.com." });
  });

  it("drops an action the owner rejects, and never carries it out later", async () => {
    const { zone, sent, performer } = assistant(block("outbound-action", REPLY));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "Reply to Dana" });

    await zone.handle({ type: "DecideAction", actionId: "t1:action:1", approved: false });
    await zone.handle({ type: "DecideAction", actionId: "t1:action:1", approved: true });

    expect(performer.performed).toEqual([]);
    expect(sent.slice(-2)).toEqual([
      { type: "ActionSettled", actionId: "t1:action:1", performed: false, detail: "Rejected by the owner." },
      { type: "ActionSettled", actionId: "t1:action:1", performed: false, detail: "The Assistant has no such action waiting." },
    ]);
  });

  it("carries out an approved action once only", async () => {
    const { zone, performer } = assistant(block("outbound-action", REPLY));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "Reply to Dana" });

    await zone.handle({ type: "DecideAction", actionId: "t1:action:1", approved: true });
    await zone.handle({ type: "DecideAction", actionId: "t1:action:1", approved: true });

    expect(performer.performed).toEqual([REPLY]);
  });

  it("says why an approved action couldn't be carried out", async () => {
    const { zone, sent } = assistant(block("outbound-action", REPLY), {
      async perform() {
        throw new Error("Gmail is read-only.");
      },
    } as unknown as ActionPerformer & { performed: OutboundAction[] });
    await zone.handle({ type: "StartTask", taskId: "t1", text: "Reply to Dana" });

    await zone.handle({ type: "DecideAction", actionId: "t1:action:1", approved: true });

    expect(sent.at(-1)).toEqual({ type: "ActionSettled", actionId: "t1:action:1", performed: false, detail: "Gmail is read-only." });
  });

  it("refuses to carry out an action it never proposed", async () => {
    const { zone, sent, performer } = assistant("Nothing to do.");

    await zone.handle({ type: "DecideAction", actionId: "made-up", approved: true });

    expect(performer.performed).toEqual([]);
    expect(sent).toEqual([{ type: "ActionSettled", actionId: "made-up", performed: false, detail: "The Assistant has no such action waiting." }]);
  });
});

describe("the real Assistant's instructions", () => {
  it("tells the model to propose actions and Orders instead of taking them", async () => {
    const calls: Options[] = [];
    const runtime = new AgentSdkRuntime({
      dataDir: join(mkdtempSync(join(tmpdir(), "sf-assistant-")), "assistant"),
      claude: { kind: "api-key", gateway: { url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" } },
      model: "claude-sonnet-5-5",
      taskBudgetUsd: 1,
      path: "/usr/bin:/bin",
      query: ({ options }) => {
        calls.push(options);
        return (async function* () {
          yield { type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0, modelUsage: {} } as unknown as SDKMessage;
        })();
      },
    });

    await runtime.research("Reply to Dana", () => {});

    expect(calls[0]!.systemPrompt).toContain("<outbound-action>");
    expect(calls[0]!.systemPrompt).toContain("<order-suggestion>");
  });
});

describe("the Assistant's Order suggestions (ADR-0004)", () => {
  it("only suggests an Order, as a proposal for the owner", async () => {
    const suggestion = {
      request: "Fix the crash when a CSV export has no rows",
      targetRepo: "kobikis/example-app",
      reason: "A customer emailed a bug report.",
    };
    const { zone, sent } = assistant(`A customer reports a crash.\n${block("order-suggestion", suggestion)}`);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Anything urgent in my email?" });

    expect(sent).toEqual([
      { type: "OrderSuggested", taskId: "t1", suggestionId: "t1:suggestion:1", suggestion },
      { type: "Answered", taskId: "t1", result: "A customer reports a crash." },
    ]);
  });

  it("suggests one Order on several Target Repos when the model names them", async () => {
    const repos = ["kobikis/turncall-builder-api", "kobikis/turncall-builder-web"] as const;
    const { zone, sent } = assistant(`Both sides need it.\n${block("order-suggestion", { request: "Add a CSV export", targetRepos: repos, reason: "An email." })}`);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Anything urgent in my email?" });

    expect(sent[0]).toEqual({
      type: "OrderSuggested",
      taskId: "t1",
      suggestionId: "t1:suggestion:1",
      suggestion: { request: "Add a CSV export", targetRepo: repos[0], targetRepos: repos, reason: "An email." },
    });
  });

  it("drops proposals it can't read, and keeps the answer", async () => {
    const { zone, sent } = assistant(
      [
        "Here you go.",
        "<order-suggestion>not json</order-suggestion>",
        block("order-suggestion", { request: "" }),
        block("outbound-action", { kind: "delete", target: "x", summary: "y", body: "z" }),
      ].join("\n"),
    );

    await zone.handle({ type: "StartTask", taskId: "t1", text: "hi" });

    expect(sent).toEqual([{ type: "Answered", taskId: "t1", result: "Here you go." }]);
  });
});
