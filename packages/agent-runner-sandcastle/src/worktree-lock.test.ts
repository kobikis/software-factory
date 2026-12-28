import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunOptions, RunResult, SandboxProvider } from "@ai-hero/sandcastle";
import { cloneLocks, sandcastleSandbox, type CloneLocks } from "./index.ts";
import { SandboxStartFailed, type SandboxInvocation } from "./sandbox.ts";

const exec = promisify(execFile);
const git = async (cwd: string, args: readonly string[]) =>
  (await exec("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], { cwd })).stdout;

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await chmod(join(folder, ".git", "worktrees"), 0o755).catch(() => {});
    await rm(folder, { recursive: true, force: true });
  }
});

/** A real git repo with one commit, in a temp folder: a Target Repo's host clone. */
async function clone(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "sf-worktree-lock-")));
  folders.push(dir);
  await git(dir, ["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(dir, "README.md"), "# app\n");
  await git(dir, ["add", "README.md"]);
  await git(dir, ["commit", "--quiet", "-m", "init"]);
  return dir;
}

/** Sandcastle's Docker provider, without Docker: its sandbox "starts" and closes at once. */
const fakeDocker = (): SandboxProvider =>
  ({
    tag: "bind-mount",
    name: "docker",
    env: {},
    sandboxHomedir: "/home/agent",
    create: async () => ({
      worktreePath: "/home/agent/workspace",
      close: async () => {},
    }),
  }) as unknown as SandboxProvider;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What each fake Sandcastle run did, in order, across Runs. */
type Step = {
  readonly branch: string;
  readonly step: "prune" | "registered" | "agent" | "removed";
};

/**
 * Sandcastle 0.18.0's `run()` as far as the clone is concerned, with real git:
 * prune stale worktrees (`git worktree prune`, then delete every folder under
 * .sandcastle/worktrees that isn't a registered worktree), add the Run's
 * worktree, start the sandbox, start the agent, close the sandbox and remove
 * the worktree. Adding a worktree leaves a half-made folder that isn't
 * registered yet for a moment, which lasts until another Run prunes or
 * `halfMadeMs` passes, so another Run's prune can interleave there.
 */
function fakeSandcastle(
  options: {
    readonly halfMadeMs?: number;
    readonly holdSetup?: Promise<void>;
  } = {},
) {
  const steps: Step[] = [];
  const halfMade = new Set<string>();
  const pruned: (() => void)[] = [];
  const run = async (runOptions: RunOptions): Promise<RunResult> => {
    const cwd = runOptions.cwd!;
    const strategy = runOptions.branchStrategy as {
      branch: string;
      baseBranch?: string;
    };
    const branch = strategy.branch;
    const worktrees = join(cwd, ".sandcastle", "worktrees");
    const path = join(worktrees, branch.replaceAll("/", "-"));
    await options.holdSetup;

    // 1. pruneStale
    await git(cwd, ["worktree", "prune"]);
    const registered = new Set(
      (await git(cwd, ["worktree", "list", "--porcelain"]))
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length)),
    );
    for (const entry of existsSync(worktrees) ? await readdir(worktrees) : []) {
      if (!registered.has(join(worktrees, entry))) await rm(join(worktrees, entry), { recursive: true, force: true });
    }
    steps.push({ branch, step: "prune" });
    for (const resume of pruned.splice(0)) resume();

    // 2. git worktree add: the folder exists before git has registered it.
    await mkdir(path, { recursive: true });
    await writeFile(join(path, ".git"), "gitdir: (being made)\n");
    halfMade.add(branch);
    await Promise.race([new Promise<void>((resume) => pruned.push(resume)), delay(options.halfMadeMs ?? 50)]);
    halfMade.delete(branch);
    if (!existsSync(join(path, ".git"))) {
      throw new Error(`error: failed to delete '${join(cwd, ".git", "worktrees", path.split("/").at(-1)!)}': Permission denied`);
    }
    await rm(join(path, ".git"));
    await git(cwd, ["worktree", "add", "--quiet", "-b", branch, path, strategy.baseBranch ?? "HEAD"]);
    steps.push({ branch, step: "registered" });

    // 3. the sandbox starts on the worktree, 4. the agent starts.
    const provider = runOptions.sandbox as unknown as {
      create(options: object): Promise<{ close(): Promise<void> }>;
    };
    const handle = await provider.create({
      worktreePath: path,
      hostRepoPath: cwd,
      mounts: [],
      env: {},
    });
    runOptions.agent.buildPrintCommand({
      prompt: runOptions.prompt ?? "",
      dangerouslySkipPermissions: true,
    });
    steps.push({ branch, step: "agent" });
    await delay(5);

    // 5. the sandbox closes and the worktree goes, unless the runner removed it already (Sandcastle then finds none to check).
    await handle.close();
    if (existsSync(path)) await git(cwd, ["worktree", "remove", "--force", path]);
    steps.push({ branch, step: "removed" });
    return { iterations: [], stdout: "", commits: [], branch };
  };
  return { run, steps, halfMade };
}

