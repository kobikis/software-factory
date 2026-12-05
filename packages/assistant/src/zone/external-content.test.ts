import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FromAssistant } from "../protocol.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { demoConnectors, InMemoryConnectors } from "./connectors.ts";
import { InMemoryAssistantMemory, listMemory } from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";
import { assistantTools } from "./tools.ts";

const DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-assistant-")), "assistant");

const RESULT = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Done.",
  total_cost_usd: 0.02,
  modelUsage: {},
} as unknown as SDKMessage;

/** The model asking for a tool, as the Agent SDK streams it. */
function toolUse(name: string): SDKMessage {
  return {
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: "Let me look." }, { type: "tool_use", id: `use-${name}`, name, input: {} }] },
    parent_tool_use_id: null,
  } as unknown as SDKMessage;
}

/** Claude on the Agent SDK, replaying a model that uses these tools. */
function claudeUsing(...tools: string[]): AssistantRuntime {
  return new AgentSdkRuntime({
    dataDir: DATA_DIR,
    claude: { kind: "api-key", gateway: { url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" } },
    model: "claude-sonnet-5-5",
    taskBudgetUsd: 1,
    path: "/usr/bin:/bin",
    tools: assistantTools({ connectors: new InMemoryConnectors(), memory: new InMemoryAssistantMemory(), web: async (url) => ({ url, status: 200, text: "", truncated: false }) }),
    query: (_params: { prompt: string; options: Options }) =>
      (async function* () {
        yield* tools.map(toolUse);
        yield RESULT;
      })(),
  });
}

/** Whether what the Assistant remembers of one Task is marked as from external content. */
async function markedExternal(runtime: AssistantRuntime, text = "What's new?"): Promise<boolean> {
  const memory = new InMemoryAssistantMemory();
  const sent: FromAssistant[] = [];
  const zone = createAssistant({ runtime, memory, now: () => new Date("2026-12-04T10:00:00Z"), send: (message) => sent.push(message) });
  await zone.handle({ type: "StartTask", taskId: "t1", text });
  const { entries } = await listMemory(memory, { limit: 1 });
  if (entries.length !== 1) throw new Error(`Nothing remembered: ${JSON.stringify(sent)}`);
  return entries[0]!.external;
}

describe("the 'from external content' mark", () => {
  it.each(["mcp__assistant__web_fetch", "mcp__assistant__gmail_search", "mcp__assistant__calendar_events", "mcp__assistant__drive_search", "mcp__assistant__drive_read", "WebSearch"])(
    "is set when a Task on Claude used %s before it was remembered",
    async (tool) => {
      expect(await markedExternal(claudeUsing("mcp__assistant__memory_recall", tool))).toBe(true);
    },
  );

  it("isn't set when a Task on Claude only recalled its own memory, or used no tool", async () => {
    expect(await markedExternal(claudeUsing("mcp__assistant__memory_recall"))).toBe(false);
    expect(await markedExternal(claudeUsing())).toBe(false);
  });

  it("isn't set for a tool the Assistant may not use, which reads nothing", async () => {
    expect(await markedExternal(claudeUsing("WebFetch", "Bash"))).toBe(false);
  });

  it("is set when the canned Assistant looks up mail, the calendar or Drive, and not otherwise", async () => {
    const canned = new CannedResearchRuntime({ connectors: demoConnectors(new Date("2026-12-04T10:00:00Z")), now: () => new Date("2026-12-04T10:00:00Z") });
    expect(await markedExternal(canned, "look up mail: invoice")).toBe(true);
    expect(await markedExternal(canned, "look up calendar")).toBe(true);
    expect(await markedExternal(canned, "look up drive: plan")).toBe(true);
    expect(await markedExternal(canned, "TOML parsers")).toBe(false);
  });
});
