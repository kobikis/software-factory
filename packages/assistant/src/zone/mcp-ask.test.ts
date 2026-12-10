import type { CanUseTool, Options, PermissionResult, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMcpCall, MCP_ARGUMENTS_LIMIT as FOREMAN_ARGUMENTS_LIMIT, mcpActionOf } from "@software-factory/foreman";
import { describe, expect, it, vi } from "vitest";
import { checkMcpProposedCall, MCP_ARGUMENTS_LIMIT } from "../gateway-protocol.ts";
import type { AccessEntry, FromAssistant, OutboundAction, TaskMcpConnection } from "../protocol.ts";
import { InMemoryAccessLog } from "./access-log.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { demoConnectors } from "./connectors.ts";
import type { McpCaller } from "./mcp-gateway.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import { mcpAction } from "./outbound.ts";
import type { AssistantRuntime } from "./runtime.ts";

// MCP connections' Ask tools on the Assistant (ADR-0017): offered alongside
// the On tools, but a call to one is never made by the Assistant. canUseTool
// denies it and records a proposal (connection, tool, exact arguments), the
// model is told it went to the owner, and the Task's report carries it to the
// factory as an outbound action. Over 3,000 characters is refused, never cut.

const DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-assistant-")), "assistant");
const NOW = new Date("2026-12-10T10:00:00Z");

const SEARCH = {
  name: "search_notes",
  description: "Search the owner's notes by words.",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  switch: "on" as const,
};
const CREATE = {
  name: "create_note",
  description: "Create a note.",
  inputSchema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title"] },
  switch: "ask" as const,
};
const NOTES: TaskMcpConnection = { name: "notes", tools: [SEARCH, CREATE] };

const RESULT = { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.02, modelUsage: {} } as unknown as SDKMessage;

/** The `assistant` server the options hand Claude Code, reached as Claude Code reaches it. */
function served(options: Options) {
  const server = (options.mcpServers as unknown as Record<string, { instance: { server: { _requestHandlers: Map<string, (request: unknown, extra: unknown) => Promise<unknown>> } } }>)
    .assistant!.instance.server;
  const handler = (method: string) => server._requestHandlers.get(method)!;
  return {
    async list(): Promise<{ name: string; description?: string; inputSchema: Record<string, unknown> }[]> {
      return ((await handler("tools/list")({ method: "tools/list", params: {} }, {})) as { tools: never[] }).tools;
    },
    async call(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; content: { type: string; text: string }[] }> {
      return (await handler("tools/call")({ method: "tools/call", params: { name, arguments: args } }, {})) as never;
    },
  };
}