function invocation(branch: string, targetRepo = "kobikis/demo-factory"): SandboxInvocation {
  return {
    targetRepo,
    image: "software-factory-sandbox",
    branch,
    model: "claude-sonnet-5-5",
    prompt: "/mattpocock-skills:code-review the work",
    appendSystemPrompt: "",
    readOnly: true,
    signal: new AbortController().signal,
    onStreamEvent: () => {},
  };
}

/** The Runs' setup windows (prune to registered) never overlap another Run's worktree changes on the same clone. */
function expectSetupsAlone(steps: readonly Step[]): void {
  for (const { branch } of steps.filter((step) => step.step === "prune")) {
    const from = steps.findIndex((step) => step.branch === branch && step.step === "prune");
    const to = steps.findIndex((step) => step.branch === branch && step.step === "registered");
    const others = steps.slice(from, to + 1).filter((step) => step.branch !== branch && step.step !== "agent");
    expect(others, `${branch}'s worktree setup`).toEqual([]);
  }
}

const reviewers = ["backend", "frontend", "devops"].map((role) => `factory/order-eedf0476/ticket-3-review-${role}-7ca43655`);

describe("one worktree setup at a time per clone", () => {
  it("lets a Run's prune delete another Run's half-made worktree when nothing serialises them (the fake reproduces the bug)", async () => {
    const dir = await clone();
    const sandcastle = fakeSandcastle({ halfMadeMs: 500 });
    const noLock: CloneLocks = { ...cloneLocks(), acquire: async () => () => {} };
    const sandbox = sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => dir,
      run: sandcastle.run,
      locks: noLock,
    });

    const first = sandbox.invoke(invocation(reviewers[0]!));
    await vi.waitFor(() => expect(sandcastle.halfMade.size).toBe(1));
    const second = sandbox.invoke(invocation(reviewers[1]!));

    await expect(first).rejects.toThrow(/Permission denied/);
    await second;
  });

  it("gives every one of three Reviewers started at the same moment on one clone its worktree", async () => {
    const dir = await clone();
    const sandcastle = fakeSandcastle();
    const sandbox = sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => dir,
      run: sandcastle.run,
      locks: cloneLocks(),
    });

    const results = await Promise.allSettled(reviewers.map((branch) => sandbox.invoke(invocation(branch))));

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect(
      sandcastle.steps
        .filter((step) => step.step === "agent")
        .map((step) => step.branch)
        .sort(),
    ).toEqual([...reviewers].sort());
    expectSetupsAlone(sandcastle.steps);
    // Worktree removal is held to the lock too.
    const removals = sandcastle.steps.filter((step) => step.step === "removed");
    expect(removals).toHaveLength(3);
    expect(await git(dir, ["worktree", "list"])).not.toContain(".sandcastle");
  });

  it("keeps Local repos' clones to the same lock", async () => {
    const dir = await clone();
    const sandcastle = fakeSandcastle();
    const sandbox = sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => dir,
      run: sandcastle.run,
      locks: cloneLocks(),
    });

    const results = await Promise.allSettled(reviewers.map((branch) => sandbox.invoke(invocation(branch, "local/demo-factory"))));

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expectSetupsAlone(sandcastle.steps);
  });

  it("doesn't make Runs on different Target Repos wait on each other's lock", async () => {
    const [first, second] = [await clone(), await clone()];
    const locks = cloneLocks();
    let openFirst!: () => void;
    const held = fakeSandcastle({
      holdSetup: new Promise<void>((open) => (openFirst = open)),
    });
    const free = fakeSandcastle();
    const blocked = sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => first,
      run: held.run,
      locks,
    }).invoke(invocation(reviewers[0]!));

    await sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => second,
      run: free.run,
      locks,
    }).invoke(invocation(reviewers[1]!));

    expect(held.steps).toEqual([]);
    openFirst();
    await blocked;
  });
});

