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
 * - ASSISTANT_MODEL (default claude-sonnet-5-5), ASSISTANT_TASK_BUDGET_USD (default 1);
 * - ASSISTANT_CANNED_DELAY_MS: how long a canned Task takes (tests);
 * - ASSISTANT_GOOGLE_CLIENT_ID, ASSISTANT_GOOGLE_CLIENT_SECRET and
 *   ASSISTANT_GOOGLE_REFRESH_TOKEN: its own read-only Google access. Without
 *   them its connectors find nothing;
 * - ASSISTANT_CONNECTORS=demo: made-up mail, calendar and Drive instead (tests, trying it out).
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { demoConnectors, NO_CONNECTORS, type Connectors } from "./connectors.ts";
import { GoogleConnectors, readOnlyFetch, type FetchFn } from "./google-connectors.ts";
import { FileAssistantMemory } from "./memory.ts";
import { cannedPerformer, noConnectorPerformer } from "./outbound.ts";
import type { AssistantRuntime } from "./runtime.ts";

const env = process.env;
const dataDir = env.ASSISTANT_DATA_DIR;
if (!dataDir || !process.send) {
  console.error("The Assistant runs as a child of the factory, with ASSISTANT_DATA_DIR set.");
  process.exit(1);
}
const send = (message: FromAssistant) => process.send!(message);
const memory = new FileAssistantMemory(join(dataDir, "memory"));

/** The owner's Gmail, Calendar and Drive through the Assistant's own read-only Google token, if it has one. */
function ownerConnectors(): Connectors {
  if (env.ASSISTANT_CONNECTORS === "demo") return demoConnectors(new Date());
  const { ASSISTANT_GOOGLE_CLIENT_ID: clientId, ASSISTANT_GOOGLE_CLIENT_SECRET: clientSecret, ASSISTANT_GOOGLE_REFRESH_TOKEN: refreshToken } = env;
  if (!clientId || !clientSecret || !refreshToken) return NO_CONNECTORS;
  return new GoogleConnectors({ credentials: { clientId, clientSecret, refreshToken }, fetch: readOnlyFetch(globalThis.fetch as FetchFn) });
}
const connectors = ownerConnectors();

async function runtime(): Promise<AssistantRuntime> {
  if (env.ASSISTANT_RUNTIME !== "agent-sdk") {
    return new CannedResearchRuntime({ delayMs: Number(env.ASSISTANT_CANNED_DELAY_MS ?? 0) || 0 });
  }
  const { AgentSdkRuntime } = await import("./agent-sdk-runtime.ts");
  const { assistantTools } = await import("./tools.ts");
  const budget = Number(env.ASSISTANT_TASK_BUDGET_USD);
  return new AgentSdkRuntime({
    dataDir: dataDir!,
    credentials: {
      ...(env.ASSISTANT_ANTHROPIC_API_KEY && { apiKey: env.ASSISTANT_ANTHROPIC_API_KEY }),
      ...(env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN && { oauthToken: env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN }),
    },
    model: env.ASSISTANT_MODEL || "claude-sonnet-5-5",
    taskBudgetUsd: Number.isFinite(budget) && budget > 0 ? budget : 1,
    path: env.PATH ?? "/usr/bin:/bin",
    tools: assistantTools({ connectors, memory }),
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
  performer: env.ASSISTANT_RUNTIME === "agent-sdk" ? noConnectorPerformer : cannedPerformer,
});
process.on("message", (message) => {
  assistant.handle(message).catch((error: unknown) => console.error("The Assistant failed to handle a message", error));
});
// The factory went away: so does the Assistant.
process.on("disconnect", () => process.exit(0));
send({ type: "Ready", pid: process.pid, cwd: process.cwd() });
