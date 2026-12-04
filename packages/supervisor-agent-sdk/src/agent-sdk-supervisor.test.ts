import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { SUPERVISOR_INSTRUCTIONS } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { AgentSdkSupervisor, agentSdkSupervisorFromEnv } from "./index.ts";

function result(fields: Record<string, unknown>): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    total_cost_usd: 0.0012,
    modelUsage: { "claude-haiku-5-5": { inputTokens: 900, outputTokens: 40, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
    ...fields,
  } as unknown as SDKMessage;
}

function supervisor(messages: readonly SDKMessage[]) {
  const calls: { prompt: string; options: Options }[] = [];
  const model = new AgentSdkSupervisor({
    dataDir: join(mkdtempSync(join(tmpdir(), "sf-supervisor-")), "supervisor"),
    oauthToken: "oauth-token",
    path: "/usr/bin",
    query: (params) => {
      calls.push(params);
      return (async function* () {
        yield* messages;
      })();
    },
  });
  return { model, calls };
}

const REQUEST = { runId: "run-4", orderId: "order-1", model: "claude-haiku-5-5", instructions: SUPERVISOR_INSTRUCTIONS, observation: '{"run":{}}' };

describe("the Agent SDK Supervisor", () => {
  it("asks the model once, with no tools, settings, MCP servers or session, and returns its answer and Cost", async () => {
    const { model, calls } = supervisor([result({ result: '{"worker_stuck": 0.1}' })]);

    const reply = await model.assess(REQUEST);

    expect(reply).toEqual({
      text: '{"worker_stuck": 0.1}',
      cost: { inputTokens: 900, outputTokens: 40, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.0012 },
    });
    const { prompt, options } = calls[0]!;
    expect(prompt).toContain('{"run":{}}');
    expect(options).toMatchObject({
      model: "claude-haiku-5-5",
      systemPrompt: SUPERVISOR_INSTRUCTIONS,
      tools: [],
      allowedTools: [],
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      persistSession: false,
      maxTurns: 1,
    });
    expect(options.env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: "oauth-token" });
    expect(await options.canUseTool!("Bash", {}, { signal: new AbortController().signal } as never)).toMatchObject({ behavior: "deny" });
  });

  it("returns an unusable answer, with its Cost, when the model stops with an error", async () => {
    const { model } = supervisor([result({ subtype: "error_max_turns", is_error: true, errors: ["Too many turns."] })]);
    const reply = await model.assess(REQUEST);
    expect(reply.text).toBe("The model stopped (error_max_turns): Too many turns.");
    expect(reply.cost?.estimatedUsd).toBe(0.0012);
  });

  it("rejects when the model gives no answer at all", async () => {
    const { model } = supervisor([]);
    await expect(model.assess(REQUEST)).rejects.toThrow(/without an answer/);
  });

  it("needs the factory's subscription token", () => {
    expect(() => agentSdkSupervisorFromEnv({}, "/tmp/factory")).toThrow(/CLAUDE_CODE_OAUTH_TOKEN/);
    expect(agentSdkSupervisorFromEnv({ CLAUDE_CODE_OAUTH_TOKEN: "t" }, "/tmp/factory")).toBeInstanceOf(AgentSdkSupervisor);
  });
});
