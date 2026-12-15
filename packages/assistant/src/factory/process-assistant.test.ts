import type { AssistantHeartbeatReport, AssistantReport } from "@software-factory/foreman";
import { mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assistantProcessEnv, checkAssistantDataDir, ProcessAssistant, type ProcessAssistantOptions } from "./process-assistant.ts";
import { gatewayConfigFromEnv } from "./process-gateway.ts";
import { inMode, MODES, type Mode } from "./test-modes.ts";

const started: ProcessAssistant[] = [];
afterEach(() => {
  for (const assistant of started.splice(0)) assistant.stop();
});

function tempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-process-")));
}

/** A ProcessAssistant that runs in `mode`: a process on the Mac, or its container behind the fake container runner. */
function make(mode: Mode, options: ProcessAssistantOptions): ProcessAssistant {
  const instance = new ProcessAssistant(inMode(mode, options));
  started.push(instance);
  return instance;
}

function assistant(env: Record<string, string> = {}, mode: Mode = "process") {
  const dataDir = join(tempDir(), "assistant");
  const instance = make(mode, { dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "", ...env } });
  return { instance, dataDir };
}

function collect() {
  const reports: AssistantReport[] = [];
  return { reports, onReport: async (report: AssistantReport) => void reports.push(report) };
}

describe.each(MODES)("the Assistant's process, run as a %s", (mode) => {
  it("does a research Task in a process of its own, working in its own folder", async () => {
    const { instance, dataDir } = assistant({}, mode);
    const { reports, onReport } = collect();

    await instance.startTask({ taskId: "t1", text: "TOML parsers for Node" }, onReport);

    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ type: "Answered", taskId: "t1" }));
    expect(reports[0]).toMatchObject({ type: "CostReported", taskId: "t1", cost: { estimatedUsd: 0.01 } });
    expect((reports.at(-1) as { result: string }).result).toContain("TOML parsers for Node");
    const info = instance.processInfo()!;
    expect(info.pid).not.toBe(process.pid);
    expect(info.cwd).toBe(join(dataDir, "workspace"));
  });

  it("reads the factory's env when its process starts, so values connected since the factory started reach it", async () => {
    const dataDir = join(tempDir(), "assistant");
    let env: Record<string, string> = { PATH: process.env.PATH ?? "" };
    const instance = make(mode, { dataDir, forbiddenDirs: [], env: () => env });
    env = { ...env, ASSISTANT_CONNECTORS: "demo" };
    const reports: AssistantHeartbeatReport[] = [];

    await instance.heartbeat(
      { heartbeatId: "h1", at: "2026-12-04T06:00:00.000Z", digest: true, timeZone: "Asia/Jerusalem" },
      async (report) => void reports.push(report),
    );

    // The demo connectors, set after the factory made its launcher, have mail to report.
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect((reports[0] as { digest?: string }).digest).not.toContain("No unread mail.");
  });

  it("answers a Task's order_status from the factory's answer, which gets only the Order id it asked about", async () => {
    const { instance } = assistant({}, mode);
    const asked: (string | undefined)[] = [];
    instance.onOrderStatusAsked((orderId) => {
      asked.push(orderId);
      return `Order ${orderId ?? "latest"}: Building.`;
    });
    const { reports, onReport } = collect();

    await instance.startTask({ taskId: "t1", text: "order status 0f3a6976" }, onReport);

    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ type: "Answered", taskId: "t1", result: "Order 0f3a6976: Building." }));
    expect(asked).toEqual(["0f3a6976"]);
  });

  it("keeps its memory in its own data folder", async () => {
    const { instance, dataDir } = assistant({}, mode);
    const { reports, onReport } = collect();

    await instance.startTask({ taskId: "t1", text: "remember me" }, onReport);
    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"));

    expect(readFileSync(join(dataDir, "memory", "tasks.jsonl"), "utf8")).toContain('"text":"remember me"');
  });

  it("checks in on a heartbeat with its own connectors, and remembers it privately", async () => {
    const { instance, dataDir } = assistant({}, mode);
    const reports: AssistantHeartbeatReport[] = [];

    await instance.heartbeat(
      { heartbeatId: "h1", at: "2026-12-04T06:00:00.000Z", digest: true, timeZone: "Asia/Jerusalem" },
      async (report) => void reports.push(report),
    );

    // Without Gmail and Calendar MCP connections (and so no gateway) its digest says mail and the calendar aren't connected.
    await vi.waitFor(() =>
      expect(reports).toEqual([
        {
          type: "HeartbeatReported",
          heartbeatId: "h1",
          urgent: [],
          digest: [
            "Good morning. Your digest for Friday 4 December:",
            "• Calendar: not connected.",
            "• Mail: not connected.",
            "Set search_threads On on a Gmail MCP connection, and list_events On on a Google Calendar one, in Assistant settings to see them here.",
          ].join("\n"),
        },
      ]),
    );
    expect(readFileSync(join(dataDir, "memory", "heartbeats.jsonl"), "utf8")).toContain('"heartbeatId":"h1"');
    // Private to the owner's user: other users, and sandboxes running as them, can't read it.
    expect(statSync(join(dataDir, "memory", "heartbeats.jsonl")).mode & 0o777).toBe(0o600);
    expect(statSync(join(dataDir, "memory")).mode & 0o777).toBe(0o700);
  });

  describe("says what its process runs, as the process itself chose it", () => {
    it("canned, without ASSISTANT_RUNTIME: no model", async () => {
      expect(await assistant({ ASSISTANT_MODEL: "claude-opus-5-5" }, mode).instance.running()).toEqual({ runtime: "canned" });
    });

    it("Claude on the Agent SDK, with ASSISTANT_RUNTIME=agent-sdk, on Sonnet 5.5 with a $1 budget by default", async () => {
      expect(await assistant({ ASSISTANT_RUNTIME: "agent-sdk" }, mode).instance.running()).toEqual({
        runtime: "agent-sdk",
        model: "claude-sonnet-5-5",
        taskBudgetUsd: 1,
      });
    });

    it("on the model and budget its env names", async () => {
      const env = { ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_MODEL: "claude-opus-5-5", ASSISTANT_TASK_BUDGET_USD: "2.5" };
      expect(await assistant(env, mode).instance.running()).toEqual({ runtime: "agent-sdk", model: "claude-opus-5-5", taskBudgetUsd: 2.5 });
    });

    it("on the default model and budget when its env names an unknown model or a budget out of range", async () => {
      const env = { ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_MODEL: "claude-unknown-1", ASSISTANT_TASK_BUDGET_USD: "100" };
      expect(await assistant(env, mode).instance.running()).toEqual({ runtime: "agent-sdk", model: "claude-sonnet-5-5", taskBudgetUsd: 1 });
    });
  });

  describe("says whether it reads the owner's Gmail, Calendar and Drive", () => {
    it("not connected, without Google credentials", async () => {
      expect(await assistant({}, mode).instance.connectors()).toBe("not-connected");
    });

    it("demo, with made-up demo data", async () => {
      expect(await assistant({ ASSISTANT_CONNECTORS: "demo" }, mode).instance.connectors()).toBe("demo");
    });

    it("connected, with its own Google credentials, and never hands the factory a credential", async () => {
      const secrets = { ASSISTANT_GOOGLE_CLIENT_ID: "client-id-x1", ASSISTANT_GOOGLE_CLIENT_SECRET: "client-secret-x2", ASSISTANT_GOOGLE_REFRESH_TOKEN: "refresh-token-x3" };
      const { instance } = assistant(secrets, mode);

      const state = await instance.connectors();

      expect(state).toBe("connected");
      const heard = JSON.stringify({ state, info: instance.processInfo() });
      for (const secret of Object.values(secrets)) expect(heard).not.toContain(secret);
    });

    it("refused, once Google refuses its token while it looks something up: it says so by itself, in one word", async () => {
      // A Google on loopback that refuses every refresh, as for a revoked grant.
      const asked: string[] = [];
      const google = createServer((request, response) => {
        asked.push(`${request.method} ${request.url}`);
        response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_grant" }));
      });
      await new Promise<void>((done) => google.listen(0, "127.0.0.1", done));
      const { port } = google.address() as AddressInfo;
      const secrets = { ASSISTANT_GOOGLE_CLIENT_ID: "client-id-y1", ASSISTANT_GOOGLE_CLIENT_SECRET: "client-secret-y2", ASSISTANT_GOOGLE_REFRESH_TOKEN: "refresh-token-y3" };
      const { instance } = assistant({ ...secrets, ASSISTANT_GOOGLE_API_BASE: `http://127.0.0.1:${port}/google` }, mode);
      const heard: string[] = [];
      instance.onConnectorsChanged((state) => heard.push(state));

      try {
        expect(await instance.connectors()).toBe("connected");
        // A Task's Gmail search: the heartbeat reads mail through MCP connections now (spec #225), never these connectors.
        await instance.startTask({ taskId: "t1", text: "look up mail: invoice" }, collect().onReport);

        await vi.waitFor(() => expect(heard).toEqual(["refused"]));
        expect(await instance.connectors()).toBe("refused");
        expect(asked.every((request) => request === "POST /google/token")).toBe(true);
        expect(asked.length).toBeGreaterThan(0);
      } finally {
        google.close();
      }
    });
  });

  describe("says whether it reads the owner's GitHub, and its notifications", () => {
    it("not connected, without a GitHub token; demo, with demo connectors", async () => {
      expect(await assistant({}, mode).instance.github()).toEqual({ github: "not-connected", notifications: "not-connected" });
      expect(await assistant({ ASSISTANT_CONNECTORS: "demo" }, mode).instance.github()).toEqual({ github: "demo", notifications: "demo" });
    });

    it("refused, once GitHub refuses a token while it looks something up: it says so by itself, for each token, in one word", async () => {
      // A GitHub on loopback that refuses every token, as for a revoked one.
      const github = createServer((request, response) => {
        request.resume();
        response.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ message: "Bad credentials" }));
      });
      await new Promise<void>((done) => github.listen(0, "127.0.0.1", done));
      const { port } = github.address() as AddressInfo;
      const tokens = { ASSISTANT_GITHUB_TOKEN: ["github_pat_", "revokedToken0123456789"].join(""), ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN: ["ghp_", "revokedNotifications0123"].join("") };
      const { instance } = assistant({ ...tokens, ASSISTANT_GITHUB_API_BASE: `http://127.0.0.1:${port}` }, mode);
      const heard: unknown[] = [];
      instance.onGitHubChanged((state) => heard.push(state));
      const { reports, onReport } = collect();

      try {
        expect(await instance.github()).toEqual({ github: "connected", notifications: "connected" });
        await instance.startTask({ taskId: "t1", text: "look up github: crash" }, onReport);
        await vi.waitFor(() => expect(heard).toEqual([{ github: "refused", notifications: "connected" }]));
        await instance.startTask({ taskId: "t2", text: "look up github notifications" }, onReport);
        await vi.waitFor(() => expect(heard.at(-1)).toEqual({ github: "refused", notifications: "refused" }));

        expect(await instance.github()).toEqual({ github: "refused", notifications: "refused" });
        expect(JSON.stringify({ heard, reports })).not.toContain(tokens.ASSISTANT_GITHUB_TOKEN);
      } finally {
        github.close();
      }
    });
  });

  it("counts unread mail for a schedule's skip check in its process", async () => {
    const { instance } = assistant({ ASSISTANT_CONNECTORS: "demo" }, mode);
    expect(await instance.countUnreadMail({ from: "ops@example.com" })).toBe(1);
    expect(await instance.countUnreadMail({ matching: "nothing like this" })).toBe(0);
  });

  it("says why it couldn't count unread mail", async () => {
    await expect(assistant({}, mode).instance.countUnreadMail({ from: "ops@example.com" })).rejects.toThrow(
      // As a process it has no gateway without MCP connections; in its container it has one, holding no Gmail connection.
      /gateway-down|There is no MCP connection on gmailmcp\.googleapis\.com/,
    );
  });

  it("fails the Tasks in flight when its process dies, and starts again for the next Task", async () => {
    const { instance } = assistant({ ASSISTANT_CANNED_DELAY_MS: "10000" }, mode);
    const first = collect();
    await instance.startTask({ taskId: "t1", text: "slow" }, first.onReport);

    process.kill(instance.processInfo()!.pid, "SIGKILL");

    await vi.waitFor(() =>
      expect(first.reports).toEqual([{ type: "Failed", taskId: "t1", reason: "The Assistant's process stopped." }]),
    );
    const second = collect();
    await instance.startTask({ taskId: "t2", text: "again" }, second.onReport);
    expect(instance.processInfo()?.pid).toBeGreaterThan(0);
  });

  it("restarts with the env as it is now, failing the Tasks in flight as a restart does, and keeps the new process's Tasks", async () => {
    const dataDir = join(tempDir(), "assistant");
    let env: Record<string, string> = { PATH: process.env.PATH ?? "", ASSISTANT_CANNED_DELAY_MS: "10000" };
    const instance = make(mode, { dataDir, forbiddenDirs: [], env: () => env });
    const first = collect();
    await instance.startTask({ taskId: "t1", text: "slow" }, first.onReport);
    const before = instance.processInfo()!.pid;

    env = { PATH: process.env.PATH ?? "" };
    await instance.restart();

    const after = instance.processInfo()?.pid;
    expect(after).toBeGreaterThan(0);
    expect(after).not.toBe(before);
    expect(first.reports).toEqual([{ type: "Failed", taskId: "t1", reason: "The Assistant restarted with its new connections, so it stopped this Task." }]);
    // The new process has no canned delay: it answers straight away, and the old process's exit doesn't touch its Task.
    const second = collect();
    await instance.startTask({ taskId: "t2", text: "again" }, second.onReport);
    await vi.waitFor(() => expect(second.reports.at(-1)).toMatchObject({ type: "Answered", taskId: "t2" }));
  });

  it("doesn't start a process on restart when none was running: the next Task starts it with the new env", async () => {
    const { instance } = assistant({}, mode);

    await instance.restart();

    expect(instance.processInfo()).toBeUndefined();
  });
});

