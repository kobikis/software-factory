import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { benchmarkSandboxes, claudeCredentialFromEnv, type BenchmarkSandboxes, type BenchmarkSandboxesOptions, type ClaudeCredential, type CloneHost } from "@software-factory/agent-runner-sandcastle";
import { GitBrainStore } from "@software-factory/brain-git";
import { errorText, type ConnectionSecrets } from "@software-factory/foreman";
import { agentSdkSupervisorFromEnv, type QueryFn } from "@software-factory/supervisor-agent-sdk";
import { startBrainServer, type BrainServer } from "./brain-server.ts";
import { checkedTasks } from "./checked-tasks.ts";
import type { Benchmark, RunnableBenchmark } from "./command.ts";
import { factorySettings } from "./factory-settings.ts";
import { tryGit } from "./git.ts";
import { lockBenchmark } from "./lock.ts";
import { baseline } from "./sides/baseline.ts";
import { factory } from "./sides/factory.ts";
import { taskCopies } from "./task-copy.ts";

type Env = Readonly<Record<string, string | undefined>>;

export interface OpenBenchmarkOptions extends Pick<BenchmarkSandboxesOptions, "docker" | "startGateway" | "sandcastle"> {
  /** The factory's env (its env file's values over the shell's). */
  readonly env: Env;
  /** Default: the owner's home folder. */
  readonly home?: string;
  /** Clones a GitHub repo; tests stand in a fake. */
  readonly host?: CloneHost;
}

export interface OpenRunnableBenchmarkOptions extends OpenBenchmarkOptions {
  /** Where the Claude for the factory card's key is kept, read when the env has no credential. No default: a test must never read the real one. */
  readonly connectionSecrets: Pick<ConnectionSecrets, "read">;
  /** The Agent SDK's `query`, for the Supervisor; tests stand in one that spends nothing. */
  readonly query?: QueryFn;
}

/** The env's names for a Claude credential: they are taken out, so nothing started from the env could spend tokens. */
export const CLAUDE_CREDENTIALS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

/** `FACTORY_BENCHMARK_DIR`: the Benchmark's state folder, apart from the live factory's. */
export function benchmarkDirFromEnv(env: Env, home: string = homedir()): string {
  return resolve(env.FACTORY_BENCHMARK_DIR?.trim() || join(home, ".local", "share", "software-factory", "benchmark"));
}

/**
 * The real tools for `check`: the owner's Brain, git copies, and Docker
 * sandboxes of the Benchmark's own, with no Claude credential anywhere in
 * them. Nothing starts until it is used. Close it when done, or the process
 * never ends.
 */
export async function openBenchmark(options: OpenBenchmarkOptions): Promise<Benchmark> {
  const { brain, copies, sandboxes, checked, close } = await openTools(options, () => undefined);
  return { brain, copies, checked, runner: sandboxes.runner, images: sandboxes.images, close };
}

/**
 * The real tools for `run`: those of `check`, the sides, and the Claude
 * credential the live factory would use. The agent runner has none until
 * `allowSpending`, and refuses to start an agent before.
 */
