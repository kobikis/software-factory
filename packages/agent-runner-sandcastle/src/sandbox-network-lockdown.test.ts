import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CreateSandboxOptions, RunOptions, RunResult, Sandbox as SandcastleSandboxHandle, SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { sandcastleSandbox, type SandcastleSandboxOptions } from "./index.ts";
import { GATEWAY_URL, lockedSandboxNetwork, SANDBOX_NETWORK } from "./sandbox-network.ts";
import type { GatewayCredentials, SandboxGateway } from "./sandbox-gateway.ts";
import type { SandboxCommand, SandboxInvocation } from "./sandbox.ts";

/** Planted: the factory's real tokens, which must never reach a sandbox's env, mounts or command line. */
const CLAUDE_TOKEN = "sk-ant-oat01-PLANTED-REAL-CLAUDE-TOKEN";
const GITHUB_TOKEN = "ghp_PLANTEDREALGITHUBTOKEN0000000000";
/** Built at runtime so no key-shaped literal sits in the source. */
const API_KEY = ["sk-ant-api03-", "PLANTED-REAL-API-KEY"].join("");
const HOME = "/Users/owner";
const CLONE = `${HOME}/.local/share/software-factory/repos/kobikis/example-app`;

function invocation(overrides: Partial<SandboxInvocation> = {}): SandboxInvocation {
  return {
    targetRepo: "kobikis/example-app",
    image: "software-factory-sandbox",
    branch: "factory/order-1/ticket-3",
    model: "claude-opus-5-5",
    prompt: "/mattpocock-skills:tdd Implement Ticket #3",
    appendSystemPrompt: "End with <promise>COMPLETE</promise>.",
    signal: new AbortController().signal,
    onStreamEvent: () => {},
    ...overrides,
  };
}

const COMMAND: SandboxCommand = {
  targetRepo: "kobikis/example-app",
  branch: "factory/order-1/local-tests-abcd1234",
  baseBranch: "factory/order-1/integration",
  command: "npm ci && npm test",
  timeoutSeconds: 600,
  image: "software-factory-sandbox",
};

interface Mount {
  readonly hostPath: string;
  readonly sandboxPath: string;
  readonly readonly?: boolean;
}

/** A locked network whose Docker and gateway are scripted: Docker answers as if the network and relay were made. */
function scriptedNetwork(options: { gatewayFails?: boolean; credentials?: GatewayCredentials } = {}) {
  const dockerCommands: string[][] = [];
  const network = lockedSandboxNetwork({
    allow: ["api.anthropic.com", "github.com"],
    credentials: options.credentials ?? { claudeOAuthToken: CLAUDE_TOKEN, github: GITHUB_TOKEN },
    relayImage: "software-factory-sandbox",
    agentUser: { uid: 501, gid: 20 },
    docker: async (args) => {
      dockerCommands.push([...args]);
      if (args[0] === "network" && args[1] === "inspect") return args.at(-1) === SANDBOX_NETWORK ? "true\n" : "false\n";
      if (args[0] === "inspect") return "true\n";
      return "";
    },
    startGateway: async (): Promise<SandboxGateway> => {
      if (options.gatewayFails === true) throw new Error("listen EADDRINUSE 127.0.0.1:41234");
      return { port: 41234, listening: () => true, close: async () => {} };
    },
  });
  return { network, dockerCommands };
}

/**
 * A sandbox whose Sandcastle and Docker are recorded, with what reached each
 * `docker run`: its options (env, network), its mounts, and every file in the
 * mounted folders as they were during the turn.
 */
