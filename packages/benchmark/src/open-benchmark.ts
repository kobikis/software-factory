import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { benchmarkSandboxes, type BenchmarkSandboxesOptions, type CloneHost } from "@software-factory/agent-runner-sandcastle";
import { GitBrainStore } from "@software-factory/brain-git";
import type { Benchmark } from "./command.ts";
import { lockBenchmark } from "./lock.ts";
import { taskCopies } from "./task-copy.ts";

export interface OpenBenchmarkOptions extends Pick<BenchmarkSandboxesOptions, "docker" | "startGateway" | "sandcastle"> {
  /** The factory's env (its env file's values over the shell's). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Default: the owner's home folder. */
  readonly home?: string;
  /** Clones a GitHub repo; tests stand in a fake. */
  readonly host?: CloneHost;
}

/** The env's names for a Claude credential: a check gets neither, so nothing it starts could spend tokens. */
const CLAUDE_CREDENTIALS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

/** `FACTORY_BENCHMARK_DIR`: the Benchmark's state folder, apart from the live factory's. */
export function benchmarkDirFromEnv(env: Readonly<Record<string, string | undefined>>, home: string = homedir()): string {
  return resolve(env.FACTORY_BENCHMARK_DIR?.trim() || join(home, ".local", "share", "software-factory", "benchmark"));
}

/**
 * The real tools for `check`: the owner's Brain, git copies, and Docker
 * sandboxes of the Benchmark's own, with no Claude credential anywhere in
 * them. Nothing starts until it is used. Close it when done, or the process
 * never ends.
 */
export async function openBenchmark(options: OpenBenchmarkOptions): Promise<Benchmark> {
  const { host, docker, startGateway, sandcastle, home = homedir() } = options;
  const env = Object.fromEntries(Object.entries(options.env).filter(([name]) => !CLAUDE_CREDENTIALS.includes(name)));
  const brain = await ownersBrain(env, home);
  const dataDir = benchmarkDirFromEnv(env, home);
  const release = lockBenchmark(dataDir);
  try {
    const copies = taskCopies({ dataDir, localReposRoot: env.FACTORY_LOCAL_REPOS_ROOT, home, ...(host !== undefined && { host }) });
    const sandboxes = benchmarkSandboxes({
      env,
      dataDir,
      localRepoClones: (targetRepo) => copies.localRepos.clone(targetRepo),
      ...(docker !== undefined && { docker }),
      ...(startGateway !== undefined && { startGateway }),
      ...(sandcastle !== undefined && { sandcastle }),
    });
    return {
      brain,
      copies,
      runner: sandboxes.runner,
      images: sandboxes.images,
      close: () => sandboxes.close().finally(release),
    };
  } catch (error) {
    release();
    throw error;
  }
}

/** The owner's Brain, which must be there already: a store pointed at an empty folder would start a new one in it. */
async function ownersBrain(env: Readonly<Record<string, string | undefined>>, home: string): Promise<GitBrainStore> {
  const typed = env.FACTORY_BRAIN_PATH?.trim();
  if (!typed) throw new Error("FACTORY_BRAIN_PATH isn't set, and the Benchmark's tasks are in the Brain. Set it in the env file.");
  const path = typed.startsWith("~/") ? join(home, typed.slice(2)) : typed;
  await access(join(path, ".git")).catch(() => {
    throw new Error(`There is no Brain in ${path} (FACTORY_BRAIN_PATH): the Benchmark's tasks are in it.`);
  });
  return new GitBrainStore({ path });
}
