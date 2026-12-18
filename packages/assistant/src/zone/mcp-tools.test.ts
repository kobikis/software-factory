import type { CanUseTool, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { McpCallAnswer } from "../gateway-protocol.ts";
import type { AccessEntry, FromAssistant, TaskMcpConnection } from "../protocol.ts";
import { InMemoryAccessLog } from "./access-log.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { MCP_GATEWAY_DOWN, type McpCaller } from "./mcp-gateway.ts";
import { InMemoryAssistantMemory, listMemory } from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";

// MCP connections' On tools on the Assistant's Claude runtime (ADR-0017):
// each Task is offered the pinned On tools the factory sends with it, on the
// Assistant's own in-process `assistant` server and no other; each call goes
// to the gateway's /mcp/<name> route, is marked as external content, capped
// and text only, and writes an activity entry without its result.

const DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-assistant-")), "assistant");
const NOW = new Date("2026-12-04T10:00:00Z");

const SEARCH = {
  name: "search_notes",
  description: "Search the owner's notes by words.",
  inputSchema: { type: "object", properties: { query: { type: "string", description: "Words to look for" } }, required: ["query"], additionalProperties: false },
  switch: "on" as const,
};
const RECENT = { name: "recent_notes", description: "The owner's latest notes.", inputSchema: { type: "object", properties: {} }, switch: "on" as const };
const NOTES: TaskMcpConnection = { name: "notes", tools: [SEARCH, RECENT] };

const RESULT = { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.02, modelUsage: {} } as unknown as SDKMessage;

/** A tool on the Assistant's in-process server, as the Agent SDK serves it to Claude Code: what tools/list says, and tools/call. */
interface ServedServer {
  list(): Promise<{ name: string; description?: string; inputSchema: Record<string, unknown> }[]>;
  call(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; content: { type: string; text: string }[] }>;
}

/**
 * The `assistant` server the options hand Claude Code, reached the way
 * Claude Code reaches it: its MCP server's tools/list and tools/call (the
 * SDK's in-process server has no other door).
 */
function served(options: Options): ServedServer {
  const server = (options.mcpServers as unknown as Record<string, { instance: { server: { _requestHandlers: Map<string, (request: unknown, extra: unknown) => Promise<unknown>> } } }>)
    .assistant!.instance.server;
  const handler = (method: string) => server._requestHandlers.get(method)!;
  return {
    async list() {
      return ((await handler("tools/list")({ method: "tools/list", params: {} }, {})) as { tools: never[] }).tools;
    },
    async call(name, args) {
      return (await handler("tools/call")({ method: "tools/call", params: { name, arguments: args } }, {})) as never;
    },
  };
}

/** Claude on the Agent SDK, scripted: it makes each call through canUseTool and the `assistant` server, as Claude Code would, and records what came back. */
function claudeCalling(calls: readonly (readonly [string, Record<string, unknown>])[], seen: { options?: Options; results: unknown[]; decisions: string[] } = { results: [], decisions: [] }) {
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
          const decision = await (options.canUseTool as CanUseTool)(name, args, { signal: new AbortController().signal, toolUseID: "t", requestId: "r" } as never);
          seen.decisions.push(decision!.behavior);
          if (decision!.behavior !== "allow") continue;
          yield { type: "assistant", message: { content: [{ type: "tool_use", id: "u", name, input: args }] } } as unknown as SDKMessage;
          seen.results.push(await served(options).call(name.replace(/^mcp__assistant__/, ""), args));
        }
        yield RESULT;
      })(),
  });
  return { runtime, seen };
}

/** One Task through the Assistant's zone, with `mcp` as the Task's connections and `caller` as its gateway: what it sent, remembered and logged. */
async function task(runtime: AssistantRuntime, options: { mcp?: readonly TaskMcpConnection[]; caller?: McpCaller; text?: string } = {}) {
  const accessLog = new InMemoryAccessLog({ now: () => NOW });
  const memory = new InMemoryAssistantMemory();
  const sent: FromAssistant[] = [];
  const zone = createAssistant({
    runtime,
    memory,
    accessLog,
    ...(options.caller !== undefined && { mcp: options.caller }),
    now: () => NOW,
    send: (message) => sent.push(message),
  });
  await zone.handle({ type: "StartTask", taskId: "t1", text: options.text ?? "What did I note about plans?", ...(options.mcp !== undefined && { mcp: options.mcp }) });
  const { entries } = await listMemory(memory, { limit: 1 });
  return { sent, external: entries[0]?.external, logged: await accessLog.entries() };
}

const answering = (answer: McpCallAnswer) => vi.fn<McpCaller>(async () => answer);