function recorded(options: Partial<SandcastleSandboxOptions> = {}) {
  const dockers: DockerOptions[] = [];
  const runs: RunOptions[] = [];
  const mounted: Mount[][] = [];
  const mountedFiles: string[] = [];
  const execs: string[] = [];
  const secretsDir = mkdtempSync(join(tmpdir(), "sf-lockdown-test-"));
  const fakeDocker = (dockerOptions: DockerOptions): SandboxProvider => {
    dockers.push(dockerOptions);
    const provider = {
      ...docker(),
      async create(createOptions: { mounts: Mount[] }) {
        const mounts = [...createOptions.mounts, ...(dockerOptions.mounts ?? [])];
        mounted.push(mounts);
        for (const { hostPath } of dockerOptions.mounts ?? []) {
          try {
            for (const file of readdirSync(hostPath)) mountedFiles.push(readFileSync(join(hostPath, file), "utf8"));
          } catch {}
        }
        return { worktreePath: "/home/agent/workspace", close: async () => {} };
      },
    };
    return provider as unknown as SandboxProvider;
  };
  const start = async (provider: SandboxProvider, cwd: string, branch: string) => {
    const handle = await (provider as unknown as { create(o: unknown): Promise<{ close(): Promise<void> }> }).create({
      worktreePath: `${cwd}/.sandcastle/worktrees/${branch.replaceAll("/", "-")}`,
      hostRepoPath: cwd,
      mounts: [{ hostPath: `${cwd}/.git`, sandboxPath: `${cwd}/.git` }],
      env: {},
    });
    await handle.close();
  };
  const sandbox = sandcastleSandbox({
    repoDir: async () => CLONE,
    agentUser: { uid: 501, gid: 20 },
    home: HOME,
    secretsDir,
    docker: fakeDocker,
    run: async (runOptions): Promise<RunResult> => {
      runs.push(runOptions);
      if (runOptions.branchStrategy?.type !== "branch") throw new Error("every Run is on a named branch");
      await start(runOptions.sandbox, runOptions.cwd!, runOptions.branchStrategy.branch);
      return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
    },
    createSandbox: async (createOptions: CreateSandboxOptions) => {
      await start(createOptions.sandbox as SandboxProvider, createOptions.cwd!, createOptions.branch);
      return {
        exec: async (command: string) => (execs.push(command), { exitCode: 0, stdout: "ok", stderr: "" }),
        close: async () => ({}),
      } as unknown as SandcastleSandboxHandle;
    },
    discardBranch: async () => {},
    sessions: { existsOnHost: async () => true, captureToHost: async () => {} },
    brainMcpUrl: `${GATEWAY_URL}/brain-mcp`,
    brainMcpToken: "brain-token",
    ...options,
  });
  /** Everything about the turn's agent a container's `ps`, `docker inspect` or argv shows: its command, Claude Code's own env and flags. */
  const agentVisible = (index = 0) => {
    const agent = runs[index]!.agent;
    const command = agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true });
    return JSON.stringify([command, (agent as unknown as { env?: unknown }).env ?? null]);
  };
  return { sandbox, dockers, runs, mounted, mountedFiles, execs, agentVisible };
}

/** Every planted token in the text, by name. */
function plantedIn(text: string): string[] {
  return Object.entries({ CLAUDE_TOKEN, API_KEY, GITHUB_TOKEN })
    .filter(([, value]) => text.includes(value))
    .map(([name]) => name);
}

// Implementer, Reviewer (read-only), Verifier (evidence), Onboarding and PM Runs all start through invoke().
const RUNS: Record<string, Partial<SandboxInvocation>> = {
  implementer: { finishCheck: { command: "npm test", timeoutSeconds: 600 }, env: { DATABASE_URL: "postgres://dev:pw@db" } },
  reviewer: { readOnly: true },
  verifier: { evidenceDir: `${HOME}/.local/share/software-factory/evidence/run-1`, env: { API_KEY: "dev-key" } },
  onboarding: { branch: "factory/onboarding/kobikis-example-app" },
  "resumed turn with production credentials": { resumeSession: "s", env: { STRIPE_KEY: "sk_live_granted" } },
};

