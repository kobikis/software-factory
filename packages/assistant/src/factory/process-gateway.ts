import { fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FromGateway, GatewayClaudeKind, GatewayConfig } from "../gateway-protocol.ts";
import { DEFAULT_OLLAMA_URL, ollamaAddressProblem, ollamaBase } from "../local-model.ts";

/**
 * The factory's side of the Assistant gateway (ADR-0004,
 * amendment): it works out what the gateway holds from the factory's env,
 * starts the gateway's process with those tokens on stdin, and learns its
 * loopback port. The Assistant then gets the port and the gateway's key,
 * never the tokens.
 */

/** The env-file variables that hold what the gateway keeps from the Assistant: they never reach the Assistant's process. */
export const GATEWAY_HELD_VARIABLES = [
  "ASSISTANT_GOOGLE_CLIENT_ID",
  "ASSISTANT_GOOGLE_CLIENT_SECRET",
  "ASSISTANT_GOOGLE_REFRESH_TOKEN",
  "ASSISTANT_GOOGLE_API_BASE",
  "ASSISTANT_ANTHROPIC_API_KEY",
  "ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN",
  "ASSISTANT_ANTHROPIC_API_BASE",
  "ASSISTANT_GITHUB_TOKEN",
  "ASSISTANT_GITHUB_API_BASE",
  "ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN",
  "ASSISTANT_MCP_TEST_BASE",
] as const;

/** What the gateway holds for the Assistant, in words the Assistant may know: never a value. */
export interface GatewayHolds {
  readonly google: boolean;
  /** It holds the Assistant's GitHub token. */
  readonly github?: boolean;
  /** It holds the Assistant's GitHub notifications token too. */
  readonly githubNotifications?: boolean;
  readonly claude?: GatewayClaudeKind;
  /** It forwards to the local model (Ollama on loopback). */
  readonly ollama?: boolean;
}

/** The gateway as the Assistant reaches it: what it holds, and where it listens with which key unless it couldn't start. */
export interface GatewayAccess {
  readonly holds: GatewayHolds;
  readonly url?: string;
  readonly key?: string;
}

type Env = Readonly<Record<string, string | undefined>>;

/** A fresh key for one gateway: what the Assistant carries in place of the tokens. Twin: the sandbox gateway's key in agent-runner-sandcastle's sandbox-network.ts. */
export function newGatewayKey(): string {
  return `sf-gateway-${randomBytes(32).toString("base64url")}`;
}

/**
 * What the gateway would hold, from the factory's env: the Assistant's
 * Google access when all three of its values are set (and its connectors
 * aren't the demo ones), its GitHub token (ASSISTANT_GITHUB_TOKEN, likewise
 * not with demo connectors) with its notifications token beside it
 * (ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN, never without the GitHub token), and its Claude credential (the Console API key
 * ahead of a subscription token, as the Assistant has always taken them).
 * On a local model (ASSISTANT_RUNTIME=ollama) it holds no Claude credential
 * at all, so nothing the Assistant reads can reach Anthropic, and forwards
 * to Ollama at ASSISTANT_OLLAMA_URL (Ollama's own default when unset) only
 * if that is on this machine's loopback.
 * ASSISTANT_GOOGLE_API_BASE, ASSISTANT_GITHUB_API_BASE and ASSISTANT_ANTHROPIC_API_BASE point it at
 * test-only fakes on loopback (the gateway refuses any other address; the
 * web server passes on the first two, and only with its fake Google or GitHub).
 * Nothing to hold, no gateway.
 */