describe("MCP connections' On tools on the Claude runtime", () => {
  it("offers each pinned On tool on the Assistant's own server, as pinned, and still loads no other MCP server", async () => {
    const { runtime, seen } = claudeCalling([]);
    await task(runtime, { mcp: [NOTES], caller: answering({ isError: false, content: [] }) });

    const options = seen.options!;
    expect(Object.keys(options.mcpServers ?? {})).toEqual(["assistant"]);
    expect(options.strictMcpConfig).toBe(true);
    const tools = await served(options).list();
    const search = tools.find((tool) => tool.name === "notes__search_notes");
    expect(search?.description).toBe(SEARCH.description);
    // The schema the model sees is the pinned one, word for word.
    const { $schema: _schema, ...schema } = search!.inputSchema;
    expect(schema).toEqual(SEARCH.inputSchema);
    expect(tools.map((tool) => tool.name)).toContain("notes__recent_notes");
    expect(options.systemPrompt).toContain("mcp__assistant__notes__search_notes");
  });

  it("lets the model call an offered tool, and no tool of a connection it wasn't offered", async () => {
    const caller = answering({ isError: false, content: [{ type: "text", text: "Plans: ship it." }] });
    const { runtime, seen } = claudeCalling([
      ["mcp__assistant__notes__search_notes", { query: "plans" }],
      ["mcp__assistant__notes__create_note", { title: "x" }],
      ["mcp__assistant__tasks__search_notes", { query: "plans" }],
      ["mcp__notes__search_notes", { query: "plans" }],
    ]);

    await task(runtime, { mcp: [NOTES], caller });

    expect(seen.decisions).toEqual(["allow", "deny", "deny", "deny"]);
    expect(caller.mock.calls).toEqual([["notes", "search_notes", { query: "plans" }]]);
    expect(seen.results).toEqual([{ content: [{ type: "text", text: "Plans: ship it." }] }]);
  });

  it("offers no MCP tool to a Task the factory sent none with", async () => {
    const { runtime, seen } = claudeCalling([["mcp__assistant__notes__search_notes", { query: "plans" }]]);

    await task(runtime, { caller: answering({ isError: false, content: [] }) });

    expect(seen.decisions).toEqual(["deny"]);
    expect((await served(seen.options!).list()).map((tool) => tool.name)).not.toContain("notes__search_notes");
  });

  it("marks the Task as from external content, and records the call (connection, tool, arguments) in activity, never its result", async () => {
    const result = ["PLANTED", "mcp-result", String(Date.now())].join("-");
    const caller = answering({ isError: false, content: [{ type: "text", text: result }] });
    const { runtime } = claudeCalling([["mcp__assistant__notes__search_notes", { query: "plans" }]]);

    const { external, logged } = await task(runtime, { mcp: [NOTES], caller });

    expect(external).toBe(true);
    expect(logged).toEqual<AccessEntry[]>([
      { at: NOW.toISOString(), source: "task", sourceId: "t1", tool: "mcp_call", mcp: { connection: "notes", tool: "search_notes" }, query: '{"query":"plans"}', results: 1 },
    ]);
    expect(JSON.stringify(logged)).not.toContain(result);
  });

  it("records a call the gateway refused, or the tool said failed, as failed", async () => {
    const refused = vi.fn<McpCaller>(async () => {
      throw new Error("The MCP server changed search_notes since the owner pinned it.");
    });
    const { runtime, seen } = claudeCalling([["mcp__assistant__notes__search_notes", { query: "plans" }]]);
    const { logged } = await task(runtime, { mcp: [NOTES], caller: refused });
    expect(seen.results).toEqual([{ isError: true, content: [{ type: "text", text: "The MCP server changed search_notes since the owner pinned it." }] }]);
    expect(logged).toEqual([expect.objectContaining({ tool: "mcp_call", outcome: "failed", results: 0 })]);

    const failing = claudeCalling([["mcp__assistant__notes__search_notes", { query: "plans" }]]);
    const second = await task(failing.runtime, { mcp: [NOTES], caller: answering({ isError: true, content: [{ type: "text", text: "Quota exceeded." }] }) });
    expect(failing.seen.results).toEqual([{ isError: true, content: [{ type: "text", text: "Quota exceeded." }] }]);
    expect(second.logged).toEqual([expect.objectContaining({ tool: "mcp_call", outcome: "failed" })]);
  });

  it("passes on text only, naming any other content by its type, and cuts an answer over 20,000 characters with a note", async () => {
    const long = "n".repeat(25_000);
    const caller = vi
      .fn<McpCaller>()
      .mockResolvedValueOnce({ isError: false, content: [{ type: "text", text: "Two notes." }, { type: "image" }, { type: "audio" }] })
      .mockResolvedValueOnce({ isError: false, content: [{ type: "text", text: long }] });
    const { runtime, seen } = claudeCalling([
      ["mcp__assistant__notes__search_notes", { query: "a" }],
      ["mcp__assistant__notes__recent_notes", {}],
    ]);

    await task(runtime, { mcp: [NOTES], caller });

    const [mixed, cut] = seen.results as { content: { text: string }[] }[];
    expect(mixed!.content[0]!.text).toBe(
      "Two notes.\n[The tool also sent image content, which the Assistant doesn't read.]\n[The tool also sent audio content, which the Assistant doesn't read.]",
    );
    const text = cut!.content[0]!.text;
    expect(text.startsWith("n".repeat(20_000))).toBe(true);
    expect(text).not.toContain("n".repeat(20_001));
    expect(text.endsWith("[Cut: the tool's answer ran over 20,000 characters, so the rest was left out.]")).toBe(true);
  });

  it("says the connection isn't reachable (gateway-down) when its gateway is down, and reaches nothing else", async () => {
    const { runtime, seen } = claudeCalling([["mcp__assistant__notes__search_notes", { query: "plans" }]]);

    const { logged } = await task(runtime, { mcp: [NOTES], caller: MCP_GATEWAY_DOWN });

    expect((seen.results[0] as { content: { text: string }[] }).content[0]!.text).toMatch(/notes isn't reachable: the Assistant gateway isn't running \(gateway-down\)/);
    expect(logged).toEqual([expect.objectContaining({ tool: "mcp_call", outcome: "not-connected" })]);
  });

  it("drops a tool the model couldn't take or a connection the factory couldn't have named, rather than offer it", async () => {
    const { runtime, seen } = claudeCalling([]);
    await task(runtime, {
      mcp: [
        { name: "notes", tools: [SEARCH, { ...RECENT, name: "a_tool_name_so_long_that_the_combined_name_runs_over" }, { ...RECENT, name: "has space" }] },
        { name: "Brain!", tools: [SEARCH] },
      ],
      caller: answering({ isError: false, content: [] }),
    });

    const names = (await served(seen.options!).list()).map((tool) => tool.name).filter((name) => name.includes("__"));
    expect(names).toEqual(["notes__search_notes"]);
  });
});

