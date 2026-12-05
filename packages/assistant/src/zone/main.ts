/**
 * The Assistant's process (ADR-0004). The factory starts it with `fork` and
 * talks to it only over the IPC channel, using the messages in protocol.ts.
 * Its environment holds the Assistant's own settings and credentials and
 * nothing of the factory's.
 *
 * Environment:
 * - ASSISTANT_DATA_DIR: its private folder (required);
 * - ASSISTANT_RUNTIME: `agent-sdk` for Claude on the Agent SDK, otherwise canned;
 * - ASSISTANT_ANTHROPIC_API_KEY or ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: its credentials;
 * - ASSISTANT_MODEL (default claude-sonnet-5-5), ASSISTANT_TASK_BUDGET_USD (default 1): only a
 *   listed model and a budget from 0.05 to 20 count; anything else falls back to the default, with the reason logged;
 * - ASSISTANT_CANNED_DELAY_MS: how long a canned Task takes (tests);
 * - ASSISTANT_GOOGLE_CLIENT_ID, ASSISTANT_GOOGLE_CLIENT_SECRET and
 *   ASSISTANT_GOOGLE_REFRESH_TOKEN: its own read-only Google access. Without
 *   them its connectors say they aren't connected;
 * - ASSISTANT_CONNECTORS=demo: made-up mail, calendar and Drive instead (tests, trying it out);
 * - ASSISTANT_GOOGLE_API_BASE: the test-only fake Google's address on loopback,
 *   which the factory sets only when it runs with its fake Google.
 * If Google refuses its token while it runs, it tells the factory "refused".
 */
import { lookup } from "node:dns/promises";
import { mkdir } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { join } from "node:path";
import { assistantSettingsFromEnv } from "../assistant-settings.ts";
import type { AssistantConnectorState, AssistantRuntimeName, FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { demoConnectors, NO_CONNECTORS, type Connectors } from "./connectors.ts";
import { GoogleConnectors, googleEndpoints, readOnlyFetch, type FetchFn, type GoogleEndpoints } from "./google-connectors.ts";
import { FileAssistantMemory } from "./memory.ts";
import { cannedPerformer, noConnectorPerformer } from "./outbound.ts";
import type { AssistantRuntime } from "./runtime.ts";
import { fetchPublicPage, type WebTransport } from "./web-fetch.ts";

const env = process.env;
const dataDir = env.ASSISTANT_DATA_DIR;
if (!dataDir || !process.send) {
  console.error("The Assistant runs as a child of the factory, with ASSISTANT_DATA_DIR set.");
  process.exit(1);
}
const send = (message: FromAssistant) => process.send!(message);
const memory = new FileAssistantMemory(join(dataDir, "memory"));

/**
 * The owner's Gmail, Calendar and Drive through the Assistant's own read-only
 * Google token, if it has one, and which of those it is. Without a token every
 * lookup says it isn't connected.
 */
function ownerConnectors(): { connectors: Connectors; state: AssistantConnectorState } {
  if (env.ASSISTANT_CONNECTORS === "demo") return { connectors: demoConnectors(new Date()), state: "demo" };
  const {
    ASSISTANT_GOOGLE_CLIENT_ID: clientId,
    ASSISTANT_GOOGLE_CLIENT_SECRET: clientSecret,
    ASSISTANT_GOOGLE_REFRESH_TOKEN: refreshToken,
  } = env;
  if (!clientId || !clientSecret || !refreshToken) return { connectors: NO_CONNECTORS, state: "not-connected" };
  let endpoints: GoogleEndpoints;
  try {
    // The test-only fake Google on loopback, when the factory runs with it; Google itself otherwise.
    endpoints = googleEndpoints(env.ASSISTANT_GOOGLE_API_BASE?.trim() || undefined);
  } catch (error) {
    console.error(`The Assistant ignores its Google access: ${error instanceof Error ? error.message : String(error)}`);
    return { connectors: NO_CONNECTORS, state: "not-connected" };
  }
  return {
    connectors: new GoogleConnectors({
      credentials: { clientId, clientSecret, refreshToken },
      fetch: readOnlyFetch(globalThis.fetch as FetchFn, endpoints),
      endpoints,
      // Tells the factory, in one word, so the owner sees "needs attention" and can reconnect.
      onRefused: () => sayConnectors("refused"),
    }),
    state: "connected",
  };
}
let connectorState: AssistantConnectorState;
function sayConnectors(state: AssistantConnectorState): void {
  if (state === connectorState) return;
  connectorState = state;
  send({ type: "ConnectorsReported", connectors: state });
}
const owner = ownerConnectors();
const connectors = owner.connectors;
connectorState = owner.state;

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

/** Claude on the Agent SDK with ASSISTANT_RUNTIME=agent-sdk, canned answers otherwise: the factory hears which. */
const runtimeName: AssistantRuntimeName = env.ASSISTANT_RUNTIME === "agent-sdk" ? "agent-sdk" : "canned";
/** The Claude model and per-Task budget: the default for anything unknown, and the log says which variable was wrong. */
const settings = assistantSettingsFromEnv(env);
if (runtimeName === "agent-sdk") for (const problem of settings.problems) console.error(`The Assistant ignores a setting: ${problem}`);

async function runtime(): Promise<AssistantRuntime> {
  if (runtimeName === "canned") {
    return new CannedResearchRuntime({ delayMs: Number(env.ASSISTANT_CANNED_DELAY_MS ?? 0) || 0 });
  }
  const { AgentSdkRuntime } = await import("./agent-sdk-runtime.ts");
  const { assistantTools } = await import("./tools.ts");
  return new AgentSdkRuntime({
    dataDir: dataDir!,
    credentials: {
      ...(env.ASSISTANT_ANTHROPIC_API_KEY && { apiKey: env.ASSISTANT_ANTHROPIC_API_KEY }),
      ...(env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN && { oauthToken: env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN }),
    },
    model: settings.model,
    taskBudgetUsd: settings.taskBudgetUsd,
    path: env.PATH ?? "/usr/bin:/bin",
    tools: assistantTools({ connectors, memory, web: (url) => fetchPublicPage(url, { transport: pinnedWebTransport }) }),
    connectors: connectorState,
  });
}

await mkdir(join(dataDir, "workspace"), { recursive: true, mode: 0o700 });
const assistant = createAssistant({
  runtime: await runtime(),
  memory,
  connectors,
  now: () => new Date(),
  send,
  // Until a connector can act, an approved action is carried out only by the canned stand-in.
  performer: runtimeName === "agent-sdk" ? noConnectorPerformer : cannedPerformer,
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
  runtime: runtimeName,
  // What it runs on, for the model card: only on Claude, since canned answers use no model.
  ...(runtimeName === "agent-sdk" && { model: settings.model, taskBudgetUsd: settings.taskBudgetUsd }),
});
