import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { errorText, type Cost, type SecondVendorRequest } from "@software-factory/foreman";
import { CODEX_KEY_VAR } from "./codex-agent.ts";
import { costOfUsage } from "./openai-requests.ts";
import type { GatewayMcp } from "./mcp-route.ts";
import { startSandboxGateway, type SandboxGateway, type SandboxGatewayOptions, type GatewayCredentials, type TurnKey } from "./sandbox-gateway.ts";
import type { AgentUser } from "./sandbox-hardening.ts";
import { SandboxGatewayDown, type ClaudeCredential } from "./sandbox.ts";
import { addCost, NO_COST } from "./transcript.ts";

/** What one factory's sandbox network is made of in Docker. Another factory on the same Docker needs a name of its own, since starting a relay removes the one of its name. */
export interface SandboxNetworkNames {
  /** The Docker network every locked sandbox joins: `--internal`, so it has no way out but the relay to the gateway. */
  readonly network: string;
  /** The relay's own network, its way to the host: only the relay is on it, so no other container shares its route to the gateway. */
  readonly egress: string;
  /** The relay container: on both networks, it passes TCP from sandboxes to the gateway on the host, and holds nothing secret. */
  readonly relay: string;
}

/** The names made from a sandbox network's: `<name>`, `<name>-egress` and `<name>-gateway`. Throws for a name Docker couldn't take, or that could be another network's egress or relay. */
export function sandboxNetworkNames(name: string): SandboxNetworkNames {
  if (!/^[a-z0-9][a-z0-9-]{0,50}$/.test(name) || /-(egress|gateway)$/.test(name)) {
    throw new Error(`${JSON.stringify(name)} can't be a sandbox network name: use lower-case letters, digits and dashes, not ending in -egress or -gateway`);
  }
  return { network: name, egress: `${name}-egress`, relay: `${name}-gateway` };
}

/** The live factory's sandbox network, and every factory's that isn't given a name. */
export const SANDBOX_NETWORK = "sf-sandbox";

/** The live factory's egress network and relay container. */
export const { egress: GATEWAY_EGRESS_NETWORK, relay: GATEWAY_RELAY } = sandboxNetworkNames(SANDBOX_NETWORK);

/** The relay's name on its sandbox network, whatever that network is called. */
export const GATEWAY_HOSTNAME = "sf-gateway";

const RELAY_PORT = 8080;

/** The gateway as sandboxes reach it. Plain HTTP stays inside the internal network; the gateway goes on to each host over TLS. */
export const GATEWAY_URL = `http://${GATEWAY_HOSTNAME}:${RELAY_PORT}`;

/**
 * The relay: a TCP pass-through to the gateway, run with `node -e` in an image
 * that has Node (the sandbox image). Its one argument is the gateway's port on
 * the host, which Docker Desktop forwards as host.docker.internal to the
 * host's loopback. Verified on Docker Desktop for Mac only: on Linux,
 * `--add-host … host-gateway` points at the bridge's address, which the
 * gateway (on 127.0.0.1) doesn't listen on (README "Sandbox network").
 */
const RELAY_SCRIPT = [
  'const net = require("net");',
  "const port = Number(process.argv[1]);",
  "net.createServer((client) => {",
  '  const host = net.connect(port, "host.docker.internal");',
  "  const end = () => { client.destroy(); host.destroy(); };",
  '  client.on("error", end); host.on("error", end); client.on("close", end); host.on("close", end);',
  "  client.pipe(host).pipe(client);",
  `}).listen(${RELAY_PORT});`,
].join("\n");

/** A Docker CLI call: its stdout, or a rejection with Docker's error. */
export type DockerCli = (args: readonly string[]) => Promise<string>;

const realDocker: DockerCli = async (args) => (await promisify(execFile)("docker", [...args])).stdout;

