import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { SUPERVISOR_INSTRUCTIONS } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { AgentSdkSupervisor, agentSdkSupervisorFromEnv, type SupervisorClaudeCredential } from "./index.ts";

/** Built at runtime so no key-shaped literal sits in the source. */
const API_KEY = ["sk-ant-api03-", "PLANTED-SUPERVISOR-KEY"].join("");
const OAUTH_TOKEN = ["sk-ant-oat01-", "PLANTED-SUPERVISOR-TOKEN"].join("");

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
    claude: { kind: "oauth-token", value: "oauth-token" },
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

  it("starts without a Claude credential, and refuses each assessment in plain words, naming the card and the env variable", async () => {
    const calls: unknown[] = [];
    const model = agentSdkSupervisorFromEnv({ ANTHROPIC_API_KEY: " ", CLAUDE_CODE_OAUTH_TOKEN: "" }, mkdtempSync(join(tmpdir(), "sf-supervisor-")), undefined, (params) => {
      calls.push(params);
      return (async function* () {})();
    });

    await expect(model.assess(REQUEST)).rejects.toThrow(
      "The Supervisor has no Claude credential, so it can't assess Runs: paste an Anthropic API key on Settings → Connections → Claude for the factory, or set ANTHROPIC_API_KEY in the env file. It uses it from the next assessment, without a restart.",
    );
    expect(calls).toEqual([]);
  });

  it("asks for the credential at each assessment, for the Run it assesses: a key saved after it started is used without a new Supervisor", async () => {
    let saved: SupervisorClaudeCredential | undefined;
    const asked: string[] = [];
    const envs: Record<string, string | undefined>[] = [];
    const model = agentSdkSupervisorFromEnv(
      { PATH: "/usr/bin" },
      mkdtempSync(join(tmpdir(), "sf-supervisor-")),
      (runId) => {
        asked.push(runId);
        return saved;
      },
      (params) => {
        envs.push(params.options.env ?? {});
        return (async function* () {
          yield result({ result: "{}" });
        })();
      },
    );

    await expect(model.assess(REQUEST)).rejects.toThrow(/Claude for the factory/);
    saved = { kind: "api-key", value: API_KEY };
    await model.assess(REQUEST);

    expect(asked).toEqual(["run-4", "run-4"]);
    expect(envs).toHaveLength(1);
    expect(envs[0]!.ANTHROPIC_API_KEY).toBe(API_KEY);
    expect(envs[0]).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("runs on ANTHROPIC_API_KEY, preferred over CLAUDE_CODE_OAUTH_TOKEN, and passes only that one to the model's process", () => {
    const env = agentSdkSupervisorFromEnv({ ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN, PATH: "/usr/bin" }, "/tmp/factory").options("m", "i").env!;

    expect(env.ANTHROPIC_API_KEY).toBe(API_KEY);
    expect(env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(JSON.stringify(env)).not.toContain(OAUTH_TOKEN);
  });

  it("still runs on CLAUDE_CODE_OAUTH_TOKEN alone, as before", () => {
    const env = agentSdkSupervisorFromEnv({ CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN }, "/tmp/factory").options("m", "i").env!;

    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(OAUTH_TOKEN);
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
  });
});
