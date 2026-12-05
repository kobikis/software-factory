/**
 * The Assistant's process (ADR-0004). The factory starts it with `fork` and
 * talks to it only over the IPC channel, using the messages in protocol.ts.
 * Its environment holds the Assistant's own settings and credentials and
 * nothing of the factory's.
 *
 * Environment:
 * - ASSISTANT_DATA_DIR: its private folder (required);
 * - ASSISTANT_RUNTIME: `agent-sdk` for Claude on the Agent SDK, `ollama` for a local model, otherwise canned;
 * - ASSISTANT_OLLAMA_URL (default http://127.0.0.1:11434) and ASSISTANT_OLLAMA_MODEL: on a local model, Ollama's
 *   address (refused unless it is on this machine's loopback) and the model (never one of Ollama's cloud models);
 * - ASSISTANT_MODEL (default claude-sonnet-5-5), ASSISTANT_TASK_BUDGET_USD (default 1): only a
 *   listed model and a budget from 0.05 to 20 count; anything else falls back to the default, with the reason logged;
 * - ASSISTANT_CANNED_DELAY_MS: how long a canned Task takes (tests);
 * - ASSISTANT_CONNECTORS=demo: made-up mail, calendar and Drive instead (tests, trying it out);
 * - set by the factory only: ASSISTANT_GATEWAY_URL and ASSISTANT_GATEWAY_KEY, where its
 *   Assistant gateway listens on loopback and the key it carries there; ASSISTANT_GATEWAY_GOOGLE=1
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
import { lookup } from "node:dns/promises";
import { mkdir } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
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
import { fetchPublicPage, type WebTransport } from "./web-fetch.ts";

const env = process.env;
const dataDir = env.ASSISTANT_DATA_DIR;
if (!dataDir || !process.send) {
  console.error("The Assistant runs as a child of the factory, with ASSISTANT_DATA_DIR set.");
  process.exit(1);
}
const send = (message: FromAssistant) => process.send!(message);
const memory = new FileAssistantMemory(join(dataDir, "memory"), { transcripts: claudeTranscripts(dataDir) });

/** Where the Assistant gateway listens and the key the Assistant carries there, if the factory started one. */
const gateway = env.ASSISTANT_GATEWAY_URL && env.ASSISTANT_GATEWAY_KEY ? { url: env.ASSISTANT_GATEWAY_URL, key: env.ASSISTANT_GATEWAY_KEY } : undefined;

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

const WEB_TIMEOUT_MS = 20_000;

/**
 * The network under web_fetch: resolves names, and GETs a URL connecting to
 * the address web-fetch.ts already checked, never resolving the name again.
 * TLS still checks the certificate against the URL's name.
 */
const pinnedWebTransport: WebTransport = {
  async resolve(hostname) {
    return (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
  },
  get(url, address, maxBytes) {
    const family = address.includes(":") ? 6 : 4;
    const client = url.startsWith("https:") ? https : http;
    return new Promise((resolve, reject) => {
      const outgoing = client.request(
        url,
        {
          method: "GET",
          headers: { "user-agent": "software-factory-assistant", accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" },
          timeout: WEB_TIMEOUT_MS,
          lookup: (_hostname, options, callback) => {
            if ((options as { all?: boolean }).all)
              (callback as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address, family }]);
            else (callback as (e: null, a: string, f: number) => void)(null, address, family);
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          let truncated = false;
          response.on("data", (chunk: Buffer) => {
            if (truncated) return;
            const room = maxBytes - size;
            if (chunk.length > room) {
              chunks.push(chunk.subarray(0, room));
              size = maxBytes;
              truncated = true;
              response.destroy();
              finish();
              return;
            }
            chunks.push(chunk);
            size += chunk.length;
          });
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            const location = response.headers.location;
            const contentType = response.headers["content-type"];
            resolve({
              status: response.statusCode ?? 0,
              ...(location !== undefined && { location }),
              ...(contentType !== undefined && { contentType }),
              body: Buffer.concat(chunks).toString("utf8"),
              truncated,
            });
          };
          response.on("end", finish);
          response.on("error", (error) => (done ? undefined : reject(error)));
        },
      );
      outgoing.on("timeout", () => outgoing.destroy(new Error(`Timed out reading ${url}`)));
      outgoing.on("error", reject);
      outgoing.end();
    });
  },
};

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
    return new CannedResearchRuntime({ delayMs: Number(env.ASSISTANT_CANNED_DELAY_MS ?? 0) || 0 });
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

await mkdir(join(dataDir, "workspace"), { recursive: true, mode: 0o700 });
const assistant = createAssistant({
  runtime: await runtime(),
  memory,
  connectors,
  github: ownedGitHub.github,
  ...(ownedGitHub.notifications !== undefined && { githubNotifications: ownedGitHub.notifications }),
  web: (url) => fetchPublicPage(url, { transport: pinnedWebTransport }),
  // What it looked up, never what it read: the factory reads it only by asking (README "What the Assistant read").
  accessLog: new FileAccessLog(join(dataDir, "access-log.jsonl")),
  now: () => new Date(),
  send,
  // Until a connector can act, an approved action is carried out only by the canned stand-in.
  performer: runtimeName === "canned" ? cannedPerformer : noConnectorPerformer,
});
process.on("message", (message) => {
  assistant.handle(message).catch((error: unknown) => console.error("The Assistant failed to handle a message", error));
});
// The factory went away: so does the Assistant.
process.on("disconnect", () => process.exit(0));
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
