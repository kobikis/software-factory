import type { CanUseTool, Options, PermissionResult, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseToAssistant, type TaskMcpConnection } from "../protocol.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";
import { createAssistant } from "./assistant.ts";
import { NotConnectedError, type Connectors } from "./connectors.ts";
import type { GitHubConnector } from "./github-connector.ts";
import type { GitHubNotificationsConnector } from "./github-notifications.ts";
import type { McpCaller } from "./mcp-gateway.ts";
import { InMemoryAssistantMemory } from "./memory.ts";

// An MCP connection's On tools close after a private read (ADR-0017, as the
// local model's web_fetch does, ADR-0013): unless the owner said the
// connection may receive what the Assistant has read, once a Task has had a
// successful result from Gmail, Calendar, Drive, GitHub, its memory or
// another MCP connection, canUseTool denies that connection's On tools for
// the rest of the Task, with a reason the model reads. A connection's own
// answers don't close it; a failed or not-connected lookup doesn't count.

const DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-assistant-")), "assistant");
const NOW = new Date("2026-12-10T10:00:00Z");

const SEARCH = { name: "search_notes", description: "Search the owner's notes.", inputSchema: { type: "object", properties: { query: { type: "string" } } }, switch: "on" as const };
const LOOKUP = { name: "lookup_ticket", description: "Look up a ticket.", inputSchema: { type: "object", properties: { id: { type: "string" } } }, switch: "on" as const };
const NOTES: TaskMcpConnection = { name: "notes", tools: [SEARCH] };
const TRUSTED_NOTES: TaskMcpConnection = { name: "notes", mayReceiveReads: true, tools: [SEARCH] };
const TICKETS: TaskMcpConnection = { name: "tickets", tools: [LOOKUP] };
/** Tickets, which may receive what the Assistant has read, so notes' answer never closes it. */
const OPEN_TICKETS: TaskMcpConnection = { ...TICKETS, mayReceiveReads: true };

const NOTES_CALL = ["mcp__assistant__notes__search_notes", { query: "plans" }] as const;

const RESULT = { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.02, modelUsage: {} } as unknown as SDKMessage;

type Call = readonly [string, Record<string, unknown>];

