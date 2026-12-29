import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { RunOptions, RunResult, SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import type { RunEvent, RunRequest } from "@software-factory/foreman";
import { SandcastleAgentRunner, sandcastleSandbox } from "./index.ts";
import { SandboxStartFailed, type SandboxInvocation } from "./sandbox.ts";
import { InMemoryStateStore } from "@software-factory/foreman/fakes";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";

function pmTurn(overrides: Partial<SandboxInvocation> = {}): SandboxInvocation {
  return {
    runId: "run-1",
    targetRepo: API,
    image: "software-factory-base:0123456789ab",
    branch: "factory/order-1/pm-1",
    model: "claude-opus-5-5",
    prompt: "/mattpocock-skills:grill-with-docs Export orders as CSV",
    appendSystemPrompt: "Ask the owner.",
    signal: new AbortController().signal,
    onStreamEvent: () => {},
    readOnlyRepos: [{ repo: WEB }],
    ...overrides,
  };
}

/**
 * Docker without Docker: Sandcastle's provider, recorded, and its `run()`
 * starting the turn's sandbox through it; git on the host, recorded, whose
 * `worktree add` makes the folder as git would. `failing` makes a git
 * command whose arguments start with it fail.
 */
function fakeDocker(failing?: string) {
  const dockers: DockerOptions[] = [];
  const runs: RunOptions[] = [];
  const gitCalls: [string, string[]][] = [];
  /** What the turn's sandbox saw: each read-only folder, and whether it was there. */
  const seen: [string, boolean][] = [];
  const provider = (options: DockerOptions): SandboxProvider => {
    dockers.push(options);
    return {
      ...docker(options),
      create: async () => ({ worktreePath: "/home/agent/workspace", sandboxId: "sandcastle-1", close: async () => {} }),
    } as unknown as SandboxProvider;
  };
  const run = async (options: RunOptions): Promise<RunResult> => {
    runs.push(options);
    for (const mount of dockers.at(-1)!.mounts ?? []) seen.push([mount.sandboxPath, existsSync(mount.hostPath)]);
    return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
  };
  const git = async (cwd: string, args: readonly string[]) => {
    gitCalls.push([cwd, [...args]]);
    if (failing !== undefined && args.join(" ").startsWith(failing)) throw new Error("fatal: invalid reference: refs/heads/nope");
    if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[3]!, { recursive: true });
    return args[0] === "symbolic-ref" ? "refs/remotes/origin/main\n" : "";
  };
  const root = mkdtempSync(join(tmpdir(), "sf-read-only-test-"));
  const options = { repoDir: async (repo: string) => `/repos/${repo}`, docker: provider, run, git, readOnlyReposDir: root };
  /** The git calls in the other repos' clones: the turn's own clone is brought up to date too. */
  const elsewhere = () => gitCalls.filter(([cwd]) => cwd !== `/repos/${API}`);
  return { options, dockers, runs, gitCalls, elsewhere, seen, root };
}