describe("a sandbox start failure", () => {
  it("says the Run failed to start its sandbox, with git's message, and frees the clone for the next Run", async () => {
    const dir = await clone();
    const locks = cloneLocks();
    const failing = sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => dir,
      locks,
      run: async () => {
        throw new Error("error: failed to delete '/repos/.git/worktrees/x': Permission denied");
      },
    });

    const failure = await failing.invoke(invocation(reviewers[0]!)).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SandboxStartFailed);
    expect((failure as Error).message).toMatch(/sandbox failed to start/);
    expect((failure as Error).message).toContain("error: failed to delete '/repos/.git/worktrees/x': Permission denied");
    const next = fakeSandcastle();
    await sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => dir,
      run: next.run,
      locks,
    }).invoke(invocation(reviewers[1]!));
    expect(next.steps.map((step) => step.step)).toContain("agent");
  });

  it("is not what an error after the agent started is", async () => {
    const dir = await clone();
    const sandbox = sandcastleSandbox({
      docker: fakeDocker,
      repoDir: async () => dir,
      locks: cloneLocks(),
      run: async (options) => {
        options.agent.buildPrintCommand({
          prompt: options.prompt ?? "",
          dangerouslySkipPermissions: true,
        });
        throw new Error("Agent idle for 1200 seconds");
      },
    });

    const failure = await sandbox.invoke(invocation(reviewers[0]!)).catch((error: unknown) => error);

    expect(failure).not.toBeInstanceOf(SandboxStartFailed);
    expect((failure as Error).message).toBe("Agent idle for 1200 seconds");
  });
});

/**
 * Sandcastle's Docker provider on Docker Desktop, without Docker. Sandcastle
 * 0.18.0 mounts every registered worktree's git folder (`.git/worktrees/<id>`,
 * as anchors for its read-only control files) into each sandbox it starts, and
 * the host can't delete a folder a running container mounts: git's rmdir gets
 * "Permission denied". Here a sandbox that starts while other worktrees exist
 * makes `.git/worktrees` unwritable until it closes, which fails the same rmdir
 * with the same error and leaves the same empty folder.
 */
function pinningDocker(clone: string) {
  const adminDirs = join(clone, ".git", "worktrees");
  let pinning = 0;
  return (): SandboxProvider =>
    ({
      tag: "bind-mount",
      name: "docker",
      env: {},
      sandboxHomedir: "/home/agent",
      create: async (options: { readonly worktreePath: string }) => {
        const others = (await readdir(adminDirs)).filter((id) => id !== basename(options.worktreePath));
        if (others.length > 0 && pinning++ === 0) await chmod(adminDirs, 0o555);
        return {
          worktreePath: "/home/agent/workspace",
          close: async () => {
            if (others.length > 0 && --pinning === 0) await chmod(adminDirs, 0o755);
          },
        };
      },
    }) as unknown as SandboxProvider;
}

/**
 * Sandcastle 0.18.0's `run()` with real git, whose agents work until the test
 * lets each one finish. After the sandbox closes it tidies up as Sandcastle's
 * `cleanupWorktree` does: it keeps a worktree it can't check or that has
 * uncommitted changes, removes a clean one, and fails the whole run when git
 * can't, so the Run's result is lost.
 */