describe("a locked sandbox joins the internal network and holds placeholders, never the factory's tokens", () => {
  it.each(Object.entries(RUNS))("%s Run: the internal network and the gateway's env", async (_, overrides) => {
    const { network } = scriptedNetwork();
    const { sandbox, dockers } = recorded({ network });

    await sandbox.invoke(invocation(overrides));

    expect(dockers).toHaveLength(1);
    expect(dockers[0]).toMatchObject({ network: SANDBOX_NETWORK, env: network.env, capDrop: ["ALL"] });
    expect(dockers[0]!.env).toMatchObject({ ANTHROPIC_BASE_URL: `${GATEWAY_URL}/anthropic`, HTTPS_PROXY: GATEWAY_URL });
  });

  it.each(Object.entries(RUNS))("%s Run: no real token in the container's env, its mounts, or the agent's command", async (_, overrides) => {
    const { network } = scriptedNetwork();
    const { sandbox, dockers, mounted, mountedFiles, agentVisible } = recorded({ network, agentEnv: {} });

    await sandbox.invoke(invocation(overrides));

    expect(plantedIn(JSON.stringify(dockers))).toEqual([]);
    expect(plantedIn(JSON.stringify(mounted))).toEqual([]);
    expect(mountedFiles.length).toBeGreaterThan(0);
    expect(plantedIn(mountedFiles.join("\n"))).toEqual([]);
    expect(plantedIn(agentVisible())).toEqual([]);
  });

  it("writes the placeholder, not the real token, to the agent's secrets file, beside the Run's own secrets", async () => {
    const { network } = scriptedNetwork();
    const { sandbox, mountedFiles } = recorded({ network });

    await sandbox.invoke(invocation({ env: { DATABASE_URL: "postgres://dev:pw@db" } }));

    expect(mountedFiles).toHaveLength(1);
    expect(mountedFiles[0]).toContain(`export CLAUDE_CODE_OAUTH_TOKEN='${network.agentEnv.CLAUDE_CODE_OAUTH_TOKEN}'`);
    expect(mountedFiles[0]).toContain("export DATABASE_URL='postgres://dev:pw@db'");
    expect(mountedFiles[0]).toContain(`export GIT_CONFIG_VALUE_3='Authorization: Bearer ${network.agentEnv.FACTORY_GATEWAY_TOKEN}'`);
  });

  it.each(Object.entries(RUNS))(
    "%s Run with the gateway holding an API key (and the OAuth token): only the API-key placeholder reaches the agent, no real key anywhere",
    async (_, overrides) => {
      const { network } = scriptedNetwork({ credentials: { anthropicApiKey: API_KEY, claudeOAuthToken: CLAUDE_TOKEN, github: GITHUB_TOKEN } });
      const { sandbox, dockers, mounted, mountedFiles, agentVisible } = recorded({ network, agentEnv: {} });

      await sandbox.invoke(invocation(overrides));

      expect(plantedIn(JSON.stringify([dockers, mounted, agentVisible()]))).toEqual([]);
      expect(plantedIn(mountedFiles.join("\n"))).toEqual([]);
      expect(mountedFiles[0]).toContain(`export ANTHROPIC_API_KEY='${network.agentEnv.ANTHROPIC_API_KEY}'`);
      expect(mountedFiles[0]).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    },
  );

  it("refuses a Run whose secret holds the factory's API key, naming the secret and never the value", async () => {
    const { network } = scriptedNetwork({ credentials: { anthropicApiKey: API_KEY } });
    const { sandbox, runs } = recorded({ network });

    const refused = sandbox.invoke(invocation({ env: { MY_CLAUDE_KEY: API_KEY } }));

    const error = (await refused.catch((caught: unknown) => caught)) as Error;
    expect(error).toMatchObject({ name: "SandboxRefused", message: expect.stringContaining("MY_CLAUDE_KEY") });
    expect(plantedIn(error.message)).toEqual([]);
    expect(runs).toEqual([]);
  });

  it("puts the placeholder over a real token the factory's own agent env still carries", async () => {
    const { network } = scriptedNetwork();
    const { sandbox, mountedFiles } = recorded({ network, agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-some-other-token" } });

    await sandbox.invoke(invocation());

    expect(mountedFiles[0]).toContain(`export CLAUDE_CODE_OAUTH_TOKEN='${network.agentEnv.CLAUDE_CODE_OAUTH_TOKEN}'`);
    expect(mountedFiles[0]).not.toContain("sk-ant-oat01-some-other-token");
  });

  it("runs `local tests` on the internal network too, with the routing env and no secrets", async () => {
    const { network } = scriptedNetwork();
    const { sandbox, dockers, mounted } = recorded({ network });

    await sandbox.runCommand!(COMMAND);

    expect(dockers).toHaveLength(1);
    expect(dockers[0]).toMatchObject({ network: SANDBOX_NETWORK, env: network.env });
    expect(dockers[0]!.mounts).toBeUndefined();
    expect(JSON.stringify([dockers, mounted])).not.toContain(network.agentEnv.FACTORY_GATEWAY_TOKEN);
  });

  it("an open sandbox (FACTORY_SANDBOX_EGRESS=open) joins no network and gets no gateway env, as before", async () => {
    const { sandbox, dockers } = recorded({ agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_TOKEN } });

    await sandbox.invoke(invocation());

    expect(dockers[0]!.network).toBeUndefined();
    expect(dockers[0]!.env).toBeUndefined();
  });
});

describe("a Run's own Claude credential (the env file's or the Claude for the factory card's, as it was when the Run started)", () => {
  /** Built at runtime so no key-shaped literal sits in the source: a key saved on the card. */
  const CARD_KEY = ["sk-ant-api03-", "PLANTED-CARD-KEY"].join("");

  it.each(Object.entries(RUNS))("%s Run: its turn gets a key of its own that the gateway holds the Run's key for, and nothing real reaches the sandbox", async (_, overrides) => {
    const { network } = scriptedNetwork({ credentials: { github: GITHUB_TOKEN } });
    const holds = () => network.holdsCredential(CARD_KEY);
    // What the gateway holds when the turn is admitted, and how many agent turns had run when it was released.
    const seen: { heldAtAdmit?: boolean; runsAtRelease?: number } = {};
    const watched: typeof network = {
      ...network,
      admit(claude) {
        const turn = network.admit(claude);
        seen.heldAtAdmit = holds();
        return { agentEnv: turn.agentEnv, release: () => ((seen.runsAtRelease = runs.length), turn.release()) };
      },
    };
    const { sandbox, dockers, mounted, mountedFiles, agentVisible, runs } = recorded({ network: watched, agentEnv: {} });

    await sandbox.invoke(invocation({ ...overrides, claude: { name: "ANTHROPIC_API_KEY", value: CARD_KEY } }));

    const everything = JSON.stringify([dockers, mounted, agentVisible(), mountedFiles]);
    expect(everything).not.toContain(CARD_KEY);
    expect(plantedIn(everything)).toEqual([]);
    const placeholder = /export ANTHROPIC_API_KEY='(sf-gateway-turn-[0-9a-f]{64})'/.exec(mountedFiles[0] ?? "")?.[1];
    expect(placeholder).toBeDefined();
    expect(mountedFiles[0]).toContain(`export FACTORY_GATEWAY_TOKEN='${placeholder}'`);
    expect(mountedFiles[0]).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(seen).toEqual({ heldAtAdmit: true, runsAtRelease: 1 });
    // Once the turn is over the gateway refuses its key: nothing holds the Run's credential for it any more.
    expect(holds()).toBe(false);
  });

  it("refuses a Run whose secret holds its own Claude credential, naming the secret and never the value", async () => {
    const { network } = scriptedNetwork({ credentials: { github: GITHUB_TOKEN } });
    const { sandbox, runs } = recorded({ network });

    const error = (await sandbox.invoke(invocation({ env: { MY_KEY: CARD_KEY }, claude: { name: "ANTHROPIC_API_KEY", value: CARD_KEY } })).catch((caught: unknown) => caught)) as Error;

    expect(error).toMatchObject({ name: "SandboxRefused", message: expect.stringContaining("MY_KEY") });
    expect(error.message).not.toContain(CARD_KEY);
    expect(runs).toEqual([]);
    expect(network.holdsCredential(CARD_KEY)).toBe(false);
  });

  it("an open sandbox gives the agent the Run's own credential in its secrets file, in place of the env file's", async () => {
    const { sandbox, dockers, mountedFiles } = recorded({ agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_TOKEN } });

    await sandbox.invoke(invocation({ claude: { name: "ANTHROPIC_API_KEY", value: CARD_KEY } }));

    expect(mountedFiles[0]).toContain(`export ANTHROPIC_API_KEY='${CARD_KEY}'`);
    expect(mountedFiles[0]).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(JSON.stringify(dockers)).not.toContain(CARD_KEY);
  });
});