describe("the Assistant's process env and gateway config", () => {

  it("gets its own settings and the gateway's address and key, but none of its tokens, and nothing of the factory's", () => {
    const env = assistantProcessEnv(
      {
        PATH: "/usr/bin",
        HOME: "/Users/owner",
        ASSISTANT_ANTHROPIC_API_KEY: "sk-ant-assistant",
        ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-assistant",
        ASSISTANT_GOOGLE_CLIENT_ID: "client-id",
        ASSISTANT_GOOGLE_CLIENT_SECRET: "client-secret",
        ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//refresh",
        ASSISTANT_GOOGLE_API_BASE: "http://127.0.0.1:1/google",
        // Only the factory sets the gateway's variables.
        ASSISTANT_GATEWAY_URL: "http://127.0.0.1:2",
        ASSISTANT_GATEWAY_KEY: "from-the-env-file",
        ASSISTANT_RUNTIME: "agent-sdk",
        ASSISTANT_MODEL: "claude-sonnet-5-5",
        ANTHROPIC_API_KEY: "sk-ant-factory",
        CLAUDE_CODE_OAUTH_TOKEN: "factory-oauth",
        GH_TOKEN: "ghp_factory",
        GITHUB_TOKEN: "ghp_factory",
        SLACK_BOT_TOKEN: "xoxb-factory",
        FACTORY_BRAIN_PATH: "/Users/owner/factory-brain",
        FACTORY_REPOS_DIR: "/Users/owner/repos",
        FACTORY_AGENT_RUNNER: "sandcastle",
        DOCKER_HOST: "unix:///var/run/docker.sock",
        SSH_AUTH_SOCK: "/tmp/ssh-agent",
        NODE_OPTIONS: "--require ./hook.js",
      },
      "/data/assistant",
      { holds: { google: true, claude: "api-key" }, url: "http://127.0.0.1:4100", key: "gateway-key" },
    );

    expect(env).toEqual({
      PATH: "/usr/bin",
      ASSISTANT_DATA_DIR: "/data/assistant",
      ASSISTANT_RUNTIME: "agent-sdk",
      ASSISTANT_MODEL: "claude-sonnet-5-5",
      ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100",
      ASSISTANT_GATEWAY_KEY: "gateway-key",
      ASSISTANT_GATEWAY_GOOGLE: "1",
      ASSISTANT_GATEWAY_CLAUDE: "api-key",
    });
  });

  it("is told what the gateway would hold, but not where it is, when the gateway couldn't start", () => {
    const env = assistantProcessEnv({ PATH: "/usr/bin", ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//refresh" }, "/data/assistant", {
      holds: { google: true, claude: "oauth-token" },
    });

    expect(env).toEqual({ PATH: "/usr/bin", ASSISTANT_DATA_DIR: "/data/assistant", ASSISTANT_GATEWAY_GOOGLE: "1", ASSISTANT_GATEWAY_CLAUDE: "oauth-token" });
  });

  it("hands the gateway the Assistant's tokens: Google's three values (with the fake Google's base), and its Console API key ahead of its Claude token", () => {
    const env = {
      PATH: "/usr/bin",
      ASSISTANT_GOOGLE_CLIENT_ID: "client-id",
      ASSISTANT_GOOGLE_CLIENT_SECRET: "client-secret",
      ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//refresh",
      ASSISTANT_GOOGLE_API_BASE: "http://127.0.0.1:1/google",
      ASSISTANT_ANTHROPIC_API_KEY: "sk-ant-key",
      ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-token",
      SLACK_BOT_TOKEN: "xoxb-factory",
    };

    expect(gatewayConfigFromEnv(env, "gateway-key")).toEqual({
      holds: { google: true, claude: "api-key" },
      config: {
        key: "gateway-key",
        google: { clientId: "client-id", clientSecret: "client-secret", refreshToken: "1//refresh", apiBase: "http://127.0.0.1:1/google" },
        claude: { kind: "api-key", value: "sk-ant-key" },
      },
    });
    expect(gatewayConfigFromEnv({ ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-token", ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//only-part" }, "k")).toEqual({
      holds: { google: false, claude: "oauth-token" },
      config: { key: "k", claude: { kind: "oauth-token", value: "sk-ant-oat01-token" } },
    });
    // Demo connectors read nothing of Google's; with nothing to hold there is no gateway.
    expect(gatewayConfigFromEnv({ ...env, ASSISTANT_CONNECTORS: "demo", ASSISTANT_ANTHROPIC_API_KEY: "", ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "" }, "k")).toBeUndefined();
  });

  it("on a local model, hands the gateway Ollama's loopback address and never the Assistant's Claude credential", () => {
    const env = {
      PATH: "/usr/bin",
      ASSISTANT_RUNTIME: "ollama",
      ASSISTANT_OLLAMA_URL: "http://127.0.0.1:11434",
      ASSISTANT_OLLAMA_MODEL: "llama3.2",
      ASSISTANT_ANTHROPIC_API_KEY: "sk-ant-key",
      ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-token",
      ASSISTANT_ANTHROPIC_API_BASE: "http://127.0.0.1:9/anthropic",
    };

    expect(gatewayConfigFromEnv(env, "k")).toEqual({ holds: { google: false, ollama: true }, config: { key: "k", ollamaBase: "http://127.0.0.1:11434" } });
    // Ollama's own default address when none is set.
    expect(gatewayConfigFromEnv({ ASSISTANT_RUNTIME: "ollama" }, "k")?.config).toEqual({ key: "k", ollamaBase: "http://127.0.0.1:11434" });
    // An address off this machine isn't handed on: the gateway holds no local model, and the Assistant says why.
    expect(gatewayConfigFromEnv({ ...env, ASSISTANT_OLLAMA_URL: "http://ollama.example.com:11434" }, "k")).toBeUndefined();
    // Off the local model, no Ollama.
    expect(gatewayConfigFromEnv({ ...env, ASSISTANT_RUNTIME: "agent-sdk" }, "k")?.holds).toEqual({ google: false, claude: "api-key" });

    expect(assistantProcessEnv(env, "/data/assistant", { holds: { google: false, ollama: true }, url: "http://127.0.0.1:4100", key: "gateway-key" })).toEqual({
      PATH: "/usr/bin",
      ASSISTANT_DATA_DIR: "/data/assistant",
      ASSISTANT_RUNTIME: "ollama",
      ASSISTANT_OLLAMA_URL: "http://127.0.0.1:11434",
      ASSISTANT_OLLAMA_MODEL: "llama3.2",
      ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100",
      ASSISTANT_GATEWAY_KEY: "gateway-key",
      ASSISTANT_GATEWAY_OLLAMA: "1",
    });
    expect(assistantProcessEnv({ ASSISTANT_GATEWAY_OLLAMA: "1" }, "/data/assistant")).toEqual({ ASSISTANT_DATA_DIR: "/data/assistant" });
  });

  it("hands the gateway the Assistant's GitHub token (with the fake GitHub's base), and the Assistant only the word that it holds one", () => {
    const token = ["github_pat_", "assistantToken0123456789"].join("");
    const env = { PATH: "/usr/bin", ASSISTANT_GITHUB_TOKEN: token, ASSISTANT_GITHUB_API_BASE: "http://127.0.0.1:1/github" };

    expect(gatewayConfigFromEnv(env, "k")).toEqual({ holds: { google: false, github: true }, config: { key: "k", github: { token, apiBase: "http://127.0.0.1:1/github" } } });
    // Demo connectors read nothing of GitHub's either.
    expect(gatewayConfigFromEnv({ ...env, ASSISTANT_CONNECTORS: "demo" }, "k")).toBeUndefined();

    expect(assistantProcessEnv(env, "/data/assistant", { holds: { google: false, github: true }, url: "http://127.0.0.1:4100", key: "gateway-key" })).toEqual({
      PATH: "/usr/bin",
      ASSISTANT_DATA_DIR: "/data/assistant",
      ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100",
      ASSISTANT_GATEWAY_KEY: "gateway-key",
      ASSISTANT_GATEWAY_GITHUB: "1",
    });
    expect(assistantProcessEnv({ ASSISTANT_GATEWAY_GITHUB: "1" }, "/data/assistant")).toEqual({ ASSISTANT_DATA_DIR: "/data/assistant" });
  });

  it("hands the gateway the notifications token beside the GitHub token, and the Assistant only the word that it holds one", () => {
    const token = ["github_pat_", "assistantToken0123456789"].join("");
    const notificationsToken = ["ghp_", "notificationsToken0123456789"].join("");
    const env = { PATH: "/usr/bin", ASSISTANT_GITHUB_TOKEN: token, ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN: notificationsToken };

    const gateway = gatewayConfigFromEnv(env, "k");
    expect(gateway).toEqual({ holds: { google: false, github: true, githubNotifications: true }, config: { key: "k", github: { token, notificationsToken } } });
    // Notifications come with GitHub for the Assistant, never on their own.
    expect(gatewayConfigFromEnv({ ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN: notificationsToken }, "k")).toBeUndefined();

    const assistant = assistantProcessEnv(env, "/data/assistant", { holds: gateway!.holds, url: "http://127.0.0.1:4100", key: "gateway-key" });
    expect(assistant).toEqual({
      PATH: "/usr/bin",
      ASSISTANT_DATA_DIR: "/data/assistant",
      ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100",
      ASSISTANT_GATEWAY_KEY: "gateway-key",
      ASSISTANT_GATEWAY_GITHUB: "1",
      ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS: "1",
    });
    expect(JSON.stringify(assistant)).not.toContain(notificationsToken);
    expect(assistantProcessEnv({ ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS: "1" }, "/data/assistant")).toEqual({ ASSISTANT_DATA_DIR: "/data/assistant" });
  });

  it("refuses a data folder inside the Brain or the Target Repo clones, or one that holds them", () => {
    const forbidden = ["/Users/owner/factory-brain", "/Users/owner/.local/share/software-factory/repos"];

    expect(checkAssistantDataDir("/Users/owner/.local/share/software-factory/assistant", forbidden)).toBeUndefined();
    expect(checkAssistantDataDir("/Users/owner/factory-brain/assistant", forbidden)).toBe(
      "The Assistant's data folder /Users/owner/factory-brain/assistant overlaps /Users/owner/factory-brain, which the factory uses. Its memory must stay out of the Brain and the Target Repos.",
    );
    expect(checkAssistantDataDir("/Users/owner/.local/share/software-factory/repos/kobikis/app", forbidden)).toMatch(/overlaps/);
    expect(checkAssistantDataDir("/Users/owner", forbidden)).toMatch(/overlaps/);
  });

  it("won't start in a data folder the factory uses", async () => {
    const brain = tempDir();
    const instance = new ProcessAssistant({ dataDir: join(brain, "assistant"), forbiddenDirs: [brain], env: {} });
    started.push(instance);

    await expect(instance.startTask({ taskId: "t1", text: "hi" }, async () => {})).rejects.toThrow(/overlaps/);
    expect(instance.processInfo()).toBeUndefined();
  });
});

