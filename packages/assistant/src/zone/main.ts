/**
 * The Assistant's process (ADR-0004). The factory starts it with `fork` and
 * talks to it only over the IPC channel, or in its Docker container
 * (`docker run -i`) over JSON lines on stdin and stdout, using the messages
 * in protocol.ts either way (channel.ts). Its environment holds the
 * Assistant's own settings and nothing of the factory's. It reaches nothing
 * itself: every request, web pages and MCP tool calls included, goes to its Assistant gateway.
 *
 * Environment:
 * - ASSISTANT_DATA_DIR: its private folder (required);
 * - ASSISTANT_RUNTIME: `agent-sdk` for Claude on the Agent SDK, `ollama` for a local model, otherwise canned;
 * - ASSISTANT_OLLAMA_URL (default http://127.0.0.1:11434) and ASSISTANT_OLLAMA_MODEL: on a local model, Ollama's
 *   address (refused unless it is on this machine's loopback) and the model (never one of Ollama's cloud models);
 * - ASSISTANT_MODEL (default claude-sonnet-5-5), ASSISTANT_TASK_BUDGET_USD (default 1): only a
 *   listed model and a budget from 0.05 to 20 count; anything else falls back to the default, with the reason logged;
 * - ASSISTANT_CANNED_DELAY_MS: how long a canned Task takes (tests);
 * - ASSISTANT_CANNED_HOLD_FILE: a canned Task answers only once this file exists, so a test decides when it ends (tests);
 * - ASSISTANT_CONNECTORS=demo: made-up mail, calendar and Drive instead (tests, trying it out), which the heartbeat,
 *   the digest and a skip check read as if through MCP connections (the real ones read through the gateway's `/mcp-reads/…`);
 * - set by the factory only: ASSISTANT_CHANNEL=stdio in its container; ASSISTANT_GATEWAY_URL and ASSISTANT_GATEWAY_KEY, where its
 *   Assistant gateway listens on loopback (or the relay's address, from its container) and the key it carries there
 *   (in its container, the key comes as the first line on stdin instead); ASSISTANT_GATEWAY_GOOGLE=1
 *   when the gateway holds its read-only Google access, ASSISTANT_GATEWAY_GITHUB=1 when it holds its
 *   GitHub token, ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS=1 when it holds its GitHub notifications token too,
 *   and ASSISTANT_GATEWAY_CLAUDE
 *   (`api-key` or `oauth-token`) when it holds its Claude credential; ASSISTANT_GATEWAY_OLLAMA=1 when it forwards to
 *   the local model (and then it holds no Claude credential at all).
 * It never holds a token itself: not Google's, not GitHub's, not Claude's (ADR-0004,
 * amendment). Without Google access its connectors say they aren't
 * connected; if the gateway that holds it is down, they say that, and the
 * factory hears `not-connected` with the reason `gateway-down`. If Google
 * refuses its token while it runs, it tells the factory "refused"; likewise
 * if GitHub refuses its GitHub token or its notifications token.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { assistantSettingsFromEnv } from "../assistant-settings.ts";
import { DEFAULT_OLLAMA_URL, ollamaAddressProblem, ollamaModelProblem } from "../local-model.ts";
import type { GatewayClaudeKind } from "../gateway-protocol.ts";
import type { AssistantConnectorReason, AssistantConnectorState, AssistantRuntimeName, FromAssistant } from "../protocol.ts";
import { FileAccessLog } from "./access-log.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { demoConnectors, NO_CONNECTORS, type Connectors } from "./connectors.ts";
import { gatewayDownConnectors, gatewayEndpoints, GoogleConnectors, readOnlyFetch, type FetchFn, type GoogleEndpoints } from "./google-connectors.ts";
import { demoGitHub, NO_GITHUB, type GitHubConnector } from "./github-connector.ts";
import { GatewayGitHub, GITHUB_GATEWAY_DOWN, githubReadOnlyFetch, type GitHubFetchFn } from "./github-gateway-connector.ts";
import {
  demoGitHubNotifications,
  GatewayGitHubNotifications,
  GITHUB_NOTIFICATIONS_GATEWAY_DOWN,
  NO_GITHUB_NOTIFICATIONS,
  type GitHubNotificationsConnector,
} from "./github-notifications.ts";
import { FileAssistantMemory } from "./memory.ts";
import { cannedPerformer, noConnectorPerformer } from "./outbound.ts";
import type { LocalModelFetchFn } from "./ollama-runtime.ts";
import { claudeTranscripts, type AssistantRuntime } from "./runtime.ts";
import type { WebPage } from "../web-fetch.ts";
import { openChannel } from "./channel.ts";
import { gatewayWeb, type WebFetchFn } from "./web-gateway.ts";
import { gatewayMcp, MCP_GATEWAY_DOWN, type McpCaller, type McpFetchFn } from "./mcp-gateway.ts";
import { connectorMcpReads, gatewayMcpReads, MCP_READS_GATEWAY_DOWN, type McpReads } from "./mcp-reads.ts";

const env = process.env;
const dataDir = env.ASSISTANT_DATA_DIR;
const channel = await openChannel(env);
if (!dataDir || channel === undefined) {
  console.error("The Assistant runs as a child of the factory, with ASSISTANT_DATA_DIR set.");
  process.exit(1);
}
const send = (message: FromAssistant) => channel.send(message);
const memory = new FileAssistantMemory(join(dataDir, "memory"), { transcripts: claudeTranscripts(dataDir) });

/**
 * Where the Assistant gateway listens and the key the Assistant carries
 * there, if the factory started one: the key in its env as a process on the
 * Mac, or as the first line on its channel in its container.
 */
