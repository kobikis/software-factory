import type { CreateSandboxOptions, RunOptions, RunResult, Sandbox as SandcastleSandboxHandle, SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import type { LockedSandboxNetwork } from "./sandbox-network.ts";

/**
 * Docker without Docker: Sandcastle's provider, recorded, whose sandboxes
 * get container names as Sandcastle's do, and Sandcastle's `createSandbox()`
 * and `run()` starting them through it. A command such a sandbox runs
 * answers from `answer` (exit 0 by default).
 */
export function fakeDocker(answer: (command: string) => { exitCode: number; stdout?: string } = () => ({ exitCode: 0 })) {
  const log: string[] = [];
  const dockers: DockerOptions[] = [];
  const created: CreateSandboxOptions[] = [];
  const execs: { container: string; command: string }[] = [];
  const runs: RunOptions[] = [];
  const discarded: [string, string, string | undefined][] = [];
  const gitCalls: [string, string[]][] = [];
  let count = 0;
  const provider = (options: DockerOptions): SandboxProvider => {
    dockers.push(options);
    return {
      ...docker(options),
      create: async () => {
        const name = `sandcastle-${++count}`;
        log.push(`start ${name} (${options.imageName})`);
        return { worktreePath: "/home/agent/workspace", sandboxId: name, close: async () => void log.push(`stop ${name}`) };
      },
    } as unknown as SandboxProvider;
  };
  const createSandbox = async (options: CreateSandboxOptions): Promise<SandcastleSandboxHandle> => {
    created.push(options);
    const handle = await (options.sandbox as unknown as { create(o: unknown): Promise<{ sandboxId: string; close(): Promise<void> }> }).create({});
    return {
      branch: options.branch,
      worktreePath: `${options.cwd}/.sandcastle/worktrees/x`,
      exec: async (command: string) => {
        execs.push({ container: handle.sandboxId, command });
        return { stdout: "", stderr: "", ...answer(command) };
      },
      close: async () => (await handle.close(), { preservedWorktreePath: undefined }),
    } as unknown as SandcastleSandboxHandle;
  };
  const run = async (options: RunOptions): Promise<RunResult> => {
    runs.push(options);
    const handle = await (options.sandbox as unknown as { create(o: unknown): Promise<{ close(): Promise<void> }> }).create({});
    log.push("the Verifier's turn");
    await handle.close();
    return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
  };
  const git = async (cwd: string, args: readonly string[]) => {
    gitCalls.push([cwd, [...args]]);
    return args[0] === "symbolic-ref" ? "refs/remotes/origin/main\n" : "";
  };
  const options = {
    repoDir: async (repo: string) => `/repos/${repo}`,
    docker: provider,
    createSandbox,
    run,
    git,
    discardBranch: async (cwd: string, branch: string, worktree: string | undefined) => void discarded.push([cwd, branch, worktree]),
  };
  return { options, log, dockers, created, execs, runs, discarded, gitCalls };
}

/** A locked network without the gateway: its name and env, always ready. */
export const LOCKED: LockedSandboxNetwork = {
  name: "sf-sandbox",
  env: { HTTPS_PROXY: "http://sf-gateway:8080" },
  agentEnv: { FACTORY_GATEWAY_TOKEN: "sf-gateway-placeholder" },
  brainMcpUrl: "http://sf-gateway:8080/brain-mcp",
  mcpUrl: (name) => `http://sf-gateway:8080/mcp/${name}`,
  reservedNames: new Set(["HTTPS_PROXY", "FACTORY_GATEWAY_TOKEN"]),
  ready: async () => {},
  holdsCredential: () => false,
  admit: () => ({ agentEnv: {}, release: () => {} }),
  admitSecondVendor: () => undefined,
};