describe("an approved GitHub write, made by the gateway on the factory's word", () => {
  it("says no answer came yet when GitHub is slow, and passes on the answer that comes later", async () => {
    // A GitHub on loopback that holds the write until the test lets it answer.
    let answer: (() => void) | undefined;
    const github = createServer((request, response) => {
      request.resume();
      answer = () =>
        response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ html_url: "https://github.com/octo-org/widgets/issues/12#issuecomment-5" }));
    });
    await new Promise<void>((done) => github.listen(0, "127.0.0.1", done));
    const { port } = github.address() as AddressInfo;
    const dataDir = join(tempDir(), "assistant");
    const env = { PATH: process.env.PATH ?? "", ASSISTANT_GITHUB_TOKEN: ["github_pat_", "slowWrite0123456789"].join(""), ASSISTANT_GITHUB_API_BASE: `http://127.0.0.1:${port}` };
    const instance = new ProcessAssistant({ dataDir, forbiddenDirs: [], env, githubWriteTimeoutMs: 300 });
    started.push(instance);
    const late: unknown[] = [];

    try {
      const outcome = await instance.writeGitHub(
        { writeId: "inbox-1", write: { op: "comment", repo: "octo-org/widgets", number: 12, body: "Thanks!" } },
        (later) => late.push(later),
      );

      expect(outcome).toEqual({ performed: false, unknown: true, detail: "No answer from GitHub yet; it may still have posted. Check GitHub." });
      await vi.waitFor(() => expect(answer).toBeDefined());
      answer!();
      await vi.waitFor(() =>
        expect(late).toEqual([{ performed: true, detail: "Posted the comment on octo-org/widgets#12.", url: "https://github.com/octo-org/widgets/issues/12#issuecomment-5" }]),
      );
    } finally {
      github.closeAllConnections();
      github.close();
    }
  });
});
