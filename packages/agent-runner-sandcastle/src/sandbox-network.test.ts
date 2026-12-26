import { describe, expect, it } from "vitest";
import type { SandboxGateway, SandboxGatewayOptions } from "./sandbox-gateway.ts";
import { GATEWAY_RELAY, GATEWAY_URL, lockedSandboxNetwork, SANDBOX_NETWORK, type LockedSandboxNetworkOptions } from "./sandbox-network.ts";
import { SandboxGatewayDown } from "./sandbox.ts";

const CLAUDE_TOKEN = "sk-ant-oat01-PLANTED-REAL-CLAUDE-TOKEN";
const GITHUB_TOKEN = "ghp_PLANTEDREALGITHUBTOKEN0000000000";
const KEY = "sf-gateway-PLANTED-KEY";
const API_KEY = ["sk-ant-api03-", "PLANTED-REAL-API-KEY"].join("");

/** A Docker CLI that answers from a script and records every command; no real Docker. */
function scriptedDocker(answers: Record<string, string | Error> = {}) {
  const commands: string[][] = [];
  const docker = async (args: readonly string[]) => {
    commands.push([...args]);
    const line = args.join(" ");
    // The answer for the command that starts with these whole words.
    const answer = Object.entries(answers).find(([words]) => line === words || line.startsWith(`${words} `))?.[1];
    if (answer instanceof Error) throw answer;
    return answer ?? "";
  };
  return { docker, commands };
}

/** Docker as it is the first time: no sandbox network yet, no relay. */
const FRESH = {
  [`network inspect --format {{.Internal}} ${SANDBOX_NETWORK}`]: new Error("Error: No such network"),
  "network inspect --format {{.Internal}} sf-sandbox-egress": new Error("Error: No such network"),
  "inspect --format {{.State.Running}} sf-sandbox-gateway": "true\n",
};

function network(overrides: Partial<LockedSandboxNetworkOptions> = {}) {
  const gateways: SandboxGatewayOptions[] = [];
  let up = true;
  const scripted = scriptedDocker(FRESH);
  const locked = lockedSandboxNetwork({
    allow: ["api.anthropic.com", "github.com"],
    credentials: { claudeOAuthToken: CLAUDE_TOKEN, github: GITHUB_TOKEN },
    brainMcpUrl: "http://127.0.0.1:3000/api/mcp",
    relayImage: "software-factory-sandbox",
    agentUser: { uid: 501, gid: 20 },
    key: KEY,
    docker: scripted.docker,
    startGateway: async (options): Promise<SandboxGateway> => {
      gateways.push(options);
      up = true;
      return { port: 41234, listening: () => up, close: async () => void (up = false) };
    },
    ...overrides,
  });
  return { locked, gateways, commands: scripted.commands, stop: () => (up = false) };
}