export interface LockedSandboxNetworkOptions {
  /** The name of its Docker network, and of its egress network and relay (`sandboxNetworkNames`). Default: SANDBOX_NETWORK, the live factory's. */
  readonly name?: string;
  /** A Benchmark's: its gateway is `sealed` (sandbox-gateway.ts), and its agents aren't offered Claude Code's web tools. */
  readonly sealed?: boolean;
  /** The egress allowlist (FACTORY_SANDBOX_EGRESS_ALLOW). */
  readonly allow: readonly string[];
  /** The factory's credentials, which only the gateway holds. */
  readonly credentials: GatewayCredentials;
  /** The factory's own Brain MCP server, which sandboxes reach through the gateway. */
  readonly brainMcpUrl?: string;
  /** Runs' MCP connections (ADR-0023), which sandboxes reach at the gateway's `/mcp/<name>`. Without it, none. */
  readonly mcp?: GatewayMcp;
  /** The Second-vendor Reviewer's OpenAI API key as it is now (ADR-0024). Without it, or when it gives none, no second vendor is admitted. */
  readonly openAiApiKey?: () => string | undefined;
  /** An image with Node for the relay: the sandbox image. */
  readonly relayImage: string;
  /** The uid:gid the relay runs as, never root. */
  readonly agentUser: AgentUser;
  /** The placeholder sandboxes hold. Default: a new random one for this factory process. */
  readonly key?: string;
  /** Docker's CLI; tests stand in a scripted one. */
  readonly docker?: DockerCli;
  /** Starts the gateway; tests stand in a fake. */
  readonly startGateway?: (options: SandboxGatewayOptions) => Promise<SandboxGateway>;
}

/**
 * What a locked sandbox needs (ADR-0012): the internal network to join, the
 * env that points its tools at the gateway, and a check that the gateway is
 * up before any sandbox starts.
 */
export interface LockedSandboxNetwork {
  /** The Docker network the sandbox joins. */
  readonly name: string;
  /** Env for the whole sandbox (`docker run -e`, so `docker inspect` shows it): where each tool reaches the outside. Nothing secret. */
  readonly env: Readonly<Record<string, string>>;
  /** Env for the agent's process only, written to its secrets file: the gateway key, as each tool's placeholder credential. */
  readonly agentEnv: Readonly<Record<string, string>>;
  /** The Brain's MCP server as sandboxes reach it. */
  readonly brainMcpUrl: string;
  /** A Run's MCP connection as sandboxes reach it: the gateway's `/mcp/<name>`. */
  mcpUrl(name: string): string;
  /** Claude Code's tools no agent on this network is offered, for its gateway would refuse them. */
  readonly deniedTools?: readonly string[];
  /** Names a Run's secrets may not set, since they would undo the routing. */
  readonly reservedNames: ReadonlySet<string>;
  /** Resolves once the gateway listens and the network and relay are there; rejects with `SandboxGatewayDown` otherwise. */
  ready(): Promise<void>;
  /** Whether `value` is one of the factory credentials only the gateway may hold. */
  holdsCredential(value: string): boolean;
  /**
   * One agent turn's way out: a key of its own (its placeholder for every
   * tool) for which the gateway adds `claude`, the credential its Run started
   * with, so a key saved or deleted later reaches only the Runs that start
   * after. `release` when the turn is over: the key is refused from then on.
   * With `runId`, the key also reaches that Run's MCP connections (its
   * `FACTORY_GATEWAY_TOKEN` is the key).
   */
  admit(claude: ClaudeCredential, runId?: string): AdmittedTurn;
  /**
   * A Second-vendor Reviewer's turn's way out (ADR-0024): a key of its own
   * that opens OpenAI's API at `baseUrl` for `request.model`, and none of
   * the factory's other credentials, nor any Run's MCP connections. `onCost`
   * gets what it has spent after each answer; past `budgetUsd` its next
   * request is refused. Undefined while the factory has no OpenAI API key.
   */
  admitSecondVendor(request: SecondVendorRequest, onCost: (cost: Cost) => void, budgetUsd?: number): (AdmittedTurn & { readonly baseUrl: string }) | undefined;
}

