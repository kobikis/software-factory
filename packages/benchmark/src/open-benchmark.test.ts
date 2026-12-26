import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NO_CLAUDE_CREDENTIAL, type SandboxGatewayOptions } from "@software-factory/agent-runner-sandcastle";
import { GitBrainStore } from "@software-factory/brain-git";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { envWithFile } from "@software-factory/service/env-file";
import { benchmarkCommand, checkedTasks, CLAUDE_CREDENTIALS, factoryModels, openBenchmark, openRunnableBenchmark, scoreBranch, type Benchmark, type OpenBenchmarkOptions, type OpenRunnableBenchmarkOptions, type SideOutcome } from "./index.ts";
import { exampleRepo, fakeGitHub, git, HIDDEN_TEST, removeTempFolders, taskPage, tempFolder } from "./testing.ts";

vi.setConfig({ testTimeout: 60_000 });
const open: Benchmark[] = [];
afterEach(async () => {
  for (const benchmark of open.splice(0)) await benchmark.close();
});
afterAll(removeTempFolders);

/** Built at run time so no key-shaped literal sits in the source. */
const API_KEY = ["sk-ant-api03-", "PLANTED-REAL-API-KEY"].join("");
const OAUTH_TOKEN = ["sk-ant-oat01-", "PLANTED-REAL-OAUTH-TOKEN"].join("");

async function setup() {
  const root = await tempFolder();
  const brainPath = join(root, "brain");
  await new GitBrainStore({ path: brainPath }).list("");
  const repo = await exampleRepo(join(root, "origin"));
  const env = { ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN, FACTORY_BRAIN_PATH: brainPath, FACTORY_BENCHMARK_DIR: join(root, "benchmark"), FACTORY_REPOS_DIR: join(root, "live", "repos") };
  const gateways: SandboxGatewayOptions[] = [];
  const executed: { command: string; seen: string }[] = [];
  const options = {
    host: fakeGitHub({ "acme/example-app": repo.folder }),
    // Docker and Sandcastle stand-ins that record what they are given.
    docker: async (args: readonly string[]) => (args[0] === "network" && args[1] === "inspect" ? Promise.reject(new Error("Error: No such network")) : args[0] === "ps" ? "" : "true\n"),
    startGateway: async (given: SandboxGatewayOptions) => {
      gateways.push(given);
      return { port: 1, listening: () => true, close: async () => {} };
    },
    sandcastle: {
      createSandbox: async (given: unknown) => ({
        exec: async (command: string) => {
          executed.push({ command, seen: JSON.stringify(given) });
          return { stdout: "", stderr: "", exitCode: 0 };
        },
        close: async () => ({}),
      }),
      discardBranch: async () => {},
    },
  } as unknown as Partial<OpenBenchmarkOptions>;
  const openIt = async (changes: Partial<OpenBenchmarkOptions> = {}) => opened(await openBenchmark({ env, home: root, ...options, ...changes }));
  const opened = <T extends Benchmark>(benchmark: T): T => {
    open.push(benchmark);
    return benchmark;
  };
  return { root, repo, env, options, gateways, executed, openIt, opened };
}