/** Claude on the Agent SDK, scripted: each call goes through canUseTool and, when allowed, the `assistant` server, one after another. */
function claudeCalling(calls: readonly Call[]) {
  const decisions: PermissionResult[] = [];
  const seen: { options?: Options } = {};
  const runtime = new AgentSdkRuntime({
    dataDir: DATA_DIR,
    claude: { kind: "api-key", gateway: { url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" } },
    model: "claude-sonnet-5-5",
    taskBudgetUsd: 1,
    path: "/usr/bin:/bin",
    connectors: "connected",
    query: ({ options }) =>
      (async function* () {
        seen.options = options;
        for (const [name, args] of calls) {
          const decision = (await (options.canUseTool as CanUseTool)(name, args, { signal: new AbortController().signal, toolUseID: "t", requestId: "r" } as never))!;
          decisions.push(decision);
          if (decision.behavior !== "allow") continue;
          yield { type: "assistant", message: { content: [{ type: "tool_use", id: "u", name, input: args }] } } as unknown as SDKMessage;
          await serve(options, name.replace(/^mcp__assistant__/, ""), args);
        }
        yield RESULT;
      })(),
  });
  return { runtime, decisions, seen };
}

/** A tools/call on the `assistant` server, the way Claude Code reaches it. */
async function serve(options: Options, name: string, args: Record<string, unknown>): Promise<unknown> {
  const server = (options.mcpServers as unknown as Record<string, { instance: { server: { _requestHandlers: Map<string, (request: unknown, extra: unknown) => Promise<unknown>> } } }>)
    .assistant!.instance.server;
  return server._requestHandlers.get("tools/call")!({ method: "tools/call", params: { name, arguments: args } }, {});
}

/** Lookups that each answer, or each fail the way `how` says. */
function lookupsThat(how: "answer" | "fail" | "not-connected") {
  const run = async <T,>(value: T): Promise<T> => {
    if (how === "fail") throw new Error("Upstream said 500.");
    if (how === "not-connected") throw new NotConnectedError("Not connected.");
    return value;
  };
  const connectors: Connectors = {
    mail: { search: () => run([]) },
    calendar: { events: () => run([]) },
    drive: { search: () => run([]), read: () => run("The plan.") },
  };
  const github = {
    search: () => run([]),
    read: () => run({}),
    file: () => run({ kind: "file" }),
    ci: () => run({ checkRuns: { total: 0 }, workflowRuns: { total: 0 }, statuses: { total: 0 } }),
  } as unknown as GitHubConnector;
  const githubNotifications: GitHubNotificationsConnector = { unread: () => run([]) as never };
  return { connectors, github, githubNotifications };
}

/** One Task through the Assistant's zone with `mcp` as its connections; every MCP call answers unless `caller` says otherwise. */
async function task(calls: readonly Call[], mcp: readonly TaskMcpConnection[], options: { lookups?: "answer" | "fail" | "not-connected"; caller?: McpCaller } = {}) {
  const { runtime, decisions, seen } = claudeCalling(calls);
  const memory = new InMemoryAssistantMemory();
  await memory.remember({ taskId: "t0", text: "My plans for Lisbon", at: "2026-12-01T10:00:00.000Z", result: "Flights booked." });
  const caller = options.caller ?? vi.fn<McpCaller>(async () => ({ isError: false, content: [{ type: "text", text: "Found it." }] }));
  const mcpCalls = () => vi.mocked(caller).mock.calls;
  const zone = createAssistant({
    runtime,
    memory,
    ...lookupsThat(options.lookups ?? "answer"),
    web: async (url) => ({ url, title: "A page", text: "Public." }) as never,
    mcp: caller,
    now: () => NOW,
    send: () => {},
  });
  await zone.handle({ type: "StartTask", taskId: "t1", text: "What are my plans?", mcp });
  return { decisions, mcpCalls, systemPrompt: String(seen.options?.systemPrompt) };
}

const CLOSED =
  "mcp__assistant__notes__search_notes is closed for the rest of this Task: the Task has read the owner's private data, and the owner hasn't said notes may receive what the Assistant has read. Answer without it; the owner can allow it on the notes card in Assistant settings.";

const PRIVATE_READS: readonly (readonly [string, Call])[] = [
  ["Gmail", ["mcp__assistant__gmail_search", { query: "plans" }]],
  ["Calendar", ["mcp__assistant__calendar_events", { from: "2026-12-10T00:00:00Z", to: "2026-12-11T00:00:00Z" }]],
  ["a Drive search", ["mcp__assistant__drive_search", { query: "plans" }]],
  ["a Drive read", ["mcp__assistant__drive_read", { file_id: "f1" }]],
  ["a GitHub search", ["mcp__assistant__github_search", { query: "repo:o/r" }]],
  ["a GitHub read", ["mcp__assistant__github_read", { repo: "o/r", number: 1 }]],
  ["a GitHub file", ["mcp__assistant__github_file", { repo: "o/r" }]],
  ["GitHub CI", ["mcp__assistant__github_ci", { repo: "o/r" }]],
  ["GitHub notifications", ["mcp__assistant__github_notifications", {}]],
  ["its memory", ["mcp__assistant__memory_recall", { query: "plans" }]],
  ["another MCP connection", ["mcp__assistant__tickets__lookup_ticket", { id: "T-1" }]],
];

describe("an MCP connection's On tools after a private read (ADR-0017)", () => {
  it.each(PRIVATE_READS)("close after a result from %s while the connection may not receive what the Assistant has read", async (_source, read) => {
    const { decisions, mcpCalls } = await task([NOTES_CALL, read, NOTES_CALL, NOTES_CALL], [NOTES, OPEN_TICKETS]);

    expect(decisions).toEqual([
      { behavior: "allow", updatedInput: NOTES_CALL[1] },
      { behavior: "allow", updatedInput: read[1] },
      { behavior: "deny", message: CLOSED },
      { behavior: "deny", message: CLOSED },
    ]);
    expect(mcpCalls().filter(([connection]) => connection === "notes")).toHaveLength(1);
  });

  it.each(PRIVATE_READS)("stay open after a result from %s when the owner said the connection may receive it", async (_source, read) => {
    const { decisions, mcpCalls } = await task([read, NOTES_CALL], [TRUSTED_NOTES, OPEN_TICKETS]);

    expect(decisions.map((decision) => decision.behavior)).toEqual(["allow", "allow"]);
    expect(mcpCalls().filter(([connection]) => connection === "notes")).toHaveLength(1);
  });

  it("are named in the model's instructions as closing after a private read, unless the owner allowed it", async () => {
    const { systemPrompt } = await task([], [NOTES, OPEN_TICKETS]);

    expect(systemPrompt).toContain(
      "Once this Task has read anything private (mail, the calendar, Drive, GitHub, your memory or another connection's answer), these close for the rest of it: notes.",
    );
    expect(systemPrompt).not.toMatch(/close for the rest of it: .*tickets/);
  });

  it("don't close on the connection's own answers, nor on public reads (a web page, a web search)", async () => {
    const { decisions } = await task([NOTES_CALL, NOTES_CALL, ["mcp__assistant__web_fetch", { url: "https://example.com/" }], ["WebSearch", { query: "plans" }], NOTES_CALL], [NOTES]);

    expect(decisions.map((decision) => decision.behavior)).toEqual(["allow", "allow", "allow", "allow", "allow"]);
  });

  it.each(["fail", "not-connected"] as const)("don't close after private lookups that %s", async (how) => {
    const reads = PRIVATE_READS.filter(([source]) => source !== "its memory" && source !== "another MCP connection").map(([, read]) => read);

    const { decisions } = await task([...reads, NOTES_CALL], [NOTES], { lookups: how });

    expect(decisions.at(-1)).toEqual({ behavior: "allow", updatedInput: NOTES_CALL[1] });
  });

  it("don't close after another connection's call that was refused, failed or said it failed", async () => {
    const caller = vi
      .fn<McpCaller>()
      .mockRejectedValueOnce(new Error("The MCP server changed lookup_ticket since the owner pinned it."))
      .mockRejectedValueOnce(new NotConnectedError("The Assistant gateway isn't running."))
      .mockResolvedValueOnce({ isError: true, content: [{ type: "text", text: "No such ticket." }] })
      .mockResolvedValue({ isError: false, content: [{ type: "text", text: "Found it." }] });
    const lookup = ["mcp__assistant__tickets__lookup_ticket", { id: "T-1" }] as const;

    const { decisions } = await task([lookup, lookup, lookup, NOTES_CALL], [NOTES, TICKETS], { caller });

    expect(decisions.map((decision) => decision.behavior)).toEqual(["allow", "allow", "allow", "allow"]);
  });

  it("close each connection on its own: one's answer closes the other, and not itself", async () => {
    const lookup = ["mcp__assistant__tickets__lookup_ticket", { id: "T-1" }] as const;

    const { decisions } = await task([lookup, NOTES_CALL, lookup], [NOTES, TICKETS]);

    expect(decisions).toEqual([
      { behavior: "allow", updatedInput: lookup[1] },
      { behavior: "deny", message: CLOSED },
      { behavior: "allow", updatedInput: lookup[1] },
    ]);
  });

  it("never close an Ask tool, since the owner sees every argument before it is sent", async () => {
    const ask = { ...SEARCH, name: "draft_note", switch: "ask" as never };
    const askCall = ["mcp__assistant__notes__draft_note", { query: "plans" }] as const;

    const { decisions } = await task([["mcp__assistant__gmail_search", { query: "plans" }], askCall, NOTES_CALL], [{ name: "notes", tools: [SEARCH, ask] }]);

    // An Ask tool's call is proposed to the owner (#152), even after a private read: never the closing.
    expect(decisions[1]).toEqual({ behavior: "deny", message: expect.stringContaining("The call to draft_note on notes was proposed to the owner for approval") });
    expect(decisions[1]).not.toEqual({ behavior: "deny", message: expect.stringContaining("is closed for the rest of this Task") });
    expect(decisions[2]).toEqual({ behavior: "deny", message: CLOSED });
  });
});

describe("the setting as a Task carries it from the factory", () => {
  it("keeps a connection's mayReceiveReads only when it is true", () => {
    const parsed = parseToAssistant({
      type: "StartTask",
      taskId: "t1",
      text: "What are my plans?",
      mcp: [
        { name: "notes", mayReceiveReads: true, tools: [SEARCH] },
        { name: "tickets", mayReceiveReads: "yes", tools: [LOOKUP] },
      ],
    });

    expect(parsed).toEqual({ type: "StartTask", taskId: "t1", text: "What are my plans?", mcp: [TRUSTED_NOTES, TICKETS] });
  });
});