describe("a locked sandbox refuses what would undo the lockdown", () => {
  it.each(["ANTHROPIC_BASE_URL", "HTTPS_PROXY", "no_proxy", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "GIT_CONFIG_COUNT", "npm_config_registry"])(
    "refuses a Run whose secrets set %s, without starting it",
    async (name) => {
      const { network } = scriptedNetwork();
      const { sandbox, runs, mounted } = recorded({ network });

      await expect(sandbox.invoke(invocation({ env: { [name]: "whatever" } }))).rejects.toMatchObject({
        name: "SandboxRefused",
        message: expect.stringContaining(name),
      });
      expect([runs, mounted]).toEqual([[], []]);
    },
  );

  it("refuses a Run whose secret holds one of the factory's tokens, naming the secret and never the value", async () => {
    const { network } = scriptedNetwork();
    const { sandbox, runs } = recorded({ network });

    const refused = sandbox.invoke(invocation({ env: { DEPLOY_TOKEN: GITHUB_TOKEN } }));

    await expect(refused).rejects.toMatchObject({ name: "SandboxRefused", message: expect.stringContaining("DEPLOY_TOKEN") });
    const error = (await refused.catch((caught: unknown) => caught)) as Error;
    expect(plantedIn(error.message)).toEqual([]);
    expect(runs).toEqual([]);
  });
});