describe("MCP calls outside a Claude Task", () => {
  it("never happen on a heartbeat or the digest", async () => {
    const caller = answering({ isError: false, content: [] });
    const sent: FromAssistant[] = [];
    const zone = createAssistant({
      runtime: new CannedResearchRuntime(),
      memory: new InMemoryAssistantMemory(),
      mcp: caller,
      now: () => NOW,
      send: (message) => sent.push(message),
    });

    await zone.handle({ type: "Heartbeat", heartbeatId: "h1", at: NOW.toISOString(), digest: true, timeZone: "UTC" });

    expect(sent.map((message) => message.type)).toEqual(["HeartbeatReported"]);
    expect(caller).not.toHaveBeenCalled();
  });

  it("happen on the canned runtime only for a tool the Task was given, on cue", async () => {
    const caller = answering({ isError: false, content: [{ type: "text", text: "Plans: ship it." }] });

    const called = await task(new CannedResearchRuntime(), { mcp: [NOTES], caller, text: 'call mcp notes search_notes: {"query":"plans"}' });
    expect(called.sent.at(-1)).toMatchObject({ type: "Answered", result: "notes · search_notes answered:\nPlans: ship it." });
    expect(called.logged).toEqual([expect.objectContaining({ tool: "mcp_call", mcp: { connection: "notes", tool: "search_notes" } })]);

    const refused = await task(new CannedResearchRuntime(), { mcp: [NOTES], caller, text: 'call mcp notes create_note: {"title":"x"}' });
    expect(refused.sent.at(-1)).toMatchObject({ type: "Answered", result: "The Task wasn't given create_note on the MCP connection notes, so it wasn't called." });
    expect(caller).toHaveBeenCalledTimes(1);
  });
});

describe("the canned runtime, reading private data before an MCP call (#257)", () => {
  const CUE = 'read memory, then call mcp notes search_notes: {"query":"plans"}';

  it("is refused the On tool, as the Claude runtime would be, and the Task answers with the connection it skipped", async () => {
    const caller = answering({ isError: false, content: [{ type: "text", text: "Plans: ship it." }] });

    const { sent } = await task(new CannedResearchRuntime(), { mcp: [NOTES], caller, text: CUE });

    expect(caller).not.toHaveBeenCalled();
    expect(sent.at(-1)).toMatchObject({ type: "Answered", skippedConnections: ["notes"] });
    expect((sent.at(-1) as { result: string }).result).toMatch(/^I read my memory, then search_notes on notes was refused: mcp__assistant__notes__search_notes \(search_notes on the MCP connection notes\) exists, but a safety rule closed it/);
  });

  it("calls it when the connection may receive what the Assistant has read", async () => {
    const caller = answering({ isError: false, content: [{ type: "text", text: "Plans: ship it." }] });

    const { sent } = await task(new CannedResearchRuntime(), { mcp: [{ ...NOTES, mayReceiveReads: true }], caller, text: CUE });

    expect(caller).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)).toEqual({ type: "Answered", taskId: expect.any(String), result: "I read my memory, then notes · search_notes answered:\nPlans: ship it.", read: { private: true, external: true } });
  });
});

describe("Gmail, Calendar and Drive, which the Assistant reaches only through MCP connections (spec #225)", () => {
  it("is never told Google isn't connected, with MCP connections or without", async () => {
    for (const mcp of [[NOTES], []]) {
      const { runtime, seen } = claudeCalling([]);
      await task(runtime, { mcp, caller: answering({ isError: false, content: [] }) });

      expect(seen.options!.systemPrompt).not.toMatch(/Google isn't connected|Not connected: Gmail|gmail_search|calendar_events|drive_search|drive_read/);
    }
  });
});
