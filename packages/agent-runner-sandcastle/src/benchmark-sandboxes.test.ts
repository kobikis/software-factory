import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunOptions, RunResult, SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { afterEach, describe, expect, it } from "vitest";
import { benchmarkSandboxes, factorySandboxes, startSandboxGateway, type BenchmarkSandboxesOptions, type SandboxGatewayOptions } from "./index.ts";
import type { SandboxInvocation } from "./sandbox.ts";

/** Built at run time so no key-shaped literal sits in the source. */
const API_KEY = ["sk-ant-api03-", "PLANTED-REAL-API-KEY"].join("");
const GITHUB_TOKEN = ["ghp_", "PLANTEDREALGITHUBTOKEN"].join("");

/** The live factory's env file, with every setting that would open a Benchmark's sandboxes or point them at the live factory. */
const LIVE_ENV = {
  ANTHROPIC_API_KEY: API_KEY,
  GH_TOKEN: GITHUB_TOKEN,
  FACTORY_SANDBOX_EGRESS: "open",
  FACTORY_SANDBOX_EGRESS_ALLOW: "api.anthropic.com github.com *.githubusercontent.com",
  FACTORY_REPOS_DIR: "/Users/owner/live/repos",
  FACTORY_EVIDENCE_DIR: "/Users/owner/live/evidence",
  FACTORY_RUN_SKILLS_DIR: "/Users/owner/live/run-skills",
  FACTORY_MODEL_BACKEND: "claude-opus-5-5",
};

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
});