describe("a locked sandbox fails closed when the gateway is down", () => {
  it("starts no agent turn, and says why", async () => {
    const { network } = scriptedNetwork({ gatewayFails: true });
    const { sandbox, runs, dockers } = recorded({ network });

    await expect(sandbox.invoke(invocation())).rejects.toMatchObject({ name: "SandboxGatewayDown", message: expect.stringMatching(/sandbox gateway isn't running.*EADDRINUSE/) });
    expect([runs, dockers]).toEqual([[], []]);
  });

  it("starts no `local tests` command", async () => {
    const { network } = scriptedNetwork({ gatewayFails: true });
    const { sandbox, execs, dockers } = recorded({ network });

    await expect(sandbox.runCommand!(COMMAND)).rejects.toMatchObject({ name: "SandboxGatewayDown" });
    expect([execs, dockers]).toEqual([[], []]);
  });
});

describe("a Run's MCP connections (ADR-0023), locked", () => {
  /** The `--mcp-config` the turn's Claude Code was started with. */
  const mcpConfigOf = (runs: RunOptions[]) => {
    const command = runs[0]!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true }).command;
    const quoted = /'--mcp-config' '([^']*)'/.exec(command)?.[1];
    return quoted === undefined ? undefined : (JSON.parse(quoted) as { mcpServers: Record<string, { type: string; url: string; headers?: Record<string, string> }> });
  };

  it("gives Claude Code one HTTP server per connection at the gateway's /mcp/<name>, with the turn's own key, beside the Brain's; the key names the Run", async () => {
    const { network } = scriptedNetwork();
    const admitted: { runId?: string; key?: string }[] = [];
    const watched: typeof network = {
      ...network,
      admit(claude, runId) {
        const turn = network.admit(claude, runId);
        admitted.push({ ...(runId !== undefined && { runId }), key: turn.agentEnv.FACTORY_GATEWAY_TOKEN! });
        return turn;
      },
    };
    const { sandbox, runs, agentVisible } = recorded({ network: watched, agentEnv: {} });

    await sandbox.invoke(invocation({ runId: "run-7", mcpConnections: ["notes", "tracker"], claude: { name: "CLAUDE_CODE_OAUTH_TOKEN", value: CLAUDE_TOKEN } }));

    const key = admitted[0]!.key!;
    expect(admitted).toEqual([{ runId: "run-7", key }]);
    expect(mcpConfigOf(runs)).toEqual({
      mcpServers: {
        brain: { type: "http", url: `${GATEWAY_URL}/brain-mcp`, headers: { Authorization: "Bearer brain-token" } },
        notes: { type: "http", url: `${GATEWAY_URL}/mcp/notes`, headers: { Authorization: `Bearer ${key}` } },
        tracker: { type: "http", url: `${GATEWAY_URL}/mcp/tracker`, headers: { Authorization: `Bearer ${key}` } },
      },
    });
    expect(plantedIn(agentVisible())).toEqual([]);
  });

  it("gives only the Brain's when the Run has no connection", async () => {
    const { network } = scriptedNetwork();
    const { sandbox, runs } = recorded({ network, agentEnv: {} });

    await sandbox.invoke(invocation({ runId: "run-7", claude: { name: "CLAUDE_CODE_OAUTH_TOKEN", value: CLAUDE_TOKEN } }));

    expect(Object.keys(mcpConfigOf(runs)!.mcpServers)).toEqual(["brain"]);
  });
});