describe("a turn with read-only repos", () => {
  it("mounts each one read-only, checked out from its default branch as its host has it, and removes the copy after the turn", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox(fake.options);

    await sandbox.invoke(pmTurn());

    const [fetchRef, fetch, add, remove] = fake.elsewhere();
    expect(fetchRef).toEqual([`/repos/${WEB}`, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]]);
    expect(fetch).toEqual([`/repos/${WEB}`, ["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]]);
    expect(add![0]).toBe(`/repos/${WEB}`);
    expect(add![1]).toEqual(["worktree", "add", "--detach", expect.stringMatching(new RegExp(`^${fake.root}/`)), "refs/remotes/origin/main"]);
    const copy = add![1][3]!;
    expect(fake.dockers[0]!.mounts).toEqual([{ hostPath: copy, sandboxPath: `/home/agent/repos/${WEB}`, readonly: true }]);
    expect(fake.seen).toEqual([[`/home/agent/repos/${WEB}`, true]]);
    expect(remove).toEqual([`/repos/${WEB}`, ["worktree", "remove", "--force", copy]]);
    expect(fake.elsewhere()).toHaveLength(4);
    expect(readdirSync(fake.root)).toEqual([]);
  });

  it("reads a repo from the branch or the commit it names, without fetching", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox(fake.options);

    await sandbox.invoke(
      pmTurn({
        readOnlyRepos: [
          { repo: WEB, branch: "factory/order-1/integration" },
          { repo: "kobikis/turncall-auth", branch: "factory/order-1/integration", commit: "0123abc" },
        ],
      }),
    );

    const adds = fake.gitCalls.filter(([, args]) => args[1] === "add").map(([cwd, args]) => [cwd, args.at(-1)]);
    expect(adds).toEqual([
      [`/repos/${WEB}`, "refs/heads/factory/order-1/integration"],
      ["/repos/kobikis/turncall-auth", "0123abc"],
    ]);
    expect(fake.elsewhere().some(([, args]) => args[0] === "fetch")).toBe(false);
    expect(fake.dockers[0]!.mounts!.map((mount) => [mount.sandboxPath, mount.readonly])).toEqual([
      [`/home/agent/repos/${WEB}`, true],
      ["/home/agent/repos/kobikis/turncall-auth", true],
    ]);
  });

  it("fails the turn before its agent starts, naming the repo, when a copy can't be checked out", async () => {
    const fake = fakeDocker("worktree add");
    const sandbox = sandcastleSandbox(fake.options);

    const failed = sandbox.invoke(pmTurn({ readOnlyRepos: [{ repo: WEB, branch: "nope" }] }));

    await expect(failed).rejects.toThrow(SandboxStartFailed);
    await expect(failed).rejects.toThrow(`The read-only copy of ${WEB} couldn't be checked out: fatal: invalid reference: refs/heads/nope`);
    expect(fake.runs).toEqual([]);
    expect(readdirSync(fake.root)).toEqual([]);
  });

  it("mounts nothing more for a turn without any", async () => {
    const fake = fakeDocker();
    const sandbox = sandcastleSandbox(fake.options);

    const { readOnlyRepos: _, ...alone } = pmTurn();
    await sandbox.invoke(alone);

    expect(fake.elsewhere()).toEqual([]);
    expect(fake.dockers[0]!.mounts).toBeUndefined();
  });
});

describe("SandcastleAgentRunner with read-only repos", () => {
  it("hands the sandbox the Run's read-only repos on every turn", async () => {
    const sandbox = new ScriptedSandbox();
    const runner = new SandcastleAgentRunner({ sandbox });
    const request: RunRequest = {
      role: "pm",
      prompt: "/mattpocock-skills:grill-with-docs Export orders as CSV",
      orderId: "0c9e4f7a-1111-2222-3333-444455556666",
      targetRepo: API,
      image: "software-factory-base:0123456789ab",
      readOnlyRepos: [{ repo: WEB }],
    };

    await runner.startRun(request, async (_event: RunEvent) => {});

    expect((await sandbox.next()).invocation.readOnlyRepos).toEqual([{ repo: WEB }]);
  });

  it("reads an Implementer's pinned copy at the same commit on a resumed turn, after a restart of the factory too", async () => {
    const store = new InMemoryStateStore();
    const sandbox = new ScriptedSandbox();
    const pinned = [{ repo: API, branch: "factory/order-0c9e4f7a/integration", commit: "4b825dc642cb" }];
    const request: RunRequest = {
      role: "frontend",
      prompt: "/mattpocock-skills:tdd Implement Ticket kobikis/turncall-builder-web#1: Export button",
      orderId: "0c9e4f7a-1111-2222-3333-444455556666",
      ticketId: `${WEB}#1`,
      targetRepo: WEB,
      image: "software-factory-sandbox:0123456789ab",
      baseBranch: "factory/order-0c9e4f7a/integration",
      readOnlyRepos: pinned,
    };
    const { runId } = await new SandcastleAgentRunner({ sandbox, store }).startRun(request, async () => {});
    const first = await sandbox.next();
    expect(first.invocation).toMatchObject({ targetRepo: WEB, readOnlyRepos: pinned });
    first.stream(line.init("session-1"), line.result({ text: "Which columns?", sessionId: "session-1" })).exit();
    await vi.waitFor(() => expect(store.text).toContain("session-1"));

    const sandboxAfter = new ScriptedSandbox();
    const restarted = new SandcastleAgentRunner({ sandbox: sandboxAfter, store });
    expect(await restarted.reattach(runId, async () => {})).toBe("waiting");
    await restarted.resumeRun(runId, "Id and total.");

    expect((await sandboxAfter.next()).invocation.readOnlyRepos).toEqual(pinned);
  });
});
