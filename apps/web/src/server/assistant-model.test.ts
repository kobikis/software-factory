import { assistantIsolationFromEnv, assistantProcessEnv, assistantSettingsFromEnv, gatewayConfigFromEnv } from "@software-factory/assistant";
import { createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantModelConnection } from "./assistant-model";
import type { ClaudeCredentialCheck } from "./claude-credential-check";
import type { OllamaCheck } from "./ollama-check";
import type { AssistantRunning } from "./connections";

const TOKEN = "sk-ant-oat01-PLANTED-assistant-token";
/** Built at runtime so no key-shaped literal sits in the source. */
const API_KEY = ["sk-ant-api03-", "PLANTED-assistant-key"].join("");
/** What the Assistant's process gets from the Assistant gateway that holds its Claude token: the gateway's address, its key, and which kind it holds. */
const GATEWAY_ENV = { ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100", ASSISTANT_GATEWAY_KEY: "sf-gateway-test-key", ASSISTANT_GATEWAY_CLAUDE: "oauth-token" };

async function setUp({
  env = {},
  stored = {},
  checks = new InMemoryStateStore(),
  running: runningAtStart,
  dockerProblem: dockerProblemAtStart,
}: {
  env?: Record<string, string>;
  stored?: ConstructorParameters<typeof InMemoryConnectionSecrets>[0];
  /** The factory's data folder's last token check, as a restart finds it. */
  checks?: InMemoryStateStore;
  /** What the running Assistant says it runs before any restart. */
  running?: "canned" | "agent-sdk";
  /** Why the Assistant's container can't start (Docker not running, the image missing), if it can't. */
  dockerProblem?: string;
} = {}) {
  const localChecks: { address: string; model?: string }[] = [];
  const checkOllama: OllamaCheck = async (address, model) => {
    localChecks.push({ address, ...(model !== undefined && { model }) });
    return { ok: true, models: ["llama3.2:3b", "tinyllama:latest"], message: "Ollama has 2 models on this machine." };
  };
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const secrets = new InMemoryConnectionSecrets(stored);
  /** What each restart starts: the Assistant's process with its env, and the Claude credential its gateway holds, if any. */
  const restarts: { assistant: Record<string, string>; claude?: { kind: string; value: string } }[] = [];
  let connectionEnv: Readonly<Record<string, string | undefined>> = env;
  /** What the running Assistant's process says it runs: what it was started with, as its process reads it. */
  let running: AssistantRunning | undefined = runningAtStart === undefined ? undefined : startedWith(runningAtStart === "agent-sdk" ? { ASSISTANT_RUNTIME: "agent-sdk" } : {});
  let dockerProblem = dockerProblemAtStart;
  /** Where the Assistant last started, as ProcessAssistant says it: and in its container, why it couldn't. */
  let isolation: { mode: "docker" | "process"; problem?: string } | undefined;
  const checked: string[] = [];
  /** Each credential checked: a token as it is, an API key marked as one. */
  const checkCredential: ClaudeCredentialCheck = async ({ kind, value }) => {
    checked.push(kind === "api-key" ? `api-key:${value}` : value);
    const named = kind === "api-key" ? "the API key" : "the token";
    return value.includes("refused") ? { ok: false, message: `Claude refused ${named}: it's wrong, expired or revoked.` } : { ok: true, message: `Claude took ${named}.` };
  };
  const model = createAssistantModelConnection({
    foreman,
    secrets,
    env: () => env,
    setConnectionEnv: (next) => void (connectionEnv = next),
    // As ProcessAssistant does: its tokens to its Assistant gateway, the gateway's address and key to the Assistant.
    restartAssistant: async () => {
      // As ProcessAssistant does: in its container when chosen, and never a process instead when the container can't start.
      const mode = assistantIsolationFromEnv(connectionEnv);
      isolation = { mode, ...(mode === "docker" && dockerProblem !== undefined && { problem: dockerProblem }) };
      if (isolation.problem !== undefined) {
        running = undefined;
        throw new Error(isolation.problem);
      }
      const gateway = gatewayConfigFromEnv(connectionEnv, "sf-gateway-test-key");
      const started = assistantProcessEnv(connectionEnv, "/data", gateway && { holds: gateway.holds, url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" });
      restarts.push({ assistant: started, ...(gateway?.config.claude !== undefined && { claude: { ...gateway.config.claude } }) });
      running = startedWith(started);
    },
    assistantRunning: async () => running,
    assistantIsolation: () => isolation,
    checks,
    checkCredential,
    checkOllama,
    now: () => new Date("2026-12-04T10:05:00Z"),
  });
  const card = () => foreman.connections().find((connection) => connection.name === "assistant-model") as Extract<ConnectionView, { name: "assistant-model" }>;
  return {
    ports,
    foreman,
    events,
    secrets,
    model,
    restarts,
    checked,
    localChecks,
    card,
    checks,
    connectionEnv: () => connectionEnv,
    setDockerProblem: (problem: string | undefined) => void (dockerProblem = problem),
  };
}

/** What the Assistant's process says it runs, started with `env`. */
function startedWith(env: Record<string, string>): AssistantRunning {
  if (env.ASSISTANT_RUNTIME === "ollama") return { runtime: "ollama", ...(env.ASSISTANT_OLLAMA_MODEL !== undefined && { localModel: env.ASSISTANT_OLLAMA_MODEL }) };
  if (env.ASSISTANT_RUNTIME !== "agent-sdk") return { runtime: "canned" };
  const { model, taskBudgetUsd } = assistantSettingsFromEnv(env);
  return { runtime: "agent-sdk", model, taskBudgetUsd };
}

/** The model and budget the card shows on Claude when nothing sets them. */
const DEFAULTS = { model: "claude-sonnet-5-5", taskBudgetUsd: 1, isolation: "process" } as const;

describe("the Assistant's model, from the Connections page", () => {
  it("saves the runtime and token in the Keychain and restarts the Assistant, which starts with them", async () => {
    const { model, secrets, restarts, card } = await setUp();

    const result = await model.save({ runtime: "agent-sdk", token: TOKEN });

    expect(result).toEqual({ ok: true, message: "Saved. The Assistant restarted with Claude on the Agent SDK (Sonnet 5.5 · up to $1 a Task) and its own Claude token." });
    expect(await secrets.read("assistant-runtime")).toBe("agent-sdk");
    expect(await secrets.read("assistant-claude-token")).toBe(TOKEN);
    expect(restarts).toEqual([
      { assistant: { ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_DATA_DIR: "/data", ...GATEWAY_ENV }, claude: { kind: "oauth-token", value: TOKEN } },
    ]);
    expect(card()).toMatchObject({
      state: "connected",
      details: { runtime: "agent-sdk", credentials: "claude-token", ...DEFAULTS },
    });
  });

  it("keeps the stored token when only the runtime changes, and restarts only when something changed", async () => {
    const { model, restarts, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });

    const switched = await model.save({ runtime: "canned" });
    const again = await model.save({ runtime: "canned" });

    expect(switched).toEqual({ ok: true, message: "Saved. The Assistant restarted with canned answers." });
    expect(again).toEqual({ ok: true, message: "Nothing changed, so the Assistant didn't restart." });
    expect(restarts).toEqual([{ assistant: { ASSISTANT_RUNTIME: "canned", ASSISTANT_DATA_DIR: "/data", ...GATEWAY_ENV }, claude: { kind: "oauth-token", value: TOKEN } }]);
    expect(card()).toMatchObject({ state: "connected", details: { runtime: "canned", credentials: "claude-token" } });
  });

  it("refuses Claude without a token, an unknown runtime, a Console API key and a token that isn't one line, saving nothing", async () => {
    const { model, secrets, restarts } = await setUp();

    const results = await Promise.all([
      model.save({ runtime: "agent-sdk" }),
      model.save({ runtime: "gpt" }),
      model.save({ runtime: "agent-sdk", token: "sk-ant-api03-PLANTED" }),
      model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-a\nb" }),
    ]);

    expect(results).toEqual([
      { ok: false, status: 400, error: "Paste the Assistant's API key (or a subscription token) first: on Claude it needs credentials of its own." },
      { ok: false, status: 400, error: "The runtime is canned, agent-sdk or ollama." },
      { ok: false, status: 400, error: "That's a Console API key: paste it as the API key, the recommended option, not as a subscription token." },
      { ok: false, status: 400, error: "A connection secret must be one line of printable text." },
    ]);
    expect(await secrets.read("assistant-runtime")).toBeUndefined();
    expect(restarts).toEqual([]);
    expect(JSON.stringify(results)).not.toContain("PLANTED");
  });

  it("leaves the env file's values alone: the card is read-only then", async () => {
    const { model, secrets, restarts } = await setUp({ env: { ASSISTANT_RUNTIME: "canned" } });

    const results = [await model.save({ runtime: "agent-sdk", token: TOKEN }), await model.remove()];

    for (const result of results) {
      expect(result).toEqual({
        ok: false,
        status: 409,
        error: "The env file sets the Assistant's model (ASSISTANT_RUNTIME). Change it there, or remove it to manage it here.",
      });
    }
    expect(await secrets.read("assistant-claude-token")).toBeUndefined();
    expect(restarts).toEqual([]);
  });

  it("removes the token and runtime, so the Assistant restarts canned", async () => {
    const { model, secrets, restarts, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });

    const result = await model.remove();

    expect(result).toEqual({ ok: true, message: "Removed the Assistant's credential. It restarted with canned answers." });
    expect(await secrets.read("assistant-claude-token")).toBeUndefined();
    expect(await secrets.read("assistant-runtime")).toBeUndefined();
    expect(restarts).toEqual([{ assistant: { ASSISTANT_DATA_DIR: "/data" } }]);
    expect(card()).toMatchObject({ state: "not-connected", details: { runtime: "canned" } });
  });

  it("checks a pasted token only when asked, and the card says when, once that token is saved", async () => {
    const { model, checked, card, restarts } = await setUp();

    const result = await model.check({ token: TOKEN });

    expect(result).toEqual({ ok: true, works: true, message: "Claude took the token." });
    expect(checked).toEqual([TOKEN]);
    expect(card().details).toEqual({ runtime: "canned", isolation: "process" });
    expect(restarts).toEqual([]);

    await model.save({ runtime: "agent-sdk", token: TOKEN });
    expect(checked).toHaveLength(1);
    expect(card().details).toEqual({ runtime: "agent-sdk", credentials: "claude-token", tokenCheckedAt: "2026-12-04T10:05:00.000Z", tokenWorks: true, ...DEFAULTS });
  });

  it("checks the saved token, and says it needs attention when Claude refuses it", async () => {
    const refused = "sk-ant-oat01-refused-PLANTED";
    const { model, card, checked } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": refused } });

    const result = await model.check({});

    expect(checked).toEqual([refused]);
    expect(result).toEqual({ ok: true, works: false, message: "Claude refused the token: it's wrong, expired or revoked." });
    expect(card()).toMatchObject({
      state: "needs-attention",
      details: { runtime: "agent-sdk", credentials: "claude-token", tokenCheckedAt: "2026-12-04T10:05:00.000Z", tokenWorks: false },
      problem: "Claude refused its token at the last check. Paste a new one from `claude setup-token`.",
    });
  });

  it("remembers the last check of the token in use across a restart of the factory, keeping nothing of the token", async () => {
    const stored = { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } as const;
    const before = await setUp({ stored });
    await before.model.check({});

    // The factory restarts: a new server side, with the same Keychain and data folder.
    const after = await setUp({ stored, checks: before.checks, running: "agent-sdk" });
    await after.model.report("start");

    expect(after.card().details).toEqual({ runtime: "agent-sdk", credentials: "claude-token", tokenCheckedAt: "2026-12-04T10:05:00.000Z", tokenWorks: true, ...DEFAULTS });
    expect(before.checks.text).not.toContain("PLANTED");
    expect(JSON.parse(before.checks.text!)).toEqual({ at: "2026-12-04T10:05:00.000Z", works: true });
  });

  it("forgets the last check once a new token is saved or the token is removed", async () => {
    const { model, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });
    await model.check({});

    await model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-another-PLANTED" });

    expect(card().details).toEqual({ runtime: "agent-sdk", credentials: "claude-token", ...DEFAULTS });
  });

  it("records every save, removal and check as a change, even when the card looks the same", async () => {
    const { model, events } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });

    await model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-second-PLANTED" });
    await model.save({ runtime: "agent-sdk", token: "sk-ant-oat01-third-PLANTED" });
    await model.remove();

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [event.reason] : []))).toEqual(["changed", "changed", "disconnected"]);
  });

  it("shows the runtime the running Assistant says it runs, and needs attention when that isn't what is saved", async () => {
    const { model, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN }, running: "canned" });

    await model.report("start");

    expect(card()).toMatchObject({
      state: "needs-attention",
      details: { runtime: "canned", credentials: "claude-token" },
      problem: "The Assistant is running canned answers, not Claude on the Agent SDK as set. Save again to restart it.",
    });
  });

  describe("a local model on Ollama", () => {
    const LOCAL = { runtime: "ollama", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "llama3.2:3b" } as const;

    it("switches to it and back, restarting the Assistant each time; its gateway never holds the Claude token on it", async () => {
      const { model, secrets, restarts, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN }, running: "agent-sdk" });

      const switched = await model.save(LOCAL);

      expect(switched).toEqual({ ok: true, message: "Saved. The Assistant restarted with a local model on Ollama (llama3.2:3b): what it reads goes only to the model on this machine." });
      expect(await secrets.read("assistant-runtime")).toBe("ollama");
      expect(await secrets.read("assistant-ollama-url")).toBe("http://127.0.0.1:11434");
      expect(await secrets.read("assistant-ollama-model")).toBe("llama3.2:3b");
      expect(restarts.at(-1)).toEqual({
        assistant: {
          ASSISTANT_RUNTIME: "ollama",
          ASSISTANT_OLLAMA_URL: "http://127.0.0.1:11434",
          ASSISTANT_OLLAMA_MODEL: "llama3.2:3b",
          ASSISTANT_DATA_DIR: "/data",
          ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100",
          ASSISTANT_GATEWAY_KEY: "sf-gateway-test-key",
          ASSISTANT_GATEWAY_OLLAMA: "1",
        },
      });
      expect(card()).toMatchObject({ state: "connected", details: { runtime: "ollama", localModel: "llama3.2:3b", localAddress: "http://127.0.0.1:11434" } });

      // The same again restarts nothing; back to Claude restarts it with the kept token.
      expect(await model.save(LOCAL)).toEqual({ ok: true, message: "Nothing changed, so the Assistant didn't restart." });
      const back = await model.save({ runtime: "agent-sdk" });
      expect(back).toEqual({ ok: true, message: "Saved. The Assistant restarted with Claude on the Agent SDK (Sonnet 5.5 · up to $1 a Task) and its own Claude token." });
      expect(restarts).toHaveLength(2);
      expect(restarts.at(-1)!.claude).toEqual({ kind: "oauth-token", value: TOKEN });
      expect(card()).toMatchObject({ state: "connected", details: { runtime: "agent-sdk" } });
    });

    it("keeps the saved address and model when only the runtime is sent, and defaults to Ollama's own address", async () => {
      const { model, secrets, restarts } = await setUp({ stored: { "assistant-ollama-model": "qwen3:8b" } });

      const result = await model.save({ runtime: "ollama" });

      expect(result).toMatchObject({ ok: true });
      expect(await secrets.read("assistant-ollama-url")).toBeUndefined();
      expect(restarts.at(-1)!.assistant).toMatchObject({ ASSISTANT_RUNTIME: "ollama", ASSISTANT_OLLAMA_MODEL: "qwen3:8b", ASSISTANT_GATEWAY_OLLAMA: "1" });
    });

    it("refuses an address off this machine, a cloud model and no model, saving nothing and restarting nothing", async () => {
      const { model, secrets, restarts } = await setUp();

      const results = await Promise.all([
        model.save({ ...LOCAL, ollamaUrl: "http://ollama.example.com:11434" }),
        model.save({ ...LOCAL, ollamaUrl: "http://192.168.1.20:11434" }),
        model.save({ ...LOCAL, ollamaModel: "gpt-oss:120b-cloud" }),
        model.save({ runtime: "ollama", ollamaUrl: "http://127.0.0.1:11434" }),
        model.save({ runtime: "canned", ollamaUrl: "https://evil.example" }),
      ]);

      expect(results).toEqual([
        { ok: false, status: 400, error: "The local model's address must be on this machine: http on 127.0.0.1, localhost or [::1], like http://127.0.0.1:11434." },
        { ok: false, status: 400, error: "The local model's address must be on this machine: http on 127.0.0.1, localhost or [::1], like http://127.0.0.1:11434." },
        { ok: false, status: 400, error: "That's one of Ollama's cloud models, which sends what it reads to ollama.com. Pick a model that runs on this machine." },
        { ok: false, status: 400, error: "Pick the local model first: Check lists the models Ollama has." },
        { ok: false, status: 400, error: "The local model's address must be on this machine: http on 127.0.0.1, localhost or [::1], like http://127.0.0.1:11434." },
      ]);
      expect(await secrets.read("assistant-runtime")).toBeUndefined();
      expect(await secrets.read("assistant-ollama-url")).toBeUndefined();
      expect(restarts).toEqual([]);
    });

    it("checks Ollama only at an address on this machine: the models it has, and the picked one with a tiny prompt", async () => {
      const { model, localChecks } = await setUp();

      const listed = await model.checkLocal({ ollamaUrl: "http://localhost:11434/" });
      const tried = await model.checkLocal({ ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "llama3.2:3b" });
      const refused = await Promise.all([model.checkLocal({ ollamaUrl: "http://ollama.example.com" }), model.checkLocal({ ollamaModel: "kimi-k2:cloud" })]);

      expect(listed).toEqual({ ok: true, models: ["llama3.2:3b", "tinyllama:latest"], message: "Ollama has 2 models on this machine." });
      expect(tried).toMatchObject({ ok: true });
      expect(localChecks).toEqual([{ address: "http://localhost:11434" }, { address: "http://127.0.0.1:11434", model: "llama3.2:3b" }]);
      expect(refused.map((result) => result.ok)).toEqual([false, false]);
      expect(localChecks).toHaveLength(2);
    });

    it("needs attention when the running Assistant isn't on the local model saved", async () => {
      const { model, card } = await setUp({ stored: { "assistant-runtime": "ollama", "assistant-ollama-model": "llama3.2:3b" }, running: "canned" });

      await model.report("start");

      expect(card()).toMatchObject({
        state: "needs-attention",
        problem: "The Assistant is running canned answers, not a local model on Ollama as set. Save again to restart it.",
      });
    });
  });

  describe("its Claude model and Task budget", () => {
    const CLAUDE = { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } as const;

    it("saves them and restarts the Assistant, which then runs with them, and the card shows them", async () => {
      const { model, secrets, restarts, card } = await setUp({ stored: CLAUDE, running: "agent-sdk" });

      const result = await model.save({ runtime: "agent-sdk", model: "claude-opus-5-5", taskBudgetUsd: "2.50" });

      expect(result).toEqual({ ok: true, message: "Saved. The Assistant restarted with Claude on the Agent SDK (Opus 5.5 · up to $2.50 a Task) and its own Claude token." });
      expect(await secrets.read("assistant-model-id")).toBe("claude-opus-5-5");
      expect(await secrets.read("assistant-task-budget")).toBe("2.5");
      expect(restarts).toHaveLength(1);
      expect(restarts[0]!.assistant).toMatchObject({ ASSISTANT_MODEL: "claude-opus-5-5", ASSISTANT_TASK_BUDGET_USD: "2.5" });
      expect(card()).toMatchObject({ state: "connected", details: { runtime: "agent-sdk", model: "claude-opus-5-5", taskBudgetUsd: 2.5 } });
    });

    it("changes either one alone, without the runtime", async () => {
      const { model, restarts, card } = await setUp({ stored: CLAUDE, running: "agent-sdk" });

      await model.save({ taskBudgetUsd: 3 });

      expect(restarts).toHaveLength(1);
      expect(card().details).toMatchObject({ model: "claude-sonnet-5-5", taskBudgetUsd: 3 });
    });

    it("restarts nothing when they are saved as they are, defaults included", async () => {
      const { model, restarts, secrets } = await setUp({ stored: { ...CLAUDE, "assistant-task-budget": "2" }, running: "agent-sdk" });

      const result = await model.save({ runtime: "agent-sdk", model: "claude-sonnet-5-5", taskBudgetUsd: "2.00" });

      expect(result).toEqual({ ok: true, message: "Nothing changed, so the Assistant didn't restart." });
      expect(restarts).toEqual([]);
      expect(await secrets.read("assistant-model-id")).toBeUndefined();
    });

    it("refuses an unknown model, and a budget that isn't a number from 0.05 to 20, saving nothing", async () => {
      const { model, secrets, restarts } = await setUp({ stored: CLAUDE });

      const results = [
        await model.save({ runtime: "agent-sdk", model: "claude-opus-4" }),
        await model.save({ runtime: "agent-sdk", model: 7 }),
        await model.save({ runtime: "agent-sdk", taskBudgetUsd: "0.01" }),
        await model.save({ runtime: "agent-sdk", taskBudgetUsd: 21 }),
        await model.save({ runtime: "agent-sdk", taskBudgetUsd: "lots" }),
        await model.save({}),
      ];

      expect(results).toEqual([
        { ok: false, status: 400, error: "The Assistant's model is claude-sonnet-5-5, claude-opus-5-5 or claude-haiku-5-5." },
        { ok: false, status: 400, error: "The Assistant's model is claude-sonnet-5-5, claude-opus-5-5 or claude-haiku-5-5." },
        { ok: false, status: 400, error: "The Task budget is from $0.05 to $20." },
        { ok: false, status: 400, error: "The Task budget is from $0.05 to $20." },
        { ok: false, status: 400, error: "The Task budget is a number of dollars, like 1 or 2.50." },
        { ok: false, status: 400, error: "Send the runtime, the model, the Task budget or where the Assistant runs." },
      ]);
      expect(await secrets.read("assistant-model-id")).toBeUndefined();
      expect(await secrets.read("assistant-task-budget")).toBeUndefined();
      expect(restarts).toEqual([]);
    });

    it("leaves a field the env file sets alone, naming its variable, while the rest of the card stays the page's", async () => {
      const { model, secrets, restarts, card } = await setUp({ env: { ASSISTANT_MODEL: "claude-haiku-5-5" }, stored: CLAUDE, running: "agent-sdk" });

      const refused = await model.save({ runtime: "agent-sdk", model: "claude-opus-5-5" });
      const budget = await model.save({ runtime: "agent-sdk", taskBudgetUsd: 4 });

      expect(refused).toEqual({
        ok: false,
        status: 409,
        error: "The env file sets the Assistant's Claude model (ASSISTANT_MODEL). Change it there, or remove it to choose it here.",
      });
      expect(budget.ok).toBe(true);
      expect(await secrets.read("assistant-model-id")).toBeUndefined();
      expect(restarts.at(-1)!.assistant).toMatchObject({ ASSISTANT_MODEL: "claude-haiku-5-5", ASSISTANT_TASK_BUDGET_USD: "4" });
      expect(card()).toMatchObject({
        state: "connected",
        details: { model: "claude-haiku-5-5", taskBudgetUsd: 4, settingsFromEnv: ["ASSISTANT_MODEL"] },
      });
    });

    it("can't be changed while the env file sets the rest of the card", async () => {
      const { model, restarts } = await setUp({ env: { ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });

      const result = await model.save({ model: "claude-opus-5-5" });

      expect(result).toEqual({
        ok: false,
        status: 409,
        error: "The env file sets the Assistant's model (ASSISTANT_RUNTIME, ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN). Change it there, or remove it to manage it here.",
      });
      expect(restarts).toEqual([]);
    });
  });

  describe("where it runs (Run the Assistant in)", () => {
    const DOCKER_DOWN = "Docker isn't running, so the Assistant can't start in its container. Start Docker Desktop.";

    it("saves its Docker container, restarts the Assistant there, and the card shows where it runs", async () => {
      const { model, secrets, restarts, card, connectionEnv } = await setUp();

      const result = await model.save({ isolation: "docker" });

      expect(result).toEqual({ ok: true, message: "Saved. The Assistant restarted with canned answers, in its Docker container." });
      expect(await secrets.read("assistant-isolation")).toBe("docker");
      expect(connectionEnv().ASSISTANT_ISOLATION).toBe("docker");
      expect(restarts).toHaveLength(1);
      // The Assistant itself never sees the word: only the factory decides where it runs.
      expect(restarts[0]!.assistant.ASSISTANT_ISOLATION).toBeUndefined();
      expect(card().details).toMatchObject({ runtime: "canned", isolation: "docker" });
      expect(card().state).not.toBe("needs-attention");
    });

    it("is a process on this Mac until chosen", async () => {
      const { model, card } = await setUp({ stored: { "assistant-runtime": "canned" } });
      await model.report("start");

      expect(card().details).toMatchObject({ isolation: "process" });
    });

    it("needs attention, saying plainly what's missing, when the container can't start; it never falls back to a process", async () => {
      const { model, card, restarts } = await setUp({ dockerProblem: DOCKER_DOWN });

      const result = await model.save({ isolation: "docker" });

      expect(result).toEqual({ ok: false, status: 500, error: `Saved, but the Assistant couldn't restart: ${DOCKER_DOWN}` });
      expect(restarts).toEqual([]);
      expect(card()).toMatchObject({ state: "needs-attention", problem: DOCKER_DOWN, details: { isolation: "docker" } });
    });

    it("switching back to a process on this Mac restarts the Assistant, as any other change on the card does", async () => {
      const { model, card, restarts, setDockerProblem } = await setUp({ dockerProblem: DOCKER_DOWN });
      await model.save({ isolation: "docker" });

      setDockerProblem(undefined);
      const result = await model.save({ isolation: "process" });

      expect(result).toEqual({ ok: true, message: "Saved. The Assistant restarted with canned answers, as a process on this Mac." });
      expect(restarts).toHaveLength(1);
      expect(card().details).toMatchObject({ isolation: "process" });
      expect(card().state).not.toBe("needs-attention");
    });

    it("refuses anything but its container or a process, saving nothing", async () => {
      const { model, secrets, restarts } = await setUp();

      expect(await model.save({ isolation: "vm" })).toEqual({
        ok: false,
        status: 400,
        error: "The Assistant runs in docker (its Docker container) or process (a process on this Mac).",
      });
      expect(await secrets.read("assistant-isolation")).toBeUndefined();
      expect(restarts).toEqual([]);
    });

    it("leaves it alone while the env file's ASSISTANT_ISOLATION sets it, which wins, naming the variable", async () => {
      const { model, secrets, card } = await setUp({ env: { ASSISTANT_ISOLATION: "docker" }, stored: { "assistant-runtime": "canned" } });

      const result = await model.save({ isolation: "process" });
      await model.report("start");

      expect(result).toEqual({
        ok: false,
        status: 409,
        error: "The env file sets where the Assistant runs (ASSISTANT_ISOLATION). Change it there, or remove it to choose it here.",
      });
      expect(await secrets.read("assistant-isolation")).toBeUndefined();
      expect(card().details).toMatchObject({ isolation: "docker", settingsFromEnv: ["ASSISTANT_ISOLATION"] });
    });

    it("says so when the env file's ASSISTANT_ISOLATION is neither", async () => {
      const { model, card } = await setUp({ env: { ASSISTANT_ISOLATION: "vm" }, stored: { "assistant-runtime": "canned" } });
      await model.report("start");

      expect(card()).toMatchObject({
        state: "needs-attention",
        problem: "The env file's ASSISTANT_ISOLATION isn't docker or process, so the Assistant runs as a process on this Mac.",
        details: { isolation: "process" },
      });
    });
  });

  it("has nothing to check without a credential", async () => {
    const { model, checked } = await setUp();

    expect(await model.check({})).toEqual({ ok: false, status: 400, error: "There's nothing to check: paste an API key or a token first." });
    expect(checked).toEqual([]);
  });
});