/** A web server that keeps the path of each request it gets. */
async function webServer(answer: string) {
  const got: string[] = [];
  const server = createServer((req: IncomingMessage, res) => {
    got.push(req.url!);
    req.resume().on("end", () => res.end(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { got, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** A Benchmark's sandboxes with Docker and Sandcastle recorded, and the real gateway in front of a fake internet. */
function benchmark(options: Partial<BenchmarkSandboxesOptions> = {}, containers: Record<string, Readonly<Record<string, string>>> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-benchmark-test-"));
  const gateways: (SandboxGatewayOptions & { port: number })[] = [];
  const dockers: DockerOptions[] = [];
  const runs: RunOptions[] = [];
  const secrets: string[] = [];
  const commands: string[][] = [];
  const internet = webServer("from the internet");
  const own = benchmarkSandboxes({
    env: LIVE_ENV,
    dataDir,
    localRepoClones: async (repo) => join(dataDir, "repos", repo),
    docker: async (args) => {
      commands.push([...args]);
      if (args[0] === "ps") return Object.keys(containers).join("\n");
      if (args[0] === "container") return JSON.stringify({ Env: Object.entries(containers[args.at(-1)!]!).map(([name, value]) => `${name}=${value}`) });
      if (args[0] === "network" && args[1] === "inspect") throw new Error("Error: No such network");
      return "true\n";
    },
    startGateway: async (given) => {
      const { origin } = await internet;
      const started = await startSandboxGateway({ ...given, upstream: () => origin, log: () => {} });
      gateways.push({ ...given, port: started.port });
      return started;
    },
    sandcastle: {
      docker: (dockerOptions) => {
        dockers.push(dockerOptions);
        const provider = {
          ...docker(),
          async create() {
            for (const { hostPath } of dockerOptions.mounts ?? []) for (const file of readdirSync(hostPath)) secrets.push(readFileSync(join(hostPath, file), "utf8"));
            return { worktreePath: "/home/agent/workspace", close: async () => {} };
          },
        };
        return provider as unknown as SandboxProvider;
      },
      run: async (runOptions): Promise<RunResult> => {
        runs.push(runOptions);
        await (await (runOptions.sandbox as unknown as { create(o: unknown): Promise<{ close(): Promise<void> }> }).create({ mounts: [] })).close();
        return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
      },
    },
    ...options,
  });
  closers.push(() => own.close());
  /** The command line of the agent the sandbox was last given. */
  const agentCommand = () => runs.at(-1)!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true }).command;
  return { own, dataDir, gateways, dockers, runs, secrets, commands, agentCommand, internet };
}

function invocation(overrides: Partial<SandboxInvocation> = {}): SandboxInvocation {
  return {
    runId: "run-1",
    targetRepo: "local/example-app",
    image: "software-factory-benchmark:0123456789ab",
    branch: "benchmark/task-1",
    model: "claude-opus-5-5",
    prompt: "Add a dark mode.",
    appendSystemPrompt: "",
    signal: new AbortController().signal,
    onStreamEvent: () => {},
    ...overrides,
  };
}

function send(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("a Benchmark's sandboxes", () => {
  it("are on the Benchmark's own locked network, whatever the env file says of the live factory's", async () => {
    const { own, dockers, commands } = benchmark();

    await own.sandbox.invoke(invocation());

    expect(dockers).toHaveLength(1);
    expect(dockers[0]!.network).toBe("sf-benchmark");
    // The Benchmark's own Docker is asked how many CPUs it has.
    expect(commands).toContainEqual(["info", "--format", "{{.NCPU}}"]);
    expect(dockers[0]!.env).toMatchObject({ HTTPS_PROXY: "http://sf-gateway:8080" });
    expect(JSON.stringify(commands)).not.toContain("sf-sandbox");
  });

  it("can't reach GitHub or web search through their gateway, and aren't offered Claude Code's web tools; Claude and npm work", async () => {
    const { own, gateways, agentCommand, internet } = benchmark();
    await own.sandbox.invoke(invocation());
    const { port, key } = gateways[0]!;
    const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
    const ask = (tools: unknown[]) => JSON.stringify({ model: "claude-opus-5-5", messages: [{ role: "user", content: "hi" }], tools });

    const replies = [
      await send(port, "GET", "/github/kobikis/example-app.git/info/refs?service=git-upload-pack", headers),
      await send(port, "GET", "/github-api/repos/kobikis/example-app/pulls", headers),
      await send(port, "POST", "/anthropic/v1/messages", headers, ask([{ type: "web_search_20260209", name: "web_search" }])),
      await send(port, "POST", "/anthropic/v1/messages", headers, ask([{ name: "Bash", input_schema: {} }])),
      await send(port, "GET", "/npm/left-pad", headers),
    ];

    expect(replies.map((reply) => reply.status)).toEqual([403, 403, 403, 200, 200]);
    expect((await internet).got).toEqual(["/v1/messages", "/left-pad"]);
    expect(agentCommand()).toContain("WebSearch");
    expect(agentCommand()).toContain("WebFetch");
  });

  it("hold no GitHub token anywhere, the gateway included, and only a placeholder for Claude's", async () => {
    const { own, gateways, dockers, secrets, agentCommand } = benchmark();

    await own.sandbox.invoke(invocation({ claude: { name: "ANTHROPIC_API_KEY", value: API_KEY } }));

    expect(gateways[0]!.credentials).toEqual({ anthropicApiKey: API_KEY });
    const seen = JSON.stringify([dockers, secrets, agentCommand()]);
    expect(seen).toContain("sf-gateway-turn-");
    expect(seen).not.toContain(API_KEY);
    expect(JSON.stringify([seen, gateways])).not.toContain(GITHUB_TOKEN);
  });

  it("reach the Brain they were given, never the live factory's", async () => {
    const live = await webServer("the live Brain");
    const brain = await webServer("the Benchmark's Brain");
    const { own, gateways, agentCommand } = benchmark({ env: { ...LIVE_ENV, FACTORY_BRAIN_MCP_URL: `${live.origin}/api/mcp` }, brain: { mcpUrl: `${brain.origin}/api/mcp`, token: "benchmark-brain-token" } });

    await own.sandbox.invoke(invocation());
    const reply = await send(gateways[0]!.port, "POST", "/brain-mcp", { authorization: "Bearer benchmark-brain-token" }, "{}");

    expect(agentCommand()).toContain("http://sf-gateway:8080/brain-mcp");
    expect(agentCommand()).toContain("benchmark-brain-token");
    expect(reply).toEqual({ status: 200, body: "the Benchmark's Brain" });
    expect([brain.got, live.got]).toEqual([["/api/mcp"], []]);
  });

  it("reach no Brain when given none, whatever port or address the env file gives the live factory's", async () => {
    const live = await webServer("the live Brain");
    for (const env of [
      { ...LIVE_ENV, FACTORY_BRAIN_MCP_URL: `${live.origin}/api/mcp` },
      { ...LIVE_ENV, FACTORY_PORT: new URL(live.origin).port },
    ]) {
      const { own, gateways, agentCommand } = benchmark({ env });

      await own.sandbox.invoke(invocation());
      const reply = await send(gateways[0]!.port, "POST", "/brain-mcp", {}, "{}");

      expect(agentCommand()).not.toContain("--mcp-config");
      expect(reply.status).toBe(404);
    }
    expect(live.got).toEqual([]);
  });

  it("work on Local repos only: a clone from GitHub would hold the finished change", async () => {
    const { own, runs } = benchmark();

    await expect(own.sandbox.invoke(invocation({ targetRepo: "kobikis/example-app" }))).rejects.toThrow(/kobikis\/example-app isn't a Local repo/);

    expect(runs).toEqual([]);
  });

  it("are the only ones it stops at start: not the live factory's, nor any other", async () => {
    const live = factorySandboxes({ instance: LIVE_ENV.FACTORY_REPOS_DIR });
    const { own: earlier, dataDir, dockers } = benchmark();
    await earlier.sandbox.invoke(invocation());
    const name = (n: number) => `sandcastle-0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
    const { own, commands } = benchmark({ dataDir }, { [name(1)]: live.env("run-1"), [name(2)]: dockers[0]!.env!, [name(3)]: {} });

    await own.runner.stopLeftoverSandboxes();

    expect(commands.filter(([command]) => command === "rm")).toEqual([["rm", "-f", name(2)]]);
  });

  it("have images and a runner of their own: its models from the env file, no MCP connections", async () => {
    const { own, dataDir } = benchmark();

    expect(await own.images.baseImage()).toMatch(/^software-factory-benchmark:[0-9a-f]{12}$/);
    expect(own.images.logsDir).toBe(join(dataDir, "sandbox-images"));
    expect(own.runner.reachesMcpConnections).toBe(false);
  });

  it("let the process end: closing them stops the gateway, and removes their relay and networks", async () => {
    const { own, gateways, commands } = benchmark();
    await own.sandbox.invoke(invocation());
    commands.length = 0;

    await own.close();

    expect(commands).toEqual([
      ["rm", "-f", "sf-benchmark-gateway"],
      ["network", "rm", "sf-benchmark", "sf-benchmark-egress"],
    ]);
    await expect(send(gateways[0]!.port, "GET", "/npm/left-pad")).rejects.toThrow();
  });

  it.each([
    ["the live factory's clones", { dataDir: "/Users/owner/live" }],
    ["a folder in the live factory's evidence", { dataDir: "/Users/owner/live/evidence/benchmark" }],
  ])("refuse to start on %s", (_, options) => {
    expect(() => benchmark(options)).toThrow(/live factory/);
  });
});