/** Claude on the Agent SDK, scripted: each call goes through canUseTool, then the `assistant` server if allowed. */
function claudeCalling(calls: readonly (readonly [string, Record<string, unknown>])[]) {
  const seen: { options?: Options; decisions: PermissionResult[]; results: unknown[] } = { decisions: [], results: [] };
  const runtime = new AgentSdkRuntime({
    dataDir: DATA_DIR,
    claude: { kind: "api-key", gateway: { url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" } },
    model: "claude-sonnet-5-5",
    taskBudgetUsd: 1,
    path: "/usr/bin:/bin",
    query: ({ options }) =>
      (async function* () {
        seen.options = options;
        for (const [name, args] of calls) {
          const decision = (await (options.canUseTool as CanUseTool)(name, args, { signal: new AbortController().signal, toolUseID: "t", requestId: "r" } as never))!;
          seen.decisions.push(decision);
          if (decision.behavior !== "allow") continue;
          yield { type: "assistant", message: { content: [{ type: "tool_use", id: "u", name, input: args }] } } as unknown as SDKMessage;
          seen.results.push(await served(options).call(name.replace(/^mcp__assistant__/, ""), args));
        }
        yield RESULT;
      })(),
  });
  return { runtime, seen };
}

async function task(runtime: AssistantRuntime, options: { mcp?: readonly TaskMcpConnection[]; caller?: McpCaller; text?: string } = {}) {
  const accessLog = new InMemoryAccessLog({ now: () => NOW });
  const sent: FromAssistant[] = [];
  const zone = createAssistant({
    runtime,
    memory: new InMemoryAssistantMemory(),
    connectors: demoConnectors(NOW),
    accessLog,
    ...(options.caller !== undefined && { mcp: options.caller }),
    now: () => NOW,
    send: (message) => sent.push(message),
  });
  await zone.handle({ type: "StartTask", taskId: "t1", text: options.text ?? "Note down the plan.", ...(options.mcp !== undefined && { mcp: options.mcp }) });
  const proposed = sent.flatMap((message) => (message.type === "ActionProposed" ? [message] : []));
  return { sent, proposed, logged: await accessLog.entries(), zone, accessLog };
}

const caller = () => vi.fn<McpCaller>(async () => ({ isError: false, content: [{ type: "text", text: "made" }] }));

const ARGS = { title: "Plan", body: "Ship it on Friday.\nThen rest." };
const CALL = { connection: "notes", tool: "create_note", arguments: ARGS };
const PROPOSAL: OutboundAction = {
  kind: "send",
  target: "MCP connection notes",
  summary: "Call create_note on notes",
  body: JSON.stringify(ARGS, null, 2),
  mcp: { connection: "notes", tool: "create_note", arguments: ARGS },
};

describe("MCP connections' Ask tools on the Claude runtime", () => {
  it("are offered alongside the On tools, as pinned, and the model is told a call becomes a proposal", async () => {
    const { runtime, seen } = claudeCalling([]);
    await task(runtime, { mcp: [NOTES], caller: caller() });

    const tools = await served(seen.options!).list();
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["notes__search_notes", "notes__create_note"]));
    expect(tools.find((tool) => tool.name === "notes__create_note")?.description).toBe(CREATE.description);
    expect(seen.options!.systemPrompt).toContain("mcp__assistant__notes__create_note");
    expect(seen.options!.systemPrompt).toMatch(/owner.*approv/i);
  });

  it("turn a call into a proposal with the exact arguments: denied, the model told it went to the owner, and nothing reaches the gateway", async () => {
    const reach = caller();
    const { runtime, seen } = claudeCalling([["mcp__assistant__notes__create_note", ARGS]]);

    const { proposed, logged } = await task(runtime, { mcp: [NOTES], caller: reach });

    expect(seen.decisions).toHaveLength(1);
    expect(seen.decisions[0]).toMatchObject({ behavior: "deny" });
    expect((seen.decisions[0] as { message: string }).message).toMatch(/proposed.*owner.*won't run now/i);
    expect(reach).not.toHaveBeenCalled();
    expect(proposed).toEqual([{ type: "ActionProposed", taskId: "t1", actionId: "t1:action:1", action: PROPOSAL }]);
    // Nothing was called, so nothing is in activity yet.
    expect(logged).toEqual([]);
  });

  it("still lets the On tools run beside them", async () => {
    const reach = caller();
    const { runtime, seen } = claudeCalling([
      ["mcp__assistant__notes__search_notes", { query: "plan" }],
      ["mcp__assistant__notes__create_note", ARGS],
    ]);

    await task(runtime, { mcp: [NOTES], caller: reach });

    expect(seen.decisions.map((decision) => decision.behavior)).toEqual(["allow", "deny"]);
    expect(reach.mock.calls).toEqual([["notes", "search_notes", { query: "plan" }]]);
  });

  it("refuse arguments over 3,000 characters as JSON when proposed, telling the model why, and cut nothing", async () => {
    const long = { title: "Plan", body: "x".repeat(3000) };
    const { runtime, seen } = claudeCalling([["mcp__assistant__notes__create_note", long]]);

    const { proposed } = await task(runtime, { mcp: [NOTES], caller: caller() });

    expect(seen.decisions[0]).toMatchObject({ behavior: "deny" });
    expect((seen.decisions[0] as { message: string }).message).toMatch(/3,000/);
    expect(proposed).toEqual([]);
  });

  it("are never called by the Assistant, even if its server is asked directly", async () => {
    const reach = caller();
    const { runtime, seen } = claudeCalling([]);
    await task(runtime, { mcp: [NOTES], caller: reach });

    const answer = await served(seen.options!).call("notes__create_note", ARGS);

    expect(reach).not.toHaveBeenCalled();
    expect(answer.isError).toBe(true);
  });

  it("number their proposals before the answer's own outbound actions", async () => {
    const runtime: AssistantRuntime = {
      async research(_text, _cost, lookups) {
        lookups!.proposeMcp!("notes", "create_note", ARGS);
        return 'Proposed.<outbound-action>{"kind":"send","target":"bob@example.com","summary":"Tell Bob","body":"Hi"}</outbound-action>';
      },
    };
    const { proposed } = await task(runtime, { mcp: [NOTES] });

    expect(proposed.map((message) => [message.actionId, message.action.summary])).toEqual([
      ["t1:action:1", "Call create_note on notes"],
      ["t1:action:2", "Tell Bob"],
    ]);
  });

  it("propose only a tool the Task was given at Ask", async () => {
    const runtime: AssistantRuntime = {
      async research(_text, _cost, lookups) {
        return [
          lookups!.proposeMcp!("notes", "search_notes", { query: "x" }),
          lookups!.proposeMcp!("notes", "delete_note", { id: 1 }),
          lookups!.proposeMcp!("tasks", "create_note", ARGS),
        ].join("\n");
      },
    };
    const { proposed, sent } = await task(runtime, { mcp: [NOTES] });

    expect(proposed).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "Answered" });
  });

  it("are proposed on the canned runtime on cue", async () => {
    const reach = caller();
    const { proposed, sent } = await task(new CannedResearchRuntime(), { mcp: [NOTES], caller: reach, text: `call mcp notes create_note: ${JSON.stringify(ARGS)}` });

    expect(reach).not.toHaveBeenCalled();
    expect(proposed.map((message) => message.action)).toEqual([PROPOSAL]);
    expect(sent.at(-1)).toMatchObject({ type: "Answered", result: expect.stringMatching(/proposed/i) });
  });
});