function sandcastleWithAgentsAtWork() {
  const working = new Set<string>();
  const finishers = new Map<string, () => void>();
  const run = async (runOptions: RunOptions): Promise<RunResult> => {
    const cwd = runOptions.cwd!;
    const { branch, baseBranch } = runOptions.branchStrategy as { branch: string; baseBranch?: string };
    const path = join(cwd, ".sandcastle", "worktrees", branch.replaceAll("/", "-"));
    await git(cwd, ["worktree", "add", "--quiet", "-b", branch, path, baseBranch ?? "HEAD"]);
    const provider = runOptions.sandbox as unknown as { create(options: object): Promise<{ close(): Promise<void> }> };
    const handle = await provider.create({ worktreePath: path, hostRepoPath: cwd, mounts: [], env: {} });
    runOptions.agent.buildPrintCommand({ prompt: runOptions.prompt ?? "", dangerouslySkipPermissions: true });
    working.add(branch);
    await new Promise<void>((finish) => finishers.set(branch, finish));
    working.delete(branch);
    await handle.close();
    const result = { iterations: [{ sessionId: `session-${branch}` }], stdout: "<verdict>pass</verdict>", commits: [], branch } as unknown as RunResult;
    let status: string;
    try {
      status = await git(path, ["status", "--porcelain"]);
    } catch {
      return result;
    }
    if (status.trim() !== "") return result;
    await git(cwd, ["worktree", "remove", "--force", path]);
    return result;
  };
  return { run, working, finish: (branch: string) => finishers.get(branch)!() };
}

describe("a Run whose agent finished while a sibling's sandbox still runs on the clone", () => {
  it("succeeds with its result, its worktree gone, though git can't delete its git folder yet; a later prune does", async () => {
    const dir = await clone();
    const sandcastle = sandcastleWithAgentsAtWork();
    const sandbox = sandcastleSandbox({ docker: pinningDocker(dir), repoDir: async () => dir, run: sandcastle.run, locks: cloneLocks() });
    const [backend, devops] = [reviewers[0]!, reviewers[2]!];

    const backendRun = sandbox.invoke(invocation(backend));
    await vi.waitFor(() => expect(sandcastle.working).toContain(backend));
    // Started after the backend Reviewer's worktree was made, so its sandbox mounts that worktree's git folder.
    const devopsRun = sandbox.invoke(invocation(devops));
    await vi.waitFor(() => expect(sandcastle.working).toContain(devops));
    sandcastle.finish(backend);

    await expect(backendRun).resolves.toMatchObject({ branch: backend, sessionId: `session-${backend}` });
    expect(existsSync(join(dir, ".sandcastle", "worktrees", backend.replaceAll("/", "-")))).toBe(false);
    expect(await git(dir, ["worktree", "list"])).not.toContain(backend.replaceAll("/", "-"));

    sandcastle.finish(devops);
    await devopsRun;
    await git(dir, ["worktree", "prune"]);
    expect(await readdir(join(dir, ".git", "worktrees")).catch(() => [])).toEqual([]);
  });
});

describe("a Run's worktree while its sandbox runs", () => {
  it("survives a `git worktree prune` from another sandbox, where its folder doesn't exist, and is gone once the Run ends", async () => {
    const dir = await clone();
    const sandcastle = sandcastleWithAgentsAtWork();
    const sandbox = sandcastleSandbox({ docker: () => fakeDocker(), repoDir: async () => dir, run: sandcastle.run, locks: cloneLocks() });
    const branch = reviewers[0]!;
    const run = sandbox.invoke(invocation(branch));
    await vi.waitFor(() => expect(sandcastle.working).toContain(branch));
    const worktree = join(dir, ".sandcastle", "worktrees", branch.replaceAll("/", "-"));

    // A sandbox shares the clone's .git, but not the other worktrees' folders.
    await rename(worktree, `${worktree}-elsewhere`);
    await git(dir, ["worktree", "prune"]);
    await rename(`${worktree}-elsewhere`, worktree);

    expect(await git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(`${branch}\n`);
    sandcastle.finish(branch);
    await run;
    expect(existsSync(worktree)).toBe(false);
    expect(await readdir(join(dir, ".git", "worktrees")).catch(() => [])).toEqual([]);
  });

  it("isn't left locked when its sandbox fails to start", async () => {
    const dir = await clone();
    const sandcastle = sandcastleWithAgentsAtWork();
    const failing = { ...fakeDocker(), create: async () => Promise.reject(new Error("no such image")) } as unknown as SandboxProvider;
    const sandbox = sandcastleSandbox({ docker: () => failing, repoDir: async () => dir, run: sandcastle.run, locks: cloneLocks() });

    await expect(sandbox.invoke(invocation(reviewers[0]!))).rejects.toThrow(SandboxStartFailed);

    expect(await git(dir, ["worktree", "list", "--porcelain"])).not.toContain("locked");
  });
});