const gatewayKey = channel.gatewayKey ?? env.ASSISTANT_GATEWAY_KEY;
const gateway = env.ASSISTANT_GATEWAY_URL && gatewayKey ? { url: env.ASSISTANT_GATEWAY_URL, key: gatewayKey } : undefined;

/**
 * The owner's Gmail, Calendar and Drive through the Assistant gateway,
 * which holds the Assistant's read-only Google access, if it does; and which
 * of those it is. Without Google access every lookup says it isn't
 * connected; with a gateway that is down, every lookup says that.
 */
function ownerConnectors(): { connectors: Connectors; state: AssistantConnectorState; reason?: AssistantConnectorReason } {
  if (env.ASSISTANT_CONNECTORS === "demo") return { connectors: demoConnectors(new Date()), state: "demo" };
  if (env.ASSISTANT_GATEWAY_GOOGLE !== "1") return { connectors: NO_CONNECTORS, state: "not-connected" };
  const down = { connectors: gatewayDownConnectors(), state: "not-connected" as const, reason: "gateway-down" as const };
  if (gateway === undefined) return down;
  let endpoints: GoogleEndpoints;
  try {
    endpoints = gatewayEndpoints(gateway.url);
  } catch (error) {
    console.error(`The Assistant ignores its Assistant gateway: ${error instanceof Error ? error.message : String(error)}`);
    return down;
  }
  return {
    connectors: new GoogleConnectors({
      key: gateway.key,
      fetch: readOnlyFetch(globalThis.fetch as FetchFn, endpoints),
      endpoints,
      // Tells the factory, in one word, so the owner sees "needs attention" and can reconnect.
      onRefused: () => sayConnectors("refused"),
      // Tells the factory it can't read Google, and why, until the gateway answers again.
      onGatewayDown: () => sayConnectors("not-connected", "gateway-down"),
      onGatewayAnswered: () => {
        if (connectorReason === "gateway-down") sayConnectors("connected");
      },
    }),
    state: "connected",
  };
}
let connectorState: AssistantConnectorState;
let connectorReason: AssistantConnectorReason | undefined;
function sayConnectors(state: AssistantConnectorState, reason?: AssistantConnectorReason): void {
  if (state === connectorState && reason === connectorReason) return;
  connectorState = state;
  connectorReason = reason;
  send({ type: "ConnectorsReported", connectors: state, ...(reason !== undefined && { reason }) });
}
const owner = ownerConnectors();
const connectors = owner.connectors;
connectorState = owner.state;
connectorReason = owner.reason;
if (connectorReason === "gateway-down") console.error("The Assistant has Google access, but its Assistant gateway isn't running, so it isn't connected.");

/**
 * The owner's GitHub through the Assistant gateway, which holds the
 * Assistant's GitHub token, if it does; and whether it reaches it. Without
 * a token every lookup says GitHub isn't connected; with a gateway that is
 * down, it says that; once GitHub refuses the token, the model is told so.
 * Its notifications likewise, with the notifications token the gateway holds
 * beside it: none at all while GitHub isn't connected, and "not connected"
 * without that second token.
 */