describe("the locked sandbox network", () => {
  it("starts the gateway with the allowlist and credentials, then makes the internal network and the relay", async () => {
    const { locked, gateways, commands } = network();

    await locked.ready();

    expect(gateways).toEqual([
      {
        allow: ["api.anthropic.com", "github.com"],
        credentials: { claudeOAuthToken: CLAUDE_TOKEN, github: GITHUB_TOKEN },
        key: KEY,
        brainMcpUrl: "http://127.0.0.1:3000/api/mcp",
        turnKeys: new Map(),
      },
    ]);
    expect(commands).toEqual([
      ["network", "inspect", "--format", "{{.Internal}}", "sf-sandbox"],
      ["network", "create", "--internal", "sf-sandbox"],
      ["network", "inspect", "--format", "{{.Internal}}", "sf-sandbox-egress"],
      ["network", "create", "sf-sandbox-egress"],
      ["rm", "-f", GATEWAY_RELAY],
      [
        "run",
        "--detach",
        "--name",
        GATEWAY_RELAY,
        "--network",
        "sf-sandbox-egress",
        "--add-host",
        "host.docker.internal:host-gateway",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--read-only",
        "--init",
        "--user",
        "501:20",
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
        "software-factory-sandbox",
        "-e",
        expect.stringContaining("host.docker.internal"),
        "41234",
      ],
      ["network", "connect", "--alias", "sf-gateway", "sf-sandbox", GATEWAY_RELAY],
    ]);
  });

  it("puts no token or key on any Docker command line", async () => {
    const { locked, commands } = network();

    await locked.ready();

    const text = JSON.stringify(commands);
    for (const planted of [CLAUDE_TOKEN, GITHUB_TOKEN, KEY]) expect(text).not.toContain(planted);
  });

  it("only checks the relay is running on later Runs, and starts it again when it isn't", async () => {
    const { locked, commands } = network();
    await locked.ready();
    commands.length = 0;

    await locked.ready();

    expect(commands).toEqual([["inspect", "--format", "{{.State.Running}}", GATEWAY_RELAY]]);
  });

  it("starts one gateway and one relay for Runs that start together", async () => {
    const { locked, gateways, commands } = network();

    await Promise.all([locked.ready(), locked.ready(), locked.ready()]);

    expect(gateways).toHaveLength(1);
    expect(commands.filter((command) => command[0] === "run")).toHaveLength(1);
  });

  it("starts the gateway again when it stopped listening", async () => {
    const { locked, gateways, stop } = network();
    await locked.ready();
    stop();

    await locked.ready();

    expect(gateways).toHaveLength(2);
  });

  it("keeps an existing internal network", async () => {
    const scripted = scriptedDocker({ "network inspect --format {{.Internal}} sf-sandbox": "true\n", "network inspect --format {{.Internal}} sf-sandbox-egress": "false\n" });
    const { locked } = network({ docker: scripted.docker });

    await locked.ready();

    expect(scripted.commands.filter((command) => command[1] === "create")).toEqual([]);
  });

  it("refuses a sandbox network that exists but isn't internal, so no Run starts", async () => {
    const scripted = scriptedDocker({ "network inspect --format {{.Internal}} sf-sandbox": "false\n" });
    const { locked } = network({ docker: scripted.docker });

    const ready = locked.ready();

    await expect(ready).rejects.toBeInstanceOf(SandboxGatewayDown);
    await expect(ready).rejects.toThrow(/sf-sandbox exists but isn't internal.*docker network rm sf-sandbox/);
  });

  it("is down when Docker can't make the relay, saying why", async () => {
    const scripted = scriptedDocker({ ...FRESH, "run --detach": new Error("docker run failed: Cannot connect to the Docker daemon") });
    const { locked } = network({ docker: scripted.docker });

    await expect(locked.ready()).rejects.toThrow(/sandbox gateway isn't running.*Cannot connect to the Docker daemon/);
  });

  it("is down when the gateway can't listen", async () => {
    const { locked } = network({
      startGateway: async () => {
        throw new Error("listen EADDRINUSE: address already in use 127.0.0.1:41234");
      },
    });

    await expect(locked.ready()).rejects.toThrow(/sandbox gateway isn't running.*EADDRINUSE/);
  });

  it("tries again on the next Run after being down", async () => {
    const scripted = scriptedDocker({ ...FRESH, "run --detach": new Error("Docker is down") });
    const { locked } = network({ docker: scripted.docker });
    await expect(locked.ready()).rejects.toBeInstanceOf(SandboxGatewayDown);
    scripted.commands.length = 0;

    await expect(locked.ready()).rejects.toBeInstanceOf(SandboxGatewayDown);

    expect(scripted.commands.some((command) => command[0] === "run")).toBe(true);
  });

  it("points Claude Code, git, npm and every other tool at the gateway, with placeholders instead of tokens", () => {
    const { locked } = network();

    expect(locked.name).toBe(SANDBOX_NETWORK);
    expect(locked.env).toEqual({
      ANTHROPIC_BASE_URL: `${GATEWAY_URL}/anthropic`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: `url.${GATEWAY_URL}/github/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
      GIT_CONFIG_KEY_1: `url.${GATEWAY_URL}/github/.insteadOf`,
      GIT_CONFIG_VALUE_1: "git@github.com:",
      GIT_CONFIG_KEY_2: `url.${GATEWAY_URL}/github/.insteadOf`,
      GIT_CONFIG_VALUE_2: "ssh://git@github.com/",
      npm_config_registry: `${GATEWAY_URL}/npm/`,
      YARN_NPM_REGISTRY_SERVER: `${GATEWAY_URL}/npm/`,
      FACTORY_GITHUB_API_URL: `${GATEWAY_URL}/github-api`,
      HTTPS_PROXY: GATEWAY_URL,
      https_proxy: GATEWAY_URL,
      HTTP_PROXY: GATEWAY_URL,
      http_proxy: GATEWAY_URL,
      NO_PROXY: "sf-gateway,localhost,127.0.0.1,::1",
      no_proxy: "sf-gateway,localhost,127.0.0.1,::1",
    });
    expect(locked.agentEnv).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: KEY,
      FACTORY_GATEWAY_TOKEN: KEY,
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_3: `http.${GATEWAY_URL}/github/.extraHeader`,
      GIT_CONFIG_VALUE_3: `Authorization: Bearer ${KEY}`,
    });
    expect(locked.brainMcpUrl).toBe(`${GATEWAY_URL}/brain-mcp`);
    expect(JSON.stringify([locked.env, locked.agentEnv])).not.toMatch(/PLANTED-REAL/);
  });

  it("knows the factory's credentials, so a Run's secret holding one can be refused", () => {
    const { locked } = network();

    expect([CLAUDE_TOKEN, GITHUB_TOKEN, "postgres://dev"].map((value) => locked.holdsCredential(value))).toEqual([true, true, false]);
  });

  it("gives the agent the placeholder as ANTHROPIC_API_KEY when the gateway holds an API key, and never an OAuth placeholder too", () => {
    const { locked } = network({ credentials: { anthropicApiKey: API_KEY, claudeOAuthToken: CLAUDE_TOKEN, github: GITHUB_TOKEN } });

    expect(locked.agentEnv).toEqual({
      ANTHROPIC_API_KEY: KEY,
      FACTORY_GATEWAY_TOKEN: KEY,
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_3: `http.${GATEWAY_URL}/github/.extraHeader`,
      GIT_CONFIG_VALUE_3: `Authorization: Bearer ${KEY}`,
    });
    expect(JSON.stringify([locked.env, locked.agentEnv])).not.toMatch(/PLANTED-REAL/);
    expect([API_KEY, CLAUDE_TOKEN].map((value) => locked.holdsCredential(value))).toEqual([true, true]);
    // A Run's secret may set neither, whichever the gateway holds.
    expect(["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"].every((name) => locked.reservedNames.has(name))).toBe(true);
  });

  it("admits each turn with a key of its own for the Claude credential its Run started with, which the gateway holds until the turn is released", async () => {
    const { locked, gateways } = network({ credentials: { github: GITHUB_TOKEN } });
    await locked.ready();
    const turnKeys = gateways[0]!.turnKeys!;

    const onKey = locked.admit({ name: "ANTHROPIC_API_KEY", value: API_KEY });
    const onToken = locked.admit({ name: "CLAUDE_CODE_OAUTH_TOKEN", value: CLAUDE_TOKEN });
    const key = onKey.agentEnv.FACTORY_GATEWAY_TOKEN!;

    expect(key).toMatch(/^sf-gateway-turn-[0-9a-f]{64}$/);
    expect(onToken.agentEnv.FACTORY_GATEWAY_TOKEN).not.toBe(key);
    expect(onKey.agentEnv).toEqual({
      ANTHROPIC_API_KEY: key,
      FACTORY_GATEWAY_TOKEN: key,
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_3: `http.${GATEWAY_URL}/github/.extraHeader`,
      GIT_CONFIG_VALUE_3: `Authorization: Bearer ${key}`,
    });
    expect(Object.keys(onToken.agentEnv)).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(Object.keys(onToken.agentEnv)).not.toContain("ANTHROPIC_API_KEY");
    expect(JSON.stringify([onKey.agentEnv, onToken.agentEnv])).not.toMatch(/PLANTED-REAL/);
    expect(turnKeys.get(key)).toEqual({ anthropicApiKey: API_KEY });
    expect([API_KEY, CLAUDE_TOKEN].map((value) => locked.holdsCredential(value))).toEqual([true, true]);

    onKey.release();
    onToken.release();

    expect(turnKeys.size).toBe(0);
    // Once no turn holds them, they are the factory's no more (the card's key was disconnected, say).
    expect([API_KEY, CLAUDE_TOKEN].map((value) => locked.holdsCredential(value))).toEqual([false, false]);
  });

  it("makes a new random key for each factory when none is given", () => {
    const one = lockedSandboxNetwork({ allow: [], credentials: {}, relayImage: "i", agentUser: { uid: 501, gid: 20 } });
    const two = lockedSandboxNetwork({ allow: [], credentials: {}, relayImage: "i", agentUser: { uid: 501, gid: 20 } });

    expect(one.agentEnv.CLAUDE_CODE_OAUTH_TOKEN).toMatch(/^sf-gateway-[0-9a-f]{64}$/);
    expect(one.agentEnv.CLAUDE_CODE_OAUTH_TOKEN).not.toBe(two.agentEnv.CLAUDE_CODE_OAUTH_TOKEN);
  });
});

describe("a sandbox network of its own name, beside another factory's on the same Docker", () => {
  /** Docker's CLI over the networks and containers there are, which refuses a name twice, as Docker does. */
  function sharedDocker() {
    const networks = new Map<string, { internal: boolean }>();
    const containers = new Map<string, { networks: string[]; port: string }>();
    const docker = async (args: readonly string[]): Promise<string> => {
      const name = args.at(-1)!;
      const [command, sub] = args;
      if (command === "network" && sub === "inspect") {
        if (!networks.has(name)) throw new Error("Error: No such network");
        return `${networks.get(name)!.internal}\n`;
      }
      if (command === "network" && sub === "create") return void networks.set(name, { internal: args.includes("--internal") }), "";
      if (command === "network" && sub === "rm") {
        for (const network of args.slice(2)) networks.delete(network);
        return "";
      }
      if (command === "network" && sub === "connect") return void containers.get(name)!.networks.push(args.at(-2)!), "";
      if (command === "rm") return void containers.delete(name), "";
      if (command === "inspect") {
        if (!containers.has(name)) throw new Error("Error: No such object");
        return "true\n";
      }
      if (command === "run") {
        const named = args[args.indexOf("--name") + 1]!;
        if (containers.has(named)) throw new Error(`Conflict. The container name "/${named}" is already in use`);
        containers.set(named, { networks: [args[args.indexOf("--network") + 1]!], port: name });
        return "";
      }
      throw new Error(`unexpected docker ${args.join(" ")}`);
    };
    return { docker, networks, containers };
  }

  const onPort = (port: number) => async (): Promise<SandboxGateway> => {
    let up = true;
    return { port, listening: () => up, close: async () => void (up = false) };
  };
  const LIVE = { networks: ["sf-sandbox-egress", "sf-sandbox"], port: "41000" };
  const OWN = { networks: ["sf-benchmark-egress", "sf-benchmark"], port: "42000" };

  it("each starts its own networks and relay, whichever starts first, and leaves the other's alone", async () => {
    for (const order of ["live first", "benchmark first"]) {
      const { docker, networks, containers } = sharedDocker();
      const live = network({ docker, startGateway: onPort(41000) }).locked;
      const own = network({ docker, startGateway: onPort(42000), name: "sf-benchmark" }).locked;

      for (const one of order === "live first" ? [live, own, live] : [own, live, own]) await one.ready();

      expect(Object.fromEntries(containers)).toEqual({ "sf-sandbox-gateway": LIVE, "sf-benchmark-gateway": OWN });
      expect(Object.fromEntries(networks)).toEqual({
        "sf-sandbox": { internal: true },
        "sf-sandbox-egress": { internal: false },
        "sf-benchmark": { internal: true },
        "sf-benchmark-egress": { internal: false },
      });
      expect([live.name, own.name]).toEqual(["sf-sandbox", "sf-benchmark"]);
      // Its sandboxes find their own relay under the same name, each on its own network.
      expect(own.env).toEqual(live.env);
    }
  });

  it("closing one takes its own gateway, relay and networks away, and can start again", async () => {
    const { docker, networks, containers } = sharedDocker();
    const live = network({ docker, startGateway: onPort(41000) }).locked;
    const own = network({ docker, startGateway: onPort(42000), name: "sf-benchmark" }).locked;
    await live.ready();
    await own.ready();

    await own.close();

    expect(Object.fromEntries(containers)).toEqual({ "sf-sandbox-gateway": LIVE });
    expect([...networks.keys()].sort()).toEqual(["sf-sandbox", "sf-sandbox-egress"]);

    await own.ready();
    expect(Object.fromEntries(containers)).toEqual({ "sf-sandbox-gateway": LIVE, "sf-benchmark-gateway": OWN });
  });

  it("closing one that never started touches nothing", async () => {
    const { locked, commands } = network({ name: "sf-benchmark" });

    await locked.close();

    expect(commands).toEqual([]);
  });

  it.each(["sf-sandbox-egress", "sf-sandbox-gateway", "SF", "a b", "--internal", ""])("refuses %j as a name: Docker couldn't take it, or it could be another factory's", (name) => {
    expect(() => network({ name })).toThrow(/network name/);
  });

  it("a sealed network has a sealed gateway, never offers the agent web tools, and doesn't suggest opening sandboxes when it is down", async () => {
    const { locked, gateways } = network({ sealed: true });
    await locked.ready();
    const down = network({ sealed: true, startGateway: async () => Promise.reject(new Error("listen EADDRINUSE")) }).locked;

    const error = (await down.ready().catch((caught: unknown) => caught)) as Error;

    expect(gateways[0]).toMatchObject({ sealed: true });
    expect(locked.deniedTools).toEqual(["WebSearch", "WebFetch"]);
    expect(network().locked.deniedTools).toBeUndefined();
    expect(error).toBeInstanceOf(SandboxGatewayDown);
    expect(error.message).not.toContain("FACTORY_SANDBOX_EGRESS");
  });
});
