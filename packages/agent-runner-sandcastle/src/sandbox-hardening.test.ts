import { describe, expect, it } from "vitest";
import type { CreateSandboxOptions, RunOptions, RunResult, Sandbox as SandcastleSandboxHandle, SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { cpusForSandbox } from "./sandbox-hardening.ts";
import { sandcastleSandbox, type SandcastleSandboxOptions } from "./index.ts";
import type { SandboxCommand, SandboxInvocation } from "./sandbox.ts";

/** The owner's home in these tests; nothing under it but the factory's own folders may reach a sandbox. */
const HOME = "/Users/owner";
const CLONE = `${HOME}/.local/share/software-factory/repos/kobikis/example-app`;

/** The `docker run` flags every sandbox gets, with the default limits, for an owner whose uid:gid is 501:20. */
const HARDENED = {
  capDrop: ["ALL"],
  pidsLimit: 2048,
  memory: "6g",
  cpus: 2,
  containerUid: 501,
  containerGid: 20,
} satisfies DockerOptions;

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
  targetRepo: "local/tools/offline",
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

/** What Sandcastle 0.18.0 bind-mounts itself for a sandbox on a branch of the clone at `cwd`: the worktree and the clone's git folder. */
function sandcastleMounts(cwd: string, branch: string): Mount[] {
  return [
    { hostPath: `${cwd}/.sandcastle/worktrees/${branch.replaceAll("/", "-")}`, sandboxPath: "/home/agent/workspace" },
    { hostPath: `${cwd}/.git`, sandboxPath: `${cwd}/.git` },
    { hostPath: `${cwd}/.git/config`, sandboxPath: `${cwd}/.git/config`, readonly: true },
  ];
}

/**
 * A sandbox whose Sandcastle and Docker are recorded instead of started. The
 * recorded Sandcastle starts each sandbox the way the real one does, through
 * the provider's `create` with its own mounts, and `mounted` lists every host
 * path that reached a `docker run`: Sandcastle's mounts and the provider's.
 */
function recorded(options: Partial<SandcastleSandboxOptions> = {}) {
  const dockers: DockerOptions[] = [];
  const runs: RunOptions[] = [];
  const created: CreateSandboxOptions[] = [];
  const execs: string[] = [];
  const mounted: Mount[][] = [];
  /** Sandcastle's Docker provider, whose `create` records the whole mount list instead of running `docker run`. */
  const fakeDocker = (dockerOptions: DockerOptions): SandboxProvider => {
    dockers.push(dockerOptions);
    const provider = {
      ...docker(),
      async create(createOptions: { mounts: Mount[] }) {
        mounted.push([...createOptions.mounts, ...(dockerOptions.mounts ?? [])]);
        return { worktreePath: "/home/agent/workspace", close: async () => {} };
      },
    };
    return provider as unknown as SandboxProvider;
  };
  /** Starts the sandbox as Sandcastle does: `create` on the provider, with Sandcastle's own mounts. */
  const start = async (provider: SandboxProvider, cwd: string, branch: string) => {
    const handle = await (provider as unknown as { create(o: unknown): Promise<{ close(): Promise<void> }> }).create({
      worktreePath: `${cwd}/.sandcastle/worktrees/${branch.replaceAll("/", "-")}`,
      hostRepoPath: cwd,
      mounts: sandcastleMounts(cwd, branch),
      env: {},
    });
    await handle.close();
  };
  const sandbox = sandcastleSandbox({
    repoDir: async () => CLONE,
    agentUser: { uid: 501, gid: 20 },
    home: HOME,
    docker: fakeDocker,
    run: async (runOptions): Promise<RunResult> => {
      runs.push(runOptions);
      if (runOptions.branchStrategy?.type !== "branch") throw new Error("every Run is on a named branch");
      await start(runOptions.sandbox, runOptions.cwd!, runOptions.branchStrategy.branch);
      return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
    },
    createSandbox: async (createOptions) => {
      created.push(createOptions);
      await start(createOptions.sandbox as SandboxProvider, createOptions.cwd!, createOptions.branch);
      return {
        exec: async (command: string) => (execs.push(command), { exitCode: 0, stdout: "ok", stderr: "" }),
        close: async () => ({}),
      } as unknown as SandcastleSandboxHandle;
    },
    discardBranch: async () => {},
    ...options,
  });
  const agentCommand = (index = 0) => runs[index]!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true }).command;
  return { sandbox, dockers, runs, created, execs, mounted, agentCommand };
}