function ownerGitHub(): {
  github: GitHubConnector;
  state: AssistantConnectorState;
  notifications?: GitHubNotificationsConnector;
  notificationsState: AssistantConnectorState;
} {
  if (env.ASSISTANT_CONNECTORS === "demo") return { github: demoGitHub(), state: "demo", notifications: demoGitHubNotifications(), notificationsState: "demo" };
  if (env.ASSISTANT_GATEWAY_GITHUB !== "1") return { github: NO_GITHUB, state: "not-connected", notificationsState: "not-connected" };
  const notificationsHeld = env.ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS === "1";
  const down = {
    github: GITHUB_GATEWAY_DOWN,
    state: "connected" as const,
    notifications: notificationsHeld ? GITHUB_NOTIFICATIONS_GATEWAY_DOWN : NO_GITHUB_NOTIFICATIONS,
    notificationsState: notificationsHeld ? ("connected" as const) : ("not-connected" as const),
  };
  if (gateway === undefined) return down;
  try {
    const readOnly = { key: gateway.key, gatewayUrl: gateway.url, fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, gateway.url) };
    return {
      // Each refusal tells the model, and the factory in one word, so the owner sees "needs attention" on the GitHub card.
      github: new GatewayGitHub({ ...readOnly, onRefused: () => sayGitHub("refused", githubNotificationsState) }),
      state: "connected",
      notifications: notificationsHeld
        ? new GatewayGitHubNotifications({ ...readOnly, onRefused: () => sayGitHub(githubState, "refused") })
        : NO_GITHUB_NOTIFICATIONS,
      notificationsState: notificationsHeld ? "connected" : "not-connected",
    };
  } catch (error) {
    console.error(`The Assistant ignores its Assistant gateway for GitHub: ${error instanceof Error ? error.message : String(error)}`);
    return down;
  }
}
let githubState: AssistantConnectorState;
let githubNotificationsState: AssistantConnectorState;
function sayGitHub(github: AssistantConnectorState, notifications: AssistantConnectorState): void {
  if (github === githubState && notifications === githubNotificationsState) return;
  githubState = github;
  githubNotificationsState = notifications;
  send({ type: "GitHubReported", github, notifications });
}
const ownedGitHub = ownerGitHub();
githubState = ownedGitHub.state;
githubNotificationsState = ownedGitHub.notificationsState;

/** Claude on the Agent SDK with ASSISTANT_RUNTIME=agent-sdk, a local model with `ollama`, canned answers otherwise: the factory hears which. */
const runtimeName: AssistantRuntimeName = env.ASSISTANT_RUNTIME === "agent-sdk" ? "agent-sdk" : env.ASSISTANT_RUNTIME === "ollama" ? "ollama" : "canned";
/** On a local model: Ollama's address and the model. Each Task refuses an address off this machine, or a cloud model. */
const local = { address: env.ASSISTANT_OLLAMA_URL?.trim() || DEFAULT_OLLAMA_URL, model: env.ASSISTANT_OLLAMA_MODEL?.trim() || undefined };
if (runtimeName === "ollama") {
  const problem = ollamaAddressProblem(local.address) ?? (local.model === undefined ? "No local model is picked." : ollamaModelProblem(local.model));
  if (problem !== undefined) console.error(`The Assistant's local model won't answer: ${problem}`);
}
/** The Claude model and per-Task budget: the default for anything unknown, and the log says which variable was wrong. */
const settings = assistantSettingsFromEnv(env);
if (runtimeName === "agent-sdk") for (const problem of settings.problems) console.error(`The Assistant ignores a setting: ${problem}`);

async function runtime(): Promise<AssistantRuntime> {
  if (runtimeName === "canned") {
    const holdFile = env.ASSISTANT_CANNED_HOLD_FILE;
    return new CannedResearchRuntime({ delayMs: Number(env.ASSISTANT_CANNED_DELAY_MS ?? 0) || 0, ...(holdFile && { holdFile }) });
  }
  if (runtimeName === "ollama") {
    const { localModelFetch, OllamaRuntime } = await import("./ollama-runtime.ts");
    // Only through its gateway, and only if the gateway forwards to the local model.
    const localGateway = env.ASSISTANT_GATEWAY_OLLAMA === "1" ? gateway : undefined;
    return new OllamaRuntime({
      ...local,
      gateway: localGateway,
      fetch: localGateway === undefined ? undefined : localModelFetch(globalThis.fetch as LocalModelFetchFn, localGateway.url),
      connectors: connectorState,
      github: () => githubState,
      githubNotifications: () => githubNotificationsState,
    });
  }
  const { AgentSdkRuntime } = await import("./agent-sdk-runtime.ts");
  const claudeKind = (["api-key", "oauth-token"] as const).find((kind: GatewayClaudeKind) => kind === env.ASSISTANT_GATEWAY_CLAUDE);
  return new AgentSdkRuntime({
    dataDir: dataDir!,
    // Its Claude credential stays with the gateway: it knows only which kind, and the gateway's address and key.
    ...(claudeKind !== undefined && { claude: { kind: claudeKind, ...(gateway !== undefined && { gateway }) } }),
    model: settings.model,
    taskBudgetUsd: settings.taskBudgetUsd,
    path: env.PATH ?? "/usr/bin:/bin",
    connectors: connectorState,
    github: () => githubState,
    githubNotifications: () => githubNotificationsState,
  });
}