/** A locked network whose owner can take it down: a command that ends, as a Benchmark does, unlike the live factory. */
export interface ClosableSandboxNetwork extends LockedSandboxNetwork {
  /**
   * Stops the gateway (which otherwise keeps the process alive) and removes
   * the relay and networks this process started, once no sandbox needs them.
   * Never rejects: what Docker won't remove, the next `ready` reuses.
   */
  close(): Promise<void>;
}

/** A turn the gateway takes requests from. */
export interface AdmittedTurn {
  /** Env for the agent's process only (its secrets file): the turn's key as each tool's placeholder credential. */
  readonly agentEnv: Readonly<Record<string, string>>;
  release(): void;
}

export function lockedSandboxNetwork(options: LockedSandboxNetworkOptions): ClosableSandboxNetwork {
  const names = sandboxNetworkNames(options.name ?? SANDBOX_NETWORK);
  const key = options.key ?? `sf-gateway-${randomBytes(32).toString("hex")}`;
  const docker = options.docker ?? realDocker;
  const startGateway = options.startGateway ?? startSandboxGateway;
  const github = `${GATEWAY_URL}/github/`;
  const noProxy = `${GATEWAY_HOSTNAME},localhost,127.0.0.1,::1`;
  const env = {
    // Claude Code: model requests to the gateway, which adds the token (https://code.claude.com/docs/en/llm-gateway).
    ANTHROPIC_BASE_URL: `${GATEWAY_URL}/anthropic`,
    // No auto-updates, telemetry or error reports: their hosts aren't allowed anyway.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // git: every way of naming GitHub goes to the gateway (git-config url.<base>.insteadOf, set through GIT_CONFIG_* env).
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: `url.${github}.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
    GIT_CONFIG_KEY_1: `url.${github}.insteadOf`,
    GIT_CONFIG_VALUE_1: "git@github.com:",
    GIT_CONFIG_KEY_2: `url.${github}.insteadOf`,
    GIT_CONFIG_VALUE_2: "ssh://git@github.com/",
    // npm, pnpm and Yarn 1 read npm_config_registry; npm swaps registry.npmjs.org in lockfiles and tarball URLs for it (replace-registry-host).
    npm_config_registry: `${GATEWAY_URL}/npm/`,
    YARN_NPM_REGISTRY_SERVER: `${GATEWAY_URL}/npm/`,
    FACTORY_GITHUB_API_URL: `${GATEWAY_URL}/github-api`,
    // Everything else (pip, curl, Playwright, …) tunnels through the gateway, which allows only the allowlist.
    HTTPS_PROXY: GATEWAY_URL,
    https_proxy: GATEWAY_URL,
    HTTP_PROXY: GATEWAY_URL,
    http_proxy: GATEWAY_URL,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
  /** An agent process's placeholders for `placeholder`, of the kind of Claude credential the gateway adds for it. */
  const agentEnvFor = (placeholder: string, apiKey: boolean) => ({
    // Claude Code sends it as its credential, of the kind the gateway holds (an API key as
    // x-api-key, which wins, else an OAuth token as a bearer token); the gateway swaps in the real one.
    ...(apiKey ? { ANTHROPIC_API_KEY: placeholder } : { CLAUDE_CODE_OAUTH_TOKEN: placeholder }),
    // For anything else that calls a credential route, e.g. curl -H "Authorization: Bearer $FACTORY_GATEWAY_TOKEN" "$FACTORY_GITHUB_API_URL/…".
    FACTORY_GATEWAY_TOKEN: placeholder,
    GIT_CONFIG_COUNT: "4",
    GIT_CONFIG_KEY_3: `http.${github}.extraHeader`,
    GIT_CONFIG_VALUE_3: `Authorization: Bearer ${placeholder}`,
  });
  const agentEnv = agentEnvFor(key, Boolean(options.credentials.anthropicApiKey));
  /** Each admitted turn's key, with the Claude credential its Run started with: the gateway reads it live. */
  const turnKeys = new Map<string, TurnKey>();
  const reservedNames = new Set([
    ...Object.keys(env),
    ...Object.keys(agentEnv),
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_AUTH_TOKEN",
    "ALL_PROXY",
    "all_proxy",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "NPM_CONFIG_REGISTRY",
  ]);
  const credentials = Object.values(options.credentials).filter((value): value is string => typeof value === "string" && value !== "");

  let gateway: SandboxGateway | undefined;
  let networksMade = false;
  /** The relay is started afresh by each factory process, since the gateway's port changes. */
  let relayStarted = false;
  let checking: Promise<void> = Promise.resolve();

  async function ensureNetwork(name: string, internal: boolean): Promise<void> {
    let state: string | undefined;
    try {
      state = (await docker(["network", "inspect", "--format", "{{.Internal}}", name])).trim();
    } catch {
      state = undefined;
    }
    if (state === undefined) {
      await docker(["network", "create", ...(internal ? ["--internal"] : []), name]);
      return;
    }
    if (internal && state !== "true") {
      throw new Error(`the Docker network ${name} exists but isn't internal, so a sandbox on it could reach anywhere. Remove it (docker network rm ${name}) and the factory makes it again`);
    }
  }

  async function startRelay(port: number): Promise<void> {
    await docker(["rm", "-f", names.relay]).catch(() => "");
    await docker([
      "run",
      "--detach",
      "--name",
      names.relay,
      "--network",
      names.egress,
      "--add-host",
      "host.docker.internal:host-gateway",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--read-only",
      "--init",
      "--user",
      `${options.agentUser.uid}:${options.agentUser.gid}`,
      "--pids-limit",
      "64",
      "--memory",
      "128m",
      "--cpus",
      "0.5",
      "--restart",
      "unless-stopped",
      "--entrypoint",
      "node",
      options.relayImage,
      "-e",
      RELAY_SCRIPT,
      String(port),
    ]);
    await docker(["network", "connect", "--alias", GATEWAY_HOSTNAME, names.network, names.relay]);
    relayStarted = true;
  }

  async function relayRunning(): Promise<boolean> {
    try {
      return (await docker(["inspect", "--format", "{{.State.Running}}", names.relay])).trim() === "true";
    } catch {
      return false;
    }
  }

  return {
    name: names.network,
    ...(options.sealed === true && { deniedTools: ["WebSearch", "WebFetch"] }),
    env,
    agentEnv,
    brainMcpUrl: `${GATEWAY_URL}/brain-mcp`,
    mcpUrl: (name) => `${GATEWAY_URL}/mcp/${name}`,
    reservedNames,
    holdsCredential: (value) => credentials.includes(value) || value === options.openAiApiKey?.() || [...turnKeys.values()].some((turn) => turn.anthropicApiKey === value || turn.claudeOAuthToken === value),
    admit(claude, runId) {
      const turnKey = `sf-gateway-turn-${randomBytes(32).toString("hex")}`;
      const apiKey = claude.name === "ANTHROPIC_API_KEY";
      turnKeys.set(turnKey, { ...(apiKey ? { anthropicApiKey: claude.value } : { claudeOAuthToken: claude.value }), ...(runId !== undefined && { runId }) });
      return { agentEnv: agentEnvFor(turnKey, apiKey), release: () => void turnKeys.delete(turnKey) };
    },
    admitSecondVendor(request, onCost, budgetUsd) {
      const apiKey = options.openAiApiKey?.();
      if (!apiKey) return undefined;
      const turnKey = `sf-gateway-turn-${randomBytes(32).toString("hex")}`;
      let cost = NO_COST;
      turnKeys.set(turnKey, {
        openAi: {
          apiKey,
          model: request.model,
          onUsage: (usage) => onCost((cost = addCost(cost, costOfUsage(usage, request.prices)))),
          spent: () => budgetUsd !== undefined && cost.estimatedUsd >= budgetUsd,
        },
      });
      return { agentEnv: { [CODEX_KEY_VAR]: turnKey }, baseUrl: `${GATEWAY_URL}/openai/v1`, release: () => void turnKeys.delete(turnKey) };
    },
    ready() {
      // One check at a time: Runs that start together share one gateway and one relay.
      const check = checking.catch(() => undefined).then(makeReady);
      checking = check;
      return check;
    },
    close() {
      const closing = checking.catch(() => undefined).then(takeDown);
      checking = closing;
      return closing;
    },
  };

  async function takeDown(): Promise<void> {
    await gateway?.close().catch(() => undefined);
    gateway = undefined;
    if (!networksMade) return;
    await docker(["rm", "-f", names.relay]).catch(() => "");
    await docker(["network", "rm", names.network, names.egress]).catch(() => "");
    relayStarted = false;
    networksMade = false;
  }

  /** Starts whatever of the gateway, the networks and the relay isn't up; rejects with `SandboxGatewayDown` saying why when it can't. */
  async function makeReady(): Promise<void> {
    try {
      if (gateway === undefined || !gateway.listening()) {
        gateway = undefined;
        gateway = await startGateway({
          allow: options.allow,
          ...(options.sealed === true && { sealed: true }),
          credentials: options.credentials,
          key,
          turnKeys,
          ...(options.brainMcpUrl !== undefined && { brainMcpUrl: options.brainMcpUrl }),
          ...(options.mcp !== undefined && { mcp: options.mcp }),
        });
        relayStarted = false;
      }
      if (!networksMade) {
        await ensureNetwork(names.network, true);
        await ensureNetwork(names.egress, false);
        networksMade = true;
      }
      if (!relayStarted || !(await relayRunning())) await startRelay(gateway.port);
    } catch (error) {
      throw new SandboxGatewayDown(
        `The sandbox gateway isn't running, so the Run was not started: ${errorText(error)}. ` +
          "Sandboxes reach the network only through it (README \"Sandbox network\"). Fix that, then retry" +
          (options.sealed === true ? "." : "; or set FACTORY_SANDBOX_EGRESS=open in the env file to run sandboxes without it, as before."),
        { cause: error },
      );
    }
  }
}