describe("opening the real Benchmark for a check", () => {
  it("runs tests on the task's copy through the Benchmark's sandboxes, which are given no Claude credential", async () => {
    const { repo, gateways, executed, openIt } = await setup();
    const { copies, runner } = await openIt();
    const task = {
      id: "greet",
      targetRepo: "acme/example-app",
      startingCommit: repo.startingCommit,
      realChange: repo.realChange,
      request: "Greet.",
      hiddenTests: { command: { command: HIDDEN_TEST.command, timeoutSeconds: 60 }, files: { [HIDDEN_TEST.path]: HIDDEN_TEST.text } },
      addedFiles: {},
    };
    const copy = await copies.make(task, "starting commit");

    const score = await scoreBranch({ runner, task, copy, branch: "main", image: "software-factory-benchmark:0123456789ab", test: { command: "sh test.sh", timeoutSeconds: 60 } });

    expect(score).toEqual({ hiddenTests: { outcome: "passed", output: "" }, existingTests: { outcome: "passed", output: "" } });
    expect(executed.map(({ command }) => command)).toEqual([expect.stringContaining(HIDDEN_TEST.command), expect.stringContaining("sh test.sh")]);
    expect(gateways[0]!.credentials).toEqual({});
    expect(JSON.stringify([gateways, executed])).not.toMatch(/PLANTED/);
  });

  it("keeps its state in its own folder, and lets one command at a time use it", async () => {
    const { env, openIt } = await setup();
    const first = await openIt();

    await expect(openIt()).rejects.toThrow(/another Benchmark command.*at work/i);
    await first.close();

    await expect(openIt()).resolves.toBeDefined();
    expect(await readdir(env.FACTORY_BENCHMARK_DIR)).toContain("lock.sqlite");
  });

  it("refuses to start without the Brain, and never makes a new one", async () => {
    const { root, env, openIt } = await setup();
    await mkdir(join(root, "empty"));

    await expect(openIt({ env: { ...env, FACTORY_BRAIN_PATH: undefined } })).rejects.toThrow(/FACTORY_BRAIN_PATH isn't set/);
    for (const path of [join(root, "empty"), join(root, "missing")]) {
      await expect(openIt({ env: { ...env, FACTORY_BRAIN_PATH: path } })).rejects.toThrow(/no Brain/);
    }
    expect(await readdir(join(root, "empty"))).toEqual([]);
    await expect(access(join(root, "missing"))).rejects.toThrow();
  });

  it("refuses a folder that shares the live factory's, and lets go of it", async () => {
    const { env, root, openIt } = await setup();

    await expect(openIt({ env: { ...env, FACTORY_BENCHMARK_DIR: join(root, "live") } })).rejects.toThrow(/live factory's/);
  });
});

describe("opening the real Benchmark for a run", () => {
  /**
   * Everything real but Docker, Claude Code, GitHub and the Keychain: the
   * agent leaves `greet.sh` changed and uncommitted in a real worktree, and
   * says what it says as Claude Code's own lines.
   */
  async function runnable(changes: { env?: Record<string, string | undefined>; card?: () => Promise<string | undefined> } = {}) {
    const world = await setup();
    const { root, repo } = world;
    const live = join(root, "live", "state");
    await mkdir(live, { recursive: true });
    await writeFile(join(live, "foreman.json"), JSON.stringify({ budget: { ownerSettings: { models: { implementer: "claude-opus-5-5", assistant: "retired" } }, spend: [{ month: "2026-01", usd: 12 }] } }));
    const env = { ...world.env, FACTORY_DATA_DIR: live, FACTORY_MODEL_IMPLEMENTER: "claude-haiku-5-5", ...changes.env };
    const page = taskPage(repo);
    const brain = new GitBrainStore({ path: env.FACTORY_BRAIN_PATH! });
    await brain.commit({ message: "Task", pages: [{ path: "benchmark/tasks/greet.md", content: page }] });
    await checkedTasks(env.FACTORY_BENCHMARK_DIR!).record("greet", page, true);

    const agents: { command: string; prompt: string; env: string }[] = [];
    const cardReads: string[] = [];
    let networks: string[] = [];
    const openRunnable = async () =>
      world.opened(
        await openRunnableBenchmark({
          ...world.options,
          home: root,
          env,
          connectionSecrets: {
            read: async (name: string) => {
              cardReads.push(name);
              return changes.card?.();
            },
          },
          sandcastle: {
            ...world.options.sandcastle,
            docker: (docker: { mounts?: { hostPath: string; sandboxPath: string }[]; network?: string }) => ({
              tag: "bind-mount",
              name: "docker",
              env: {},
              sandboxHomedir: "/home/agent",
              create: async () => {
                networks = [...networks, docker.network ?? "none"];
                const secrets = docker.mounts?.find((mount) => mount.sandboxPath === "/run/factory-env");
                agents.push({ command: "", prompt: "", env: secrets === undefined ? "" : await readFile(join(secrets.hostPath, "env"), "utf8") });
                return { worktreePath: "/w", close: async () => {} };
              },
            }),
            run: async (options: { cwd: string; prompt: string; branchStrategy: { branch: string; baseBranch: string }; sandbox: { create(o: object): Promise<{ close(): Promise<void> }> }; agent: { buildPrintCommand(o: object): { command: string } }; logging: { onAgentStreamEvent(e: object): void } }) => {
              const worktree = join(options.cwd, ".sandcastle", "worktrees", "agent");
              await git(options.cwd, "worktree", "add", "--quiet", "-b", options.branchStrategy.branch, worktree, options.branchStrategy.baseBranch);
              const handle = await options.sandbox.create({ worktreePath: worktree, mounts: [] });
              Object.assign(agents.at(-1)!, { command: options.agent.buildPrintCommand({ prompt: options.prompt, dangerouslySkipPermissions: true }).command, prompt: options.prompt });
              const say = (line: object) => options.logging.onAgentStreamEvent({ type: "raw", line: JSON.stringify(line) });
              say({ type: "system", subtype: "init", session_id: "s", plugins: [], mcp_servers: [] });
              await writeFile(join(worktree, "greet.sh"), "echo Hello $1\n");
              say({ type: "result", subtype: "success", is_error: false, session_id: "s", result: "Shall I commit it?", total_cost_usd: 1.5, modelUsage: { "claude-opus-5-5": { inputTokens: 1, outputTokens: 1 } } });
              await handle.close();
              return { iterations: [], stdout: "", commits: [], branch: options.branchStrategy.branch };
            },
          },
        } as unknown as OpenRunnableBenchmarkOptions),
      );
    return { ...world, env, live, brain, page, agents, cardReads, networks: () => networks, openRunnable };
  }

  it("runs the Baseline on the owner's model and credential, commits what it left, and writes only to the Brain's Benchmark pages and its own folder", async () => {
    const { root, brain, agents, gateways, executed, networks, live, openRunnable } = await runnable();
    const before = await readFile(join(live, "foreman.json"), "utf8");
    const lines: string[] = [];

    // The Docker stand-in has no image to build with, so the image is named here.
    const code = await benchmarkCommand(["run"], {
      print: (text) => void lines.push(text),
      terminal: { isTTY: true, ask: async () => "yes" },
      open: () => Promise.reject(new Error("no")),
      openToRun: async () => ({ ...(await openRunnable()), images: { ensureBase: async () => ({ ok: true, image: "software-factory-benchmark:0123456789ab" }) as never, ensureRepo: () => Promise.reject(new Error("no")) } }),
    });
    const printed = lines.join("\n");

    expect(printed).toMatch(/Baseline, on claude-opus-5-5 \(session\)/);
    expect(printed).toMatch(/the API key in the env file\. The Implementer's model is from Settings\./);
    expect(code).toBe(0);
    expect(agents).toHaveLength(1);
    expect(agents[0]!.prompt).toBe("Greet a visitor by the name they give.");
    expect(agents[0]!.command).toContain("--model 'claude-opus-5-5'");
    expect(agents[0]!.command).toContain("--max-budget-usd 15");
    for (const factorys of ["--append-system-prompt", "--mcp-config '", "--plugin-dir", "<promise>", "brain"]) expect(agents[0]!.command).not.toContain(factorys);
    expect(networks()).toEqual(["sf-benchmark"]);

    // What it left uncommitted was scored, on the hidden tests and the Test command, and kept.
    expect(executed.map(({ command }) => command)).toEqual([expect.stringContaining(HIDDEN_TEST.command), expect.stringContaining("sh test.sh")]);
    const [diffPage] = (await brain.list("benchmark/results")).filter((path) => !path.endsWith("report.md"));
    expect(await brain.read(diffPage!)).toContain("+echo Hello $1");

    // The key reached the gateway alone: the agent got a placeholder.
    expect(agents[0]!.env).toMatch(/sf-gateway-turn-/);
    expect(JSON.stringify([agents, executed, printed, gateways[0]!.credentials])).not.toMatch(/PLANTED/);
    for (const path of await brain.list("benchmark")) expect(await brain.read(path)).not.toMatch(/PLANTED/);

    expect(await readFile(join(live, "foreman.json"), "utf8")).toBe(before);
    expect(await readdir(live)).toEqual(["foreman.json"]);
    expect((await readdir(root)).sort()).toEqual(["benchmark", "brain", "live", "origin"]);
  });

  it("can start no agent until spending is allowed", async () => {
    const { env, agents, page, openRunnable } = await runnable();
    const benchmark = await openRunnable();
    const { copies, sides, allowSpending } = benchmark;
    const commits = { startingCommit: /Starting commit: (\w+)/.exec(page)![1]!, realChange: /Real change: (\w+)/.exec(page)![1]! };
    const task = { id: "greet", targetRepo: "acme/example-app", ...commits, request: "Greet.", hiddenTests: { command: { command: "true", timeoutSeconds: 1 }, files: {} }, addedFiles: {} };
    const run = async (): Promise<SideOutcome> => sides[0]!.run({ task, copy: await copies.make(task, "starting commit"), image: "software-factory-benchmark:0123456789ab", capUsd: 15, spent: () => {} });

    expect(env.ANTHROPIC_API_KEY).toBeDefined();
    expect(await run()).toEqual({ ending: { kind: "refused by Claude", reason: NO_CLAUDE_CREDENTIAL }, costUsd: 0, costKnown: true, modelsUsed: [] });
    expect(agents).toEqual([]);

    allowSpending();
    expect((await run()).ending).toEqual({ kind: "finished" });
  });

  it("uses the key from the Claude for the factory card when the env file has no credential, and says when there is none", async () => {
    const none = { ANTHROPIC_API_KEY: undefined, CLAUDE_CODE_OAUTH_TOKEN: undefined };
    const claude = async (changes: Parameters<typeof runnable>[0]) => {
      const world = await runnable(changes);
      const { claude } = await world.openRunnable();
      return { claude, reads: world.cardReads };
    };

    expect(await claude({ env: none, card: async () => API_KEY })).toEqual({ claude: { ok: true, what: expect.stringMatching(/^the API key from the Claude for the factory card/) }, reads: ["factory-anthropic-api-key"] });
    expect(await claude({ env: { ...none, CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN } })).toEqual({ claude: { ok: true, what: expect.stringMatching(/subscription token.*your plan's limits/) }, reads: [] });
    expect((await claude({ env: none })).claude).toEqual({ ok: false, problem: expect.stringMatching(/no Claude credential.*Claude for the factory/) });
    expect((await claude({ env: none, card: () => Promise.reject(new Error("security exit 51")) })).claude).toEqual({ ok: false, problem: expect.stringMatching(/couldn't be read: security exit 51/) });
  });

  it("lets no second command work on the same Benchmark, not even while the first one waits for its yes", async () => {
    const { agents, openRunnable } = await runnable();
    const command = (ask: () => Promise<string>) =>
      benchmarkCommand(["run"], { print: () => {}, terminal: { isTTY: true, ask }, open: () => Promise.reject(new Error("no")), openToRun: openRunnable });
    let second: unknown;

    await command(async () => {
      second = await command(async () => "yes").catch((error: Error) => error.message);
      return "no";
    });

    expect(second).toMatch(/Another Benchmark command is at work/);
    expect(agents).toEqual([]);
  });

  it("lets go of its folder when it can't open", async () => {
    const { live, openRunnable } = await runnable();
    await writeFile(join(live, "foreman.json"), "{ half");

    await expect(openRunnable()).rejects.toThrow(/Settings couldn't be read/);
    // Not "another command is at work".
    await expect(openRunnable()).rejects.toThrow(/Settings couldn't be read/);
    expect(await readFile(join(live, "foreman.json"), "utf8")).toBe("{ half");
  });
});

describe("the factory's models", () => {
  it("are the owner's from Settings, else the env file's, else the defaults, and are only read", async () => {
    const home = await tempFolder();
    const state = join(home, ".local", "share", "software-factory", "state");
    const env = { FACTORY_MODEL_IMPLEMENTER: " claude-haiku-5-5 ", FACTORY_MODEL_PM: "claude-haiku-5-5" };

    expect((await factoryModels({}, home)).from.implementer).toBe("the default");
    expect(await factoryModels(env, home)).toMatchObject({ models: { implementer: "claude-haiku-5-5" }, from: { implementer: "the env file" } });
    await expect(access(state)).rejects.toThrow();

    await mkdir(state, { recursive: true });
    // As it is saved with a fake in the live factory's world.
    await writeFile(join(state, "foreman.json"), JSON.stringify({ checkpoint: { budget: { ownerSettings: { models: { implementer: "claude-opus-5-5" } } } }, fakeWorld: {} }));
    expect(await factoryModels(env, home)).toMatchObject({ models: { implementer: "claude-opus-5-5", pm: "claude-haiku-5-5" }, from: { implementer: "Settings", pm: "the env file" } });
    expect(await readdir(state)).toEqual(["foreman.json"]);
  });
});

describe("the env a run reads", () => {
  it("takes a Claude credential from the env file only, never from the shell the owner typed in", async () => {
    const file = join(await tempFolder(), "env");
    await writeFile(file, "FACTORY_PORT=1\n");
    const shell = { SF_ENV_FILE: file, ANTHROPIC_API_KEY: "the shell's", FACTORY_BRAIN_PATH: "/b", FACTORY_PORT: "2" };

    expect(envWithFile(shell, CLAUDE_CREDENTIALS)).toEqual({ SF_ENV_FILE: file, FACTORY_BRAIN_PATH: "/b", FACTORY_PORT: "1" });

    await writeFile(file, "ANTHROPIC_API_KEY=the file's\n");
    expect(envWithFile(shell, CLAUDE_CREDENTIALS).ANTHROPIC_API_KEY).toBe("the file's");
  });
});