/**
 * Its `web_fetch`: public pages through the gateway's credential-free `/web`
 * route, which checks every address after DNS. Without a gateway, no
 * `web_fetch` at all: nothing in this process reaches the web itself.
 */
function ownerWeb(): ((url: string) => Promise<WebPage>) | undefined {
  if (gateway === undefined) return undefined;
  try {
    return gatewayWeb(globalThis.fetch as WebFetchFn, gateway.url, gateway.key);
  } catch (error) {
    console.error(`The Assistant reads no web pages: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
const web = ownerWeb();

/**
 * Its calls to the owner's MCP connections' On tools (ADR-0017): only
 * through the gateway's `/mcp/<name>` route, which holds each connection's
 * URL and credential and checks every call. Without a gateway, every call
 * says the gateway is down: nothing in this process reaches an MCP server.
 */
function ownerMcp(): McpCaller {
  if (gateway === undefined) return MCP_GATEWAY_DOWN;
  try {
    return gatewayMcp(globalThis.fetch as McpFetchFn, gateway.url, gateway.key);
  } catch (error) {
    console.error(`The Assistant calls no MCP tools: ${error instanceof Error ? error.message : String(error)}`);
    return MCP_GATEWAY_DOWN;
  }
}

/**
 * Its model-free reads of the owner's mail and calendar, for the heartbeat,
 * the digest and a schedule's skip check (spec #225): only through the
 * gateway's `/mcp-reads/…` route, on the owner's MCP connections to
 * Google's Gmail and Calendar servers. With demo connectors, their made-up
 * mail and meeting instead. Without a gateway, neither is connected.
 */
function ownerMcpReads(): McpReads {
  if (env.ASSISTANT_CONNECTORS === "demo") return connectorMcpReads(connectors);
  if (gateway === undefined) return MCP_READS_GATEWAY_DOWN;
  try {
    return gatewayMcpReads(globalThis.fetch as McpFetchFn, gateway.url, gateway.key);
  } catch (error) {
    console.error(`The Assistant reads no mail or calendar without a model: ${error instanceof Error ? error.message : String(error)}`);
    return MCP_READS_GATEWAY_DOWN;
  }
}

await mkdir(join(dataDir, "workspace"), { recursive: true, mode: 0o700 });
const assistant = createAssistant({
  runtime: await runtime(),
  memory,
  connectors,
  github: ownedGitHub.github,
  ...(ownedGitHub.notifications !== undefined && { githubNotifications: ownedGitHub.notifications }),
  ...(web !== undefined && { web }),
  mcp: ownerMcp(),
  mcpReads: ownerMcpReads(),
  // What it looked up, never what it read: the factory reads it only by asking (README "What the Assistant read").
  accessLog: new FileAccessLog(join(dataDir, "access-log.jsonl")),
  now: () => new Date(),
  send,
  // Until a connector can act, an approved action is carried out only by the canned stand-in.
  performer: runtimeName === "canned" ? cannedPerformer : noConnectorPerformer,
});
channel.onMessage((message) => {
  assistant.handle(message).catch((error: unknown) => console.error("The Assistant failed to handle a message", error));
});
// The factory went away: so does the Assistant.
channel.onClose(() => process.exit(0));
send({
  type: "Ready",
  pid: process.pid,
  cwd: process.cwd(),
  connectors: connectorState,
  ...(connectorReason !== undefined && { connectorsReason: connectorReason }),
  github: githubState,
  githubNotifications: githubNotificationsState,
  runtime: runtimeName,
  // What it runs on, for the model card: only on Claude, since canned answers use no model.
  ...(runtimeName === "agent-sdk" && { model: settings.model, taskBudgetUsd: settings.taskBudgetUsd }),
  ...(runtimeName === "ollama" && local.model !== undefined && ollamaModelProblem(local.model) === undefined && { model: local.model }),
});
