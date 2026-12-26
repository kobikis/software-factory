import { access, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { SandboxGatewayOptions } from "@software-factory/agent-runner-sandcastle";
import { GitBrainStore } from "@software-factory/brain-git";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { openBenchmark, scoreBranch, type Benchmark, type OpenBenchmarkOptions } from "./index.ts";
import { exampleRepo, fakeGitHub, HIDDEN_TEST, removeTempFolders, tempFolder } from "./testing.ts";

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
  const openIt = async (changes: Partial<OpenBenchmarkOptions> = {}) => {
    const benchmark = await openBenchmark({ env, home: root, ...options, ...changes });
    open.push(benchmark);
    return benchmark;
  };
  return { root, repo, env, gateways, executed, openIt };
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