describe("an approved Ask call, as the Assistant records it", () => {
  it("writes one activity entry for the Task, with the arguments and whether it worked, never the result", async () => {
    const { zone, accessLog } = await task(new CannedResearchRuntime(), { mcp: [NOTES] });

    await zone.handle({ type: "RecordApprovedMcpCall", taskId: "t1", call: { connection: "notes", tool: "create_note", arguments: ARGS }, outcome: "succeeded" });
    await zone.handle({ type: "RecordApprovedMcpCall", taskId: "t1", call: { connection: "notes", tool: "create_note", arguments: { title: "x" } }, outcome: "failed" });

    expect(await accessLog.entries()).toEqual<AccessEntry[]>([
      {
        at: NOW.toISOString(),
        source: "task",
        sourceId: "t1",
        tool: "mcp_call",
        query: '{"title":"x"}',
        results: 0,
        outcome: "failed",
        mcp: { connection: "notes", tool: "create_note", approved: true },
      },
      {
        at: NOW.toISOString(),
        source: "task",
        sourceId: "t1",
        tool: "mcp_call",
        query: JSON.stringify(ARGS),
        results: 1,
        mcp: { connection: "notes", tool: "create_note", approved: true },
      },
    ]);
  });
});

describe("a proposed call, as each side checks and shows it", () => {
  it("is the same on the Assistant's side (and the gateway's) as on the factory's: twins held equal", () => {
    expect(MCP_ARGUMENTS_LIMIT).toBe(FOREMAN_ARGUMENTS_LIMIT);
    expect(mcpAction(CALL)).toEqual(mcpActionOf(CALL));
    for (const call of [
      CALL,
      { ...CALL, arguments: { body: "x".repeat(2988) } },
      { ...CALL, arguments: { body: "x".repeat(2989) } },
      { ...CALL, arguments: [] },
      { ...CALL, connection: "Notes" },
      { ...CALL, connection: "a-very-long-connection" },
      { ...CALL, tool: "two words" },
      { ...CALL, tool: "t".repeat(129) },
    ]) {
      expect(checkMcpProposedCall(call)).toEqual(checkMcpCall(call));
    }
  });
});