/**
 * With FACTORY_SANDBOX_EGRESS=open, sandboxes have no gateway for the
 * network, but their MCP connections still go through one (ADR-0023): a
 * sandbox gateway with no egress allowlist and no credentials of the
 * factory's, which serves only `/mcp/<name>`, on this Mac's loopback, where
 * Docker Desktop's host.docker.internal reaches it. Each turn of a Run with
 * connections gets a key of its own, refused once the turn is over. No MCP
 * credential is ever in the sandbox.
 */
export interface OpenMcpGateway {
  /** Starts the gateway if it isn't listening; rejects when it can't. */
  ready(): Promise<void>;
  /** One turn's key for the Run's connections; `release` when the turn is over. */
  admit(runId: string): { readonly key: string; release(): void };
  /** A connection as sandboxes reach it. Only once `ready`. */
  mcpUrl(name: string): string;
}

export function openMcpGateway(options: { readonly mcp: GatewayMcp; readonly startGateway?: (options: SandboxGatewayOptions) => Promise<SandboxGateway> }): OpenMcpGateway {
  const startGateway = options.startGateway ?? startSandboxGateway;
  const turnKeys = new Map<string, TurnKey>();
  let gateway: SandboxGateway | undefined;
  let starting: Promise<SandboxGateway> | undefined;
  return {
    async ready() {
      if (gateway?.listening() === true) return;
      starting ??= startGateway({
        allow: [],
        credentials: {},
        // The shared key is no one's: the MCP route takes only a turn's key.
        key: `sf-gateway-${randomBytes(32).toString("hex")}`,
        turnKeys,
        mcp: options.mcp,
      }).finally(() => (starting = undefined));
      gateway = await starting;
    },
    admit(runId) {
      const key = `sf-gateway-turn-${randomBytes(32).toString("hex")}`;
      turnKeys.set(key, { runId });
      return { key, release: () => void turnKeys.delete(key) };
    },
    mcpUrl(name) {
      if (gateway === undefined) throw new Error("The MCP gateway for open sandboxes isn't started.");
      return `http://host.docker.internal:${gateway.port}/mcp/${name}`;
    },
  };
}