/** Host paths that must never reach a sandbox, nor any folder that holds them. */
const FORBIDDEN = [
  HOME,
  `${HOME}/.ssh`,
  `${HOME}/.aws`,
  `${HOME}/.config/gcloud`,
  `${HOME}/.azure`,
  `${HOME}/.kube`,
  `${HOME}/.docker`,
  `${HOME}/.gnupg`,
  `${HOME}/.config/gh`,
  `${HOME}/.config/software-factory`,
  `${HOME}/.claude`,
  `${HOME}/Library/Keychains`,
  "/var/run/docker.sock",
  "/run/docker.sock",
];

/** `mount` exposes `forbidden`: it is the same path, inside it, or a folder above it. */
function exposes(mount: string, forbidden: string): boolean {
  // The factory's own folders (clones, evidence) live in the home folder, so only the home folder itself and above are off limits.
  const inside = forbidden !== HOME && mount.startsWith(`${forbidden}/`);
  return mount === forbidden || inside || forbidden.startsWith(`${mount}/`);
}

describe("no sandbox mounts the owner's home, credentials or the Docker socket", () => {
  it("on every kind of sandbox: Implementer, Reviewer, Verifier, Onboarding and `local tests`", async () => {
    const { sandbox, mounted } = recorded({ agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-token" } });

    await sandbox.invoke(invocation({ finishCheck: { command: "npm test", timeoutSeconds: 600 }, env: { DATABASE_URL: "postgres://dev" } }));
    await sandbox.invoke(invocation({ readOnly: true }));
    await sandbox.invoke(invocation({ evidenceDir: `${HOME}/.local/share/software-factory/evidence/run-1` }));
    await sandbox.invoke(invocation({ branch: "factory/onboarding/kobikis-example-app" }));
    await sandbox.runCommand!(COMMAND);

    expect(mounted).toHaveLength(5);
    for (const mounts of mounted) {
      expect(mounts.length).toBeGreaterThan(0);
      for (const { hostPath } of mounts) {
        for (const forbidden of FORBIDDEN) expect(exposes(hostPath, forbidden), `${hostPath} exposes ${forbidden}`).toBe(false);
      }
    }
  });

  it.each([HOME, `${HOME}/.ssh/keys`, `${HOME}/.config`, `${HOME}/.aws`, "/Users", "/", "/var/run", "/run/docker.sock"])(
    "refuses a Run that would mount %s, without a retry",
    async (hostPath) => {
      const { sandbox, mounted, runs } = recorded();

      await expect(sandbox.invoke(invocation({ evidenceDir: hostPath }))).rejects.toMatchObject({
        name: "SandboxRefused",
        message: expect.stringContaining(hostPath),
      });
      expect([mounted, runs]).toEqual([[], []]);
    },
  );

  it("refuses a sandbox on a clone where Sandcastle's own mounts would expose credentials", async () => {
    const { sandbox, mounted } = recorded({ repoDir: async () => `${HOME}/.docker/repos/example-app` });

    await expect(sandbox.invoke(invocation())).rejects.toMatchObject({ name: "SandboxRefused", message: expect.stringContaining(".docker") });
    await expect(sandbox.runCommand!(COMMAND)).rejects.toMatchObject({ name: "SandboxRefused" });
    expect(mounted).toEqual([]);
  });
});

describe("every sandbox the runner starts is hardened", () => {
  // Implementer, Reviewer (read-only), Verifier (evidence mounted), Onboarding and PM Runs all start through invoke().
  const RUNS: Record<string, Partial<SandboxInvocation>> = {
    implementer: { finishCheck: { command: "npm test", timeoutSeconds: 600 }, env: { DATABASE_URL: "postgres://dev" } },
    reviewer: { readOnly: true },
    verifier: { evidenceDir: `${HOME}/.local/share/software-factory/evidence/run-1`, env: { API_KEY: "dev-key" } },
    onboarding: { branch: "factory/onboarding/kobikis-example-app" },
  };

  it.each(Object.entries(RUNS))("drops every capability, limits processes, memory and CPUs, and runs as the owner's non-root uid: %s Run", async (_, overrides) => {
    const { sandbox, dockers } = recorded();

    await sandbox.invoke(invocation(overrides));

    expect(dockers).toHaveLength(1);
    expect(dockers[0]).toMatchObject({ imageName: "software-factory-sandbox", ...HARDENED });
  });

  it("hardens the `local tests` sandbox the same way", async () => {
    const { sandbox, dockers } = recorded();

    await sandbox.runCommand!(COMMAND);

    expect(dockers).toEqual([{ imageName: "software-factory-sandbox", ...HARDENED }]);
  });

  it("uses the limits it is given", async () => {
    const { sandbox, dockers } = recorded({ limits: { pidsLimit: 512, memory: "12g", cpus: 3.5 } });

    await sandbox.invoke(invocation());
    await sandbox.runCommand!(COMMAND);

    for (const options of dockers) expect(options).toMatchObject({ pidsLimit: 512, memory: "12g", cpus: 3.5 });
  });

  it("without a CPU limit from the owner, gives a sandbox most of the CPUs Docker says it has, asking until it says", async () => {
    const answers = [undefined, 8];
    let asked = 0;
    const { sandbox, dockers } = recorded({ dockerCpus: async () => answers[asked++] });

    await sandbox.invoke(invocation());
    await sandbox.invoke(invocation());
    await sandbox.runCommand!(COMMAND);

    expect(dockers.map((options) => options.cpus)).toEqual([2, 6, 6]);
    expect(asked).toBe(2);
  });

  it("never asks Docker when the owner set a CPU limit", async () => {
    const { sandbox, dockers } = recorded({
      limits: { pidsLimit: 512, memory: "12g", cpus: 3.5 },
      dockerCpus: () => Promise.reject(new Error("not asked")),
    });

    await sandbox.invoke(invocation());

    expect(dockers[0]!.cpus).toBe(3.5);
  });

  it.each([
    [undefined, 2],
    [Number.NaN, 2],
    [0, 2],
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 2],
    [8, 6],
    [16, 14],
  ])("of %s Docker CPUs, a sandbox may use %s: never more than there are", (docker, cpus) => {
    expect(cpusForSandbox(docker)).toBe(cpus);
  });

  it("refuses to start any sandbox as root, without a retry", async () => {
    const { sandbox, dockers, runs, created } = recorded({ agentUser: { uid: 0, gid: 0 } });

    await expect(sandbox.invoke(invocation())).rejects.toMatchObject({ name: "SandboxRefused", message: expect.stringMatching(/root/) });
    await expect(sandbox.runCommand!(COMMAND)).rejects.toMatchObject({ name: "SandboxRefused" });
    expect([dockers, runs, created]).toEqual([[], [], []]);
  });

  it("sets no_new_privs on the agent's process, so nothing it starts can gain privileges (setuid, file capabilities)", async () => {
    const { sandbox, agentCommand } = recorded();

    await sandbox.invoke(invocation());
    await sandbox.invoke(invocation({ env: { DATABASE_URL: "postgres://dev:pw@db" } }));

    expect(agentCommand(0)).toMatch(/^setpriv --no-new-privs -- claude --print /);
    // Sourcing the secrets file runs only shell builtins; its values never reach the command.
    expect(agentCommand(1)).toMatch(/^\. \/run\/factory-env\/env && setpriv --no-new-privs -- claude --print /);
    expect(agentCommand(1)).not.toContain("pw@db");
  });

  it("sets no_new_privs on the `local tests` command", async () => {
    const { sandbox, execs } = recorded();

    await sandbox.runCommand!({ ...COMMAND, command: "it's npm test" });

    expect(execs).toEqual([`setpriv --no-new-privs -- timeout --kill-after=10 600 sh -c 'it'\\''s npm test' 2>&1`]);
  });
});
