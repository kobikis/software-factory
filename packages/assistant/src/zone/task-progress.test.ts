import type { CanUseTool, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeOllama, type FakeOllamaChatRequest, type FakeOllamaReply } from "../fake-ollama.ts";
import { startGateway } from "../gateway/gateway.ts";
import type { FromAssistant, TaskProgress } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { localModelFetch, OllamaRuntime } from "./ollama-runtime.ts";
import type { AssistantRuntime, Lookups } from "./runtime.ts";

const DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-progress-")), "assistant");
const GATEWAY = { url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" };

const success = { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.01, modelUsage: {} } as unknown as SDKMessage;

/** The model asking for tools, in one assistant message. */
function asks(...uses: { name: string; input: Record<string, unknown> }[]): SDKMessage {
  return {
    type: "assistant",
    message: { role: "assistant", content: uses.map(({ name, input }, index) => ({ type: "tool_use", id: `use-${name}-${index}`, name, input })) },
    parent_tool_use_id: null,
  } as unknown as SDKMessage;
}

/** An Agent SDK runtime over a fake `query` that replays `messages`, and the options it was given. */
function agentSdk(messages: SDKMessage[]) {
  const calls: Options[] = [];
  const runtime = new AgentSdkRuntime({
    dataDir: DATA_DIR,
    claude: { kind: "api-key", gateway: GATEWAY },
    model: "claude-sonnet-5-5",
    taskBudgetUsd: 1,
    path: "/usr/bin:/bin",
    query: (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => {
      calls.push(params.options);
      return (async function* () {
        yield* messages;
      })();
    },
  });
  return { runtime, calls };
}

/** A Task's lookups that keep what it reported of its progress. */
function watching(extra: Partial<Lookups> = {}) {
  const progress: TaskProgress[] = [];
  let stopped = 0;
  const lookups: Lookups = {
    recall: async () => [],
    web: async (url) => ({ url, status: 200, text: "", truncated: false }),
    progressed: (reported) => void progress.push(reported),
    stoppedLooking: () => void (stopped += 1),
    ...extra,
  };
  return { lookups, progress, stopped: () => stopped };
}

describe("a Task's steps on the Agent SDK", () => {
  it("reports each tool call from the stream as a step: its name and arguments, never its result", async () => {
    const { runtime } = agentSdk([
      asks({ name: "WebSearch", input: { query: "TOML parsers for Node" } }),
      asks(
        { name: "mcp__assistant__github_read", input: { repo: "kobikis/turncall", number: 12 } },
        { name: "mcp__assistant__note_recall", input: { query: "toml" } },
        { name: "mcp__assistant__gmail__search_threads", input: { query: "from:bank" } },
        { name: "Skill", input: { skill: "library:digest" } },
      ),
      success,
    ]);
    const { lookups, progress } = watching({
      mcpTools: [{ name: "gmail", tools: [{ name: "search_threads", inputSchema: { type: "object" }, switch: "on" }] }],
      callMcp: async () => ({ isError: false, content: [] }),
      skills: { plugin: DATA_DIR, skills: [{ name: "digest", version: "v1" }] },
    });

    await runtime.research("Which TOML parser?", () => {}, lookups);

    expect(progress).toEqual([
      { step: 'Searching the web for "TOML parsers for Node"' },
      { step: "Reading kobikis/turncall#12" },
      { step: "Looking at your notes" },
      { step: "Reading Gmail (search_threads)" },
      { step: "Loading the digest skill" },
    ]);
  });

  it("cuts a step to 80 characters on one line", async () => {
    const long = `a very long\nsearch ${"x".repeat(200)}`;
    const { runtime } = agentSdk([asks({ name: "WebSearch", input: { query: long } }), success]);
    const { lookups, progress } = watching();

    await runtime.research("Search", () => {}, lookups);

    const step = progress[0]!.step!;
    expect(step.length).toBe(80);
    expect(step).toMatch(/^Searching the web for "a very long search x+…$/);
  });

  it("shows a TodoWrite list as the Task's checklist, and allows TodoWrite", async () => {
    const todos = [
      { content: "Read the inbox", status: "completed", activeForm: "Reading the inbox" },
      { content: "Check the calendar", status: "in_progress", activeForm: "Checking the calendar" },
      { content: "Write the summary", status: "pending", activeForm: "Writing the summary" },
    ];
    const { runtime, calls } = agentSdk([asks({ name: "TodoWrite", input: { todos } }), success]);
    const { lookups, progress } = watching();

    await runtime.research("Plan my day", () => {}, lookups);

    expect(progress).toEqual([
      {
        checklist: [
          { text: "Read the inbox", status: "completed" },
          { text: "Check the calendar", status: "in_progress" },
          { text: "Write the summary", status: "pending" },
        ],
      },
    ]);
    expect(calls[0]!.tools).toContain("TodoWrite");
    const canUseTool = calls[0]!.canUseTool as CanUseTool;
    expect((await canUseTool("TodoWrite", { todos }, { signal: new AbortController().signal, toolUseID: "t1" } as never))!.behavior).toBe("allow");
  });
});

describe("going round in circles on the Agent SDK", () => {
  async function decider(lookups: Lookups) {
    const { runtime, calls } = agentSdk([success]);
    await runtime.research("Anything", () => {}, lookups);
    const canUseTool = calls[0]!.canUseTool as CanUseTool;
    return async (toolName: string, input: Record<string, unknown>) => (await canUseTool(toolName, input, { signal: new AbortController().signal, toolUseID: "t1" } as never))!;
  }

  it("refuses the third call of the same tool with the same arguments, whatever their order", async () => {
    const { lookups } = watching();
    const decide = await decider(lookups);

    expect((await decide("WebSearch", { query: "toml", limit: 5 })).behavior).toBe("allow");
    expect((await decide("WebSearch", { limit: 5, query: "toml" })).behavior).toBe("allow");
    expect((await decide("WebSearch", { query: "yaml" })).behavior).toBe("allow");
    expect(await decide("WebSearch", { query: "toml", limit: 5 })).toEqual({
      behavior: "deny",
      message: "You already called WebSearch with these arguments twice; answer with what you have.",
    });
  });

  it("refuses every call after 40, and says the Task stopped looking", async () => {
    const { lookups, stopped } = watching();
    const decide = await decider(lookups);

    for (let call = 1; call <= 40; call++) expect((await decide("WebSearch", { query: `q${call}` })).behavior).toBe("allow");
    expect(stopped()).toBe(0);

    expect(await decide("mcp__assistant__web_fetch", { url: "https://example.com" })).toEqual({
      behavior: "deny",
      message: "You already made 40 lookups in this Task; answer with what you have.",
    });
    expect(stopped()).toBe(1);
  });

  it("counts only calls it allows: a refused tool is no lookup", async () => {
    const { lookups } = watching();
    const decide = await decider(lookups);

    for (let call = 1; call <= 5; call++) expect((await decide("Bash", { command: "ls" })).behavior).toBe("deny");
    expect((await decide("WebSearch", { query: "toml" })).behavior).toBe("allow");
  });
});

describe("the canned runtime's step", () => {
  it("reports one fixed step before it answers", async () => {
    const { lookups, progress } = watching();

    await new CannedResearchRuntime().research("Anything", () => {}, lookups);

    expect(progress).toEqual([{ step: "Thinking it over (canned)" }]);
  });
});

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** The Ollama runtime behind a real Assistant gateway, over a fake Ollama that answers each chat turn with `chat`. */
async function ollama(chat: (request: FakeOllamaChatRequest, turn: number) => FakeOllamaReply) {
  let turn = 0;
  const fake = await startFakeOllama({ chat: (request) => chat(request, ++turn) });
  closers.push(() => fake.close());
  const key = "gateway-key-local-0123456789";
  const gateway = await startGateway({ key, ollamaBase: fake.url });
  closers.push(() => gateway.close());
  const gatewayUrl = `http://127.0.0.1:${gateway.port}`;
  const runtime = new OllamaRuntime({
    address: fake.url,
    model: "llama3.2:3b",
    gateway: { url: gatewayUrl, key },
    fetch: localModelFetch((url, init) => globalThis.fetch(url, init), gatewayUrl),
  });
  /** The tool results the model was given on its last turn. */
  const toolResults = () => {
    const last = fake.requests.filter(({ path }) => path === "/api/chat").at(-1);
    return ((JSON.parse(last!.body) as FakeOllamaChatRequest).messages ?? []).filter((message) => message.role === "tool").map((message) => message.content);
  };
  return { runtime, toolResults };
}

describe("a Task's steps on a local model", () => {
  it("reports each tool call from its tool loop as a step", async () => {
    const { runtime } = await ollama((_, turn) =>
      turn === 1
        ? { toolCalls: [{ name: "web_fetch", arguments: { url: "https://example.com/toml" } }, { name: "memory_recall", arguments: { query: "toml" } }] }
        : { content: "Done." },
    );
    const { lookups, progress } = watching();

    await runtime.research("Which TOML parser?", () => {}, lookups);

    expect(progress).toEqual([{ step: "Reading https://example.com/toml" }, { step: 'Recalling earlier Tasks about "toml"' }]);
  });

  it("refuses the third call of the same tool with the same arguments", async () => {
    const same = { name: "web_fetch", arguments: { url: "https://example.com/toml" } };
    const { runtime, toolResults } = await ollama((_, turn) => (turn === 1 ? { toolCalls: [same, same, same] } : { content: "Done." }));
    const { lookups } = watching();

    await runtime.research("Which TOML parser?", () => {}, lookups);

    expect(toolResults().at(-1)).toBe("You already called web_fetch with these arguments twice; answer with what you have.");
    expect(toolResults().slice(0, 2)).not.toContain("You already called web_fetch with these arguments twice; answer with what you have.");
  });

  it("refuses every call after 40, and says the Task stopped looking", async () => {
    const calls = Array.from({ length: 41 }, (_, index) => ({ name: "memory_recall", arguments: { query: `q${index}` } }));
    const { runtime, toolResults } = await ollama((_, turn) => (turn === 1 ? { toolCalls: calls } : { content: "Done." }));
    const { lookups, stopped } = watching();

    await runtime.research("Look everywhere", () => {}, lookups);

    expect(toolResults().at(-1)).toBe("You already made 40 lookups in this Task; answer with what you have.");
    expect(toolResults().at(-2)).not.toContain("You already");
    expect(stopped()).toBe(1);
  });
});

describe("the Assistant zone's progress reports", () => {
  /** The zone over a runtime that does `work` with the Task's lookups, and what it sent the factory. */
  async function run(work: (lookups: Lookups) => void, fails = false) {
    const runtime: AssistantRuntime = {
      async research(_text, _reportCost, lookups) {
        work(lookups);
        if (fails) throw new Error("It broke.");
        return "Found it.";
      },
    };
    const sent: FromAssistant[] = [];
    const zone = createAssistant({ runtime, memory: new InMemoryAssistantMemory(), now: () => new Date("2026-12-18T10:00:00Z"), send: (message) => sent.push(message) });
    await zone.handle({ type: "StartTask", taskId: "t1", text: "Find it" });
    return sent;
  }

  it("sends each step and checklist to the factory as the Task's progress, before its answer", async () => {
    const sent = await run((lookups) => {
      lookups.progressed?.({ step: "Looking at your notes" });
      lookups.progressed?.({ checklist: [{ text: "Read the inbox", status: "in_progress" }] });
    });

    expect(sent).toEqual([
      { type: "Progressed", taskId: "t1", step: "Looking at your notes" },
      { type: "Progressed", taskId: "t1", checklist: [{ text: "Read the inbox", status: "in_progress" }] },
      { type: "Answered", taskId: "t1", result: "Found it." },
    ]);
  });

  it("says the Task stopped looking with its answer, or its failure", async () => {
    expect((await run((lookups) => lookups.stoppedLooking?.())).at(-1)).toEqual({ type: "Answered", taskId: "t1", result: "Found it.", stoppedLooking: true });
    expect((await run((lookups) => lookups.stoppedLooking?.(), true)).at(-1)).toEqual({ type: "Failed", taskId: "t1", reason: "It broke.", stoppedLooking: true });
  });
});