export async function openRunnableBenchmark(options: OpenRunnableBenchmarkOptions): Promise<RunnableBenchmark> {
  const { env, home = homedir() } = options;
  let allowed: ClaudeCredential | undefined;
  const brainServer = await startBrainServer();
  let tools;
  try {
    tools = await openTools(options, () => allowed, brainServer);
  } catch (error) {
    await brainServer.close();
    throw error;
  }
  const { brain, copies, sandboxes, checked, dataDir, close } = tools;
  try {
    const claude = await claudeCredential(env, options.connectionSecrets);
    const settings = await factorySettings(env, home);
    const { runner } = sandboxes;
    // Works on this machine, not in a sandbox, so it is asked for its credential here too: none until spending is allowed.
    const supervisor = agentSdkSupervisorFromEnv(
      { PATH: env.PATH },
      dataDir,
      (runId) => {
        const credential = runner.claudeCredentialOf(runId) ?? allowed;
        return credential && { kind: credential.name === "ANTHROPIC_API_KEY" ? "api-key" : "oauth-token", value: credential.value };
      },
      options.query,
    );
    const order = { runner, supervisor, copies, evidence: sandboxes.evidence, brain: brainServer, settings, dataDir };
    return {
      brain,
      copies,
      checked,
      dataDir,
      runner,
      images: sandboxes.images,
      sides: [baseline({ runner, model: settings.models.implementer }), factory(order), factory({ ...order, withoutReviewers: true })],
      claude: claude.ok ? { ok: true, what: `${claude.what}. The Implementer's model is from ${settings.from.implementer}.` } : claude,
      allowSpending: () => void (claude.ok && (allowed = claude.credential)),
      factoryCommit: await factoryCommit(),
      now: () => new Date(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** What both commands stand on. `credential` is asked each time an agent starts; `brainServer` is closed with the rest. */
async function openTools(options: OpenBenchmarkOptions, credential: () => ClaudeCredential | undefined, brainServer?: BrainServer) {
  const { host, docker, startGateway, sandcastle, home = homedir() } = options;
  const env = Object.fromEntries(Object.entries(options.env).filter(([name]) => !CLAUDE_CREDENTIALS.includes(name)));
  const brain = await ownersBrain(env, home);
  const dataDir = benchmarkDirFromEnv(env, home);
  const release = lockBenchmark(dataDir);
  try {
    const copies = taskCopies({ dataDir, localReposRoot: env.FACTORY_LOCAL_REPOS_ROOT, home, ...(host !== undefined && { host }) });
    const sandboxes: BenchmarkSandboxes = benchmarkSandboxes({
      env,
      dataDir,
      localRepoClones: (targetRepo) => copies.localRepos.clone(targetRepo),
      claudeCredential: credential,
      ...(brainServer !== undefined && { brain: { mcpUrl: brainServer.mcpUrl, token: brainServer.token } }),
      ...(docker !== undefined && { docker }),
      ...(startGateway !== undefined && { startGateway }),
      ...(sandcastle !== undefined && { sandcastle }),
    });
    return { brain, copies, sandboxes, dataDir, checked: checkedTasks(dataDir), close: () => sandboxes.close().finally(() => brainServer?.close()).finally(release) };
  } catch (error) {
    release();
    throw error;
  }
}

type FoundCredential = { readonly ok: true; readonly credential: ClaudeCredential; readonly what: string } | { readonly ok: false; readonly problem: string };

/** The credential the live factory's Runs use: the env file's, else the key pasted on the Claude for the factory card. */
async function claudeCredential(env: Env, secrets: Pick<ConnectionSecrets, "read">): Promise<FoundCredential> {
  const inEnv = claudeCredentialFromEnv(env);
  if (inEnv !== undefined) {
    const what = inEnv.name === "ANTHROPIC_API_KEY" ? "the API key in the env file" : "the subscription token in the env file, so it uses up your plan's limits";
    return { ok: true, credential: inEnv, what };
  }
  let key: string | undefined;
  try {
    key = (await secrets.read("factory-anthropic-api-key"))?.trim();
  } catch (error) {
    return { ok: false, problem: `The factory's Claude credential couldn't be read: ${errorText(error)}` };
  }
  if (!key) return { ok: false, problem: "The factory has no Claude credential: paste an Anthropic API key on Factory settings → Claude for the factory, or set ANTHROPIC_API_KEY in the env file." };
  return { ok: true, credential: { name: "ANTHROPIC_API_KEY", value: key }, what: "the API key from the Claude for the factory card" };
}

/** This repo's commit, saying so when its files differ from it. */
export async function factoryCommit(): Promise<string> {
  const repo = resolve(import.meta.dirname, "../../..");
  const head = await tryGit(repo, ["rev-parse", "HEAD"]);
  if (head.code !== 0) return "unknown";
  const changed = (await tryGit(repo, ["status", "--porcelain"])).stdout.trim() !== "";
  return `${head.stdout.trim()}${changed ? " with uncommitted changes" : ""}`;
}

/** The owner's Brain, which must be there already: a store pointed at an empty folder would start a new one in it. */
async function ownersBrain(env: Env, home: string): Promise<GitBrainStore> {
  const typed = env.FACTORY_BRAIN_PATH?.trim();
  if (!typed) throw new Error("FACTORY_BRAIN_PATH isn't set, and the Benchmark's tasks are in the Brain. Set it in the env file.");
  const path = typed.startsWith("~/") ? join(home, typed.slice(2)) : typed;
  await access(join(path, ".git")).catch(() => {
    throw new Error(`There is no Brain in ${path} (FACTORY_BRAIN_PATH): the Benchmark's tasks are in it.`);
  });
  return new GitBrainStore({ path });
}