export function gatewayConfigFromEnv(env: Env, key: string): { config: GatewayConfig; holds: GatewayHolds } | undefined {
  const value = (name: string) => env[name]?.trim() || undefined;
  const clientId = value("ASSISTANT_GOOGLE_CLIENT_ID");
  const clientSecret = value("ASSISTANT_GOOGLE_CLIENT_SECRET");
  const refreshToken = value("ASSISTANT_GOOGLE_REFRESH_TOKEN");
  const apiBase = value("ASSISTANT_GOOGLE_API_BASE");
  const google =
    value("ASSISTANT_CONNECTORS") !== "demo" && clientId !== undefined && clientSecret !== undefined && refreshToken !== undefined
      ? { clientId, clientSecret, refreshToken, ...(apiBase !== undefined && { apiBase }) }
      : undefined;
  const githubToken = value("ASSISTANT_GITHUB_TOKEN");
  const githubBase = value("ASSISTANT_GITHUB_API_BASE");
  const notificationsToken = value("ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN");
  const github =
    value("ASSISTANT_CONNECTORS") !== "demo" && githubToken !== undefined
      ? { token: githubToken, ...(notificationsToken !== undefined && { notificationsToken }), ...(githubBase !== undefined && { apiBase: githubBase }) }
      : undefined;
  const local = value("ASSISTANT_RUNTIME") === "ollama";
  const ollamaUrl = value("ASSISTANT_OLLAMA_URL") ?? DEFAULT_OLLAMA_URL;
  const ollama = local && ollamaAddressProblem(ollamaUrl) === undefined ? ollamaBase(ollamaUrl) : undefined;
  const apiKey = value("ASSISTANT_ANTHROPIC_API_KEY");
  const oauthToken = value("ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN");
  const claude = local
    ? undefined
    : apiKey !== undefined
      ? ({ kind: "api-key", value: apiKey } as const)
      : oauthToken !== undefined
        ? ({ kind: "oauth-token", value: oauthToken } as const)
        : undefined;
  if (google === undefined && github === undefined && claude === undefined && ollama === undefined) return undefined;
  const anthropicApiBase = claude === undefined ? undefined : value("ASSISTANT_ANTHROPIC_API_BASE");
  return {
    config: {
      key,
      ...(google !== undefined && { google }),
      ...(github !== undefined && { github }),
      ...(claude !== undefined && { claude }),
      ...(anthropicApiBase !== undefined && { anthropicApiBase }),
      ...(ollama !== undefined && { ollamaBase: ollama }),
    },
    holds: {
      google: google !== undefined,
      ...(github !== undefined && { github: true }),
      ...(github?.notificationsToken !== undefined && { githubNotifications: true }),
      ...(claude !== undefined && { claude: claude.kind }),
      ...(ollama !== undefined && { ollama: true }),
    },
  };
}

/**
 * The test-only fake MCP server's base (ASSISTANT_MCP_TEST_BASE), for the
 * gateway's start-up line: every MCP connection then goes to it on loopback.
 * The web server passes it on only with its fake MCP server (FACTORY_FAKE_MCP=1).
 */
export function mcpTestBaseFromEnv(env: Env): string | undefined {
  return env.ASSISTANT_MCP_TEST_BASE?.trim() || undefined;
}

/** What the gateway would hold, from the factory's env, without starting one or making it a key. */
export function gatewayHoldsFromEnv(env: Env): GatewayHolds | undefined {
  return gatewayConfigFromEnv(env, "")?.holds;
}

/** The gateway process's entry point, worked out from this module's own path (a bundler would turn `new URL(…)` into an asset). */
function entryPoint(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "gateway", "main.ts");
}

/** How long the gateway has to say where it listens. */
const START_TIMEOUT_MS = 15_000;

export interface StartedGateway {
  readonly child: ChildProcess;
  readonly url: string;
}

/**
 * Starts the gateway's process: only PATH, LANG and TZ in its env, and the
 * config (its tokens) as one line on stdin. Resolves once it listens, or
 * rejects with why it couldn't start, never with a value of the config.
 */
export function startGatewayProcess(config: GatewayConfig, env: Env): Promise<StartedGateway> {
  const base: Record<string, string> = {};
  for (const name of ["PATH", "LANG", "TZ"]) if (env[name] !== undefined) base[name] = env[name]!;
  const child = fork(/* turbopackIgnore: true */ entryPoint(), [], {
    env: base as NodeJS.ProcessEnv,
    execArgv: [],
    serialization: "json",
    stdio: ["pipe", "inherit", "inherit", "ipc"],
  });
  return new Promise((resolve, reject) => {
    const fail = (reason: string) => {
      clearTimeout(timer);
      child.kill();
      reject(new Error(reason));
    };
    const timer = setTimeout(() => fail("The Assistant gateway didn't say where it listens in time."), START_TIMEOUT_MS);
    child.once("message", (message: FromGateway) => {
      if (message.type === "GatewayReady" && Number.isInteger(message.port) && message.port > 0) {
        clearTimeout(timer);
        resolve({ child, url: `http://127.0.0.1:${message.port}` });
      } else fail(`The Assistant gateway couldn't start: ${message.type === "GatewayFailed" ? String(message.reason) : "it said something else."}`);
    });
    child.once("exit", () => fail("The Assistant gateway stopped before it listened."));
    child.once("error", () => fail("The Assistant gateway couldn't be started."));
    child.stdin!.on("error", () => {});
    child.stdin!.end(JSON.stringify(config));
  });
}