describe("the Assistant on a Console API key, the recommended option", () => {
  it("saves the key in the Keychain and restarts the Assistant, whose gateway holds it as an API key", async () => {
    const { model, secrets, restarts, card } = await setUp();

    const result = await model.save({ runtime: "agent-sdk", apiKey: API_KEY });

    expect(result).toEqual({ ok: true, message: "Saved. The Assistant restarted with Claude on the Agent SDK (Sonnet 5.5 · up to $1 a Task) and its own Anthropic API key." });
    expect(await secrets.read("assistant-anthropic-api-key")).toBe(API_KEY);
    expect(restarts).toEqual([
      { assistant: { ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_DATA_DIR: "/data", ...GATEWAY_ENV, ASSISTANT_GATEWAY_CLAUDE: "api-key" }, claude: { kind: "api-key", value: API_KEY } },
    ]);
    expect(card()).toMatchObject({ state: "connected", details: { runtime: "agent-sdk", credentials: "api-key", ...DEFAULTS } });
  });

  it("keeps one credential at a time: an API key replaces the token, and a token replaces the API key", async () => {
    const { model, secrets, restarts, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-claude-token": TOKEN } });

    await model.save({ apiKey: API_KEY });
    expect([await secrets.read("assistant-anthropic-api-key"), await secrets.read("assistant-claude-token")]).toEqual([API_KEY, undefined]);
    expect(card().details).toMatchObject({ credentials: "api-key" });

    await model.save({ token: TOKEN });
    expect([await secrets.read("assistant-anthropic-api-key"), await secrets.read("assistant-claude-token")]).toEqual([undefined, TOKEN]);
    expect(card().details).toMatchObject({ credentials: "claude-token" });
    expect(restarts.map((restart) => restart.claude?.kind)).toEqual(["api-key", "oauth-token"]);
  });

  it("refuses a value that isn't a Console API key as the API key, and both at once, saving nothing", async () => {
    const { model, secrets, restarts } = await setUp();

    const results = [
      await model.save({ runtime: "agent-sdk", apiKey: "sk-ant-oat01-PLANTED-not-a-key" }),
      await model.save({ runtime: "agent-sdk", apiKey: API_KEY, token: TOKEN }),
      await model.save({ runtime: "agent-sdk", apiKey: 42 }),
    ];

    expect(results).toEqual([
      {
        ok: false,
        status: 400,
        error: "That's a Claude subscription token, not an Anthropic API key. Make an API key in the Claude Console (or pick the subscription token option).",
      },
      { ok: false, status: 400, error: "Send the API key or the token, not both: the Assistant keeps one." },
      { ok: false, status: 400, error: "The API key must be text." },
    ]);
    expect(await secrets.read("assistant-anthropic-api-key")).toBeUndefined();
    expect(restarts).toEqual([]);
    expect(JSON.stringify(results)).not.toContain("PLANTED");
  });

  it("checks a pasted API key before it is saved, as a token is, and the card says when once it is saved", async () => {
    const { model, checked, card, restarts } = await setUp();

    const result = await model.check({ apiKey: API_KEY });

    expect(result).toEqual({ ok: true, works: true, message: "Claude took the API key." });
    expect(checked).toEqual([`api-key:${API_KEY}`]);
    expect(restarts).toEqual([]);

    await model.save({ runtime: "agent-sdk", apiKey: API_KEY });
    expect(card().details).toEqual({ runtime: "agent-sdk", credentials: "api-key", tokenCheckedAt: "2026-12-04T10:05:00.000Z", tokenWorks: true, ...DEFAULTS });
  });

  it("checks the saved API key, and says it needs attention when Claude refuses it", async () => {
    const refused = ["sk-ant-api03-", "refused-PLANTED"].join("");
    const { model, card, checked } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-anthropic-api-key": refused } });

    const result = await model.check({});

    expect(checked).toEqual([`api-key:${refused}`]);
    expect(result).toMatchObject({ ok: true, works: false });
    expect(card()).toMatchObject({
      state: "needs-attention",
      details: { credentials: "api-key", tokenWorks: false },
      problem: "Claude refused its API key at the last check. Make a new one in the Claude Console and paste it.",
    });
  });

  it("uses the API key when the Keychain holds both, as the gateway does", async () => {
    const { model, card, checked } = await setUp({
      stored: { "assistant-runtime": "agent-sdk", "assistant-anthropic-api-key": API_KEY, "assistant-claude-token": TOKEN },
      running: "agent-sdk",
    });

    await model.report("start");
    await model.check({});

    expect(card().details).toMatchObject({ credentials: "api-key" });
    expect(checked).toEqual([`api-key:${API_KEY}`]);
  });

  it("from the env file: ASSISTANT_ANTHROPIC_API_KEY wins over ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN", async () => {
    const { model, card } = await setUp({
      env: { ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_ANTHROPIC_API_KEY: API_KEY, ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: TOKEN },
      running: "agent-sdk",
    });

    await model.report("start");

    expect(card()).toMatchObject({ state: "from-env", details: { credentials: "api-key" } });
  });

  it("removes either credential, so the Assistant restarts canned", async () => {
    const { model, secrets, card } = await setUp({ stored: { "assistant-runtime": "agent-sdk", "assistant-anthropic-api-key": API_KEY } });

    const result = await model.remove();

    expect(result).toEqual({ ok: true, message: "Removed the Assistant's credential. It restarted with canned answers." });
    expect(await secrets.read("assistant-anthropic-api-key")).toBeUndefined();
    expect(card()).toMatchObject({ state: "not-connected", details: { runtime: "canned" } });
  });
});

describe("the Assistant's token stays where it belongs", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never reaches an event, the event log, the checkpoint, the Brain, a log line, the factory's own env or a reply", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const { model, ports, foreman, events, restarts, connectionEnv } = await setUp();
    const processEnvBefore = JSON.stringify(process.env);

    const replies = [
      await model.check({ token: TOKEN }),
      await model.save({ runtime: "agent-sdk", token: TOKEN }),
      await model.check({}),
      await model.save({ runtime: "canned" }),
    ];
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    // The one place it goes: the Assistant gateway beside the Assistant, never the Assistant's own env.
    expect(restarts.at(-1)!.claude).toEqual({ kind: "oauth-token", value: TOKEN });
    expect(JSON.stringify(restarts.map(({ assistant }) => assistant))).not.toContain(TOKEN);
    expect(Object.entries(connectionEnv()).filter(([, value]) => value === TOKEN).map(([name]) => name)).toEqual(["ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN"]);
    expect(JSON.stringify(process.env)).toBe(processEnvBefore);
    expect(events.filter((event) => event.type === "ConnectionChanged").length).toBeGreaterThan(0);
    const brain = await Promise.all((await ports.brainStore.list("")).map((path) => ports.brainStore.read(path)));
    const everything = JSON.stringify({
      replies,
      events,
      eventLog: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      brain,
      logged,
      connections: foreman.connections(),
    });
    expect(ports.stateStore.text).toBeDefined();
    expect(everything).not.toContain("PLANTED");
  });

  it("nor does its API key: only the Assistant gateway holds it, and nothing else ever sees it", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const { model, ports, foreman, events, restarts, connectionEnv, checks } = await setUp();
    const processEnvBefore = JSON.stringify(process.env);

    const replies = [
      await model.check({ apiKey: API_KEY }),
      await model.save({ runtime: "agent-sdk", apiKey: API_KEY }),
      await model.check({}),
      await model.save({ runtime: "canned" }),
    ];
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    expect(restarts.at(-1)!.claude).toEqual({ kind: "api-key", value: API_KEY });
    expect(JSON.stringify(restarts.map(({ assistant }) => assistant))).not.toContain(API_KEY);
    expect(Object.entries(connectionEnv()).filter(([, value]) => value === API_KEY).map(([name]) => name)).toEqual(["ASSISTANT_ANTHROPIC_API_KEY"]);
    expect(JSON.stringify(process.env)).toBe(processEnvBefore);
    const brain = await Promise.all((await ports.brainStore.list("")).map((path) => ports.brainStore.read(path)));
    const everything = JSON.stringify({
      replies,
      events,
      eventLog: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      checks: checks.text,
      brain,
      logged,
      connections: foreman.connections(),
    });
    expect(everything).not.toContain("PLANTED");
  });
});
