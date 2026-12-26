import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { RunOptions, RunResult, SandboxProvider } from "@ai-hero/sandcastle";
import { runBranch, type RunEvent, type RunRequest } from "@software-factory/foreman";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sandcastleSandbox, SandcastleAgentRunner } from "./index.ts";
import { SandboxGatewayDown, SandboxStartFailed, type SandboxInvocation } from "./sandbox.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const REQUEST: RunRequest = {
  role: "baseline",
  prompt: "Greet a visitor by name.",
  orderId: "benchmark-greet",
  targetRepo: "local/greet",
  image: "software-factory-benchmark:0123456789ab",
  baseBranch: "main",
  model: "claude-sonnet-5-5",
  budgetUsd: 15,
  plainSession: true,
};

/** Claude Code's first line when it loaded these plugins and MCP servers. */
const init = (loaded: { plugins?: object[]; mcp_servers?: object[] } = {}) => ({ ...line.init("s"), plugins: [], mcp_servers: [], ...loaded });

async function start(request: Partial<RunRequest> = {}) {
  const sandbox = new ScriptedSandbox();
  const runner = new SandcastleAgentRunner({ sandbox });
  const events: RunEvent[] = [];
  const { runId } = await runner.startRun({ ...REQUEST, ...request }, async (event) => void events.push(event));
  const turn = await sandbox.next();
  const ended = () => vi.waitFor(() => events.find((event): event is Extract<RunEvent, { type: "RunFinished" | "RunFailed" }> => event.type === "RunFinished" || event.type === "RunFailed") ?? Promise.reject(new Error("still going")));
  return { sandbox, runner, runId, turn, events, ended };
}

describe("a plain session", () => {
  it("gets the prompt alone: no protocol and none of a Run's extras", async () => {
    const { turn, runId } = await start();

    const { signal: _signal, onStreamEvent: _onStreamEvent, ...given } = turn.invocation;
    expect(given).toEqual({
      runId,
      targetRepo: "local/greet",
      image: "software-factory-benchmark:0123456789ab",
      branch: runBranch(REQUEST, runId),
      baseBranch: "main",
      model: "claude-sonnet-5-5",
      prompt: "Greet a visitor by name.",
      appendSystemPrompt: "",
      maxBudgetUsd: 15,
      plain: true,
    });
  });

  it.each([
    ["a question", "Should the greeting be formal?"],
    ["no words at all", ""],
    ["blocks only the factory reads", '<questions>[{"question":"Who?"}]</questions><brain-proposal>{"kind":"preference","text":"x"}</brain-proposal>'],
  ])("is finished when it ends, even with %s", async (_what, text) => {
    const { turn, ended, events, runId } = await start();

    turn.stream(init(), line.result({ text, models: { "claude-sonnet-5-5": { input: 1, output: 1, usd: 1.5 }, "claude-haiku-5-5": { input: 1, output: 1, usd: 0.1 } } })).exit();

    expect(await ended()).toMatchObject({ type: "RunFinished", branch: runBranch(REQUEST, runId) });
    expect(events.map((event) => event.type)).toEqual(["RunCostUpdated", "RunFinished"]);
    expect(events[0]).toMatchObject({ cost: { estimatedUsd: 1.6 }, models: ["claude-haiku-5-5", "claude-sonnet-5-5"] });
  });

  it("is finished when Claude Code ended well, even if tidying up after it failed", async () => {
    const { turn, ended } = await start();

    turn.stream(init(), line.result({ text: "Done." })).crash(new Error("Session capture failed"));

    expect((await ended()).type).toBe("RunFinished");
  });

  it("says in a field of its own that it reached its budget", async () => {
    const { turn, ended } = await start();

    turn.stream(init(), line.result({ text: "", subtype: "error_max_budget_usd", isError: true, totalCostUsd: 15.02 })).crash(new Error("claude-code exited with code 1"));

    expect(await ended()).toMatchObject({ type: "RunFailed", budgetReached: true });
  });

  it("says when it was cut off before Claude Code gave its Cost, and never when no session started", async () => {
    const cut = await start();
    cut.turn.stream(init(), line.text("Working.")).crash(new Error("The sandbox died"));
    expect(await cut.ended()).toEqual({ type: "RunFailed", runId: cut.runId, reason: "The sandbox died", costUnknown: true });

    for (const error of [new SandboxStartFailed("No Docker"), new SandboxGatewayDown("No gateway"), new Error("claude: not found")]) {
      const never = await start();
      never.turn.crash(error);
      expect(await never.ended()).not.toHaveProperty("costUnknown");
    }
  });

  it.each([
    ["a plugin the image carries", init({ plugins: [{ name: "mattpocock-skills", path: "/p", source: "mattpocock-skills@mattpocock" }] }), /the plugin mattpocock-skills/],
    ["an MCP server", init({ mcp_servers: [{ name: "brain", status: "connected" }] }), /the MCP server brain/],
    ["what it can't tell", line.init("s"), /didn't say which plugins/],
  ])("is stopped at once when Claude Code loaded %s, and isn't tried again", async (_what, first, reason) => {
    const { turn, ended } = await start();

    turn.stream(first);
    expect(turn.invocation.signal.aborted).toBe(true);
    turn.crash(turn.invocation.signal.reason);

    expect(await ended()).toMatchObject({ type: "RunFailed", retry: false, reason: expect.stringMatching(reason) });
  });

  it("may have the plugins Claude Code itself comes with", async () => {
    const { turn, ended } = await start();

    turn.stream(init({ plugins: [{ name: "example", path: "builtin", source: "example@builtin" }] }), line.result({ text: "Done." })).exit();

    expect((await ended()).type).toBe("RunFinished");
  });

  it("is never given what a plain session doesn't have", async () => {
    const runner = new SandcastleAgentRunner({ sandbox: new ScriptedSandbox() });
    for (const extra of [{ skills: [{} as never] }, { mcpConnections: ["notes"] }, { finishCheck: { command: "true", timeoutSeconds: 1 } }, { diffCheck: {} as never }] satisfies Partial<RunRequest>[]) {
      await expect(runner.startRun({ ...REQUEST, ...extra }, async () => {})).rejects.toThrow(/plain session/);
    }
  });
});

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], { cwd })).stdout.trim();

/**
 * A plain session in the real sandbox, with Sandcastle and Docker stood in
 * for: a real worktree of a real clone, in which `work` plays the agent.
 */
async function session(work: (worktree: string) => Promise<void>, options: { failure?: Error } = {}) {
  const clone = await realpath(await mkdtemp(join(tmpdir(), "sf-plain-session-")));
  folders.push(clone);
  await git(clone, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(clone, "README.md"), "# app\n");
  await writeFile(join(clone, ".gitignore"), "node_modules\n");
  await git(clone, "add", ".");
  await git(clone, "commit", "--quiet", "-m", "init");
  const worktree = join(clone, ".sandcastle", "worktrees", "plain");
  const commands: string[] = [];
  const run = async (options_: RunOptions): Promise<RunResult> => {
    await git(clone, "worktree", "add", "--quiet", "-b", "plain", worktree, "main");
    const provider = options_.sandbox as unknown as { create(options: object): Promise<{ close(): Promise<void> }> };
    const handle = await provider.create({ worktreePath: worktree, mounts: [] });
    commands.push(options_.agent.buildPrintCommand({ prompt: options_.prompt!, dangerouslySkipPermissions: true }).command);
    await work(worktree);
    await handle.close();
    if (options.failure !== undefined) throw options.failure;
    return { iterations: [], stdout: "", commits: [], branch: "plain" };
  };
  const sandbox = sandcastleSandbox({
    repoDir: async () => clone,
    run,
    // An older Brain address must not reach a plain session either.
    brainMcpUrl: "http://brain.example/api/mcp",
    docker: () => ({ tag: "bind-mount", name: "docker", env: {}, sandboxHomedir: "/home/agent", create: async () => ({ worktreePath: "/w", close: async () => {} }) }) as unknown as SandboxProvider,
  });
  const invocation: SandboxInvocation = {
    targetRepo: "local/greet",
    image: "software-factory-benchmark:0123456789ab",
    branch: "plain",
    baseBranch: "main",
    model: "claude-sonnet-5-5",
    prompt: "Greet a visitor by name.",
    appendSystemPrompt: "",
    plain: true,
    signal: new AbortController().signal,
    onStreamEvent: () => {},
  };
  const outcome = await sandbox.invoke(invocation).then(
    () => undefined,
    (error: unknown) => error,
  );
  const files = async () => (await git(clone, "ls-tree", "-r", "--name-only", "plain")).split("\n");
  return { clone, worktree, command: commands[0]!, outcome, files };
}

describe("a plain session in its sandbox", () => {
  it("starts Claude Code with the image's skills plugin off, no MCP server and nothing added to its system prompt", async () => {
    const { command } = await session(async () => {});

    const settings = JSON.parse(/'--settings' '([^']*)'/.exec(command)![1]!);
    expect(settings.enabledPlugins).toEqual({ "mattpocock-skills@mattpocock": false });
    expect(settings.permissions.deny).toContain("Bash(git push:*)");
    expect(command).toContain("--strict-mcp-config");
    for (const flag of ["--mcp-config", "--append-system-prompt", "--plugin-dir", "--include-hook-events"]) expect(command).not.toContain(flag);
  });

  it("turns off the plugin by the name the Base image installs it under", async () => {
    const dockerfile = await readFile(new URL("../sandbox/Dockerfile", import.meta.url), "utf8");

    expect([...dockerfile.matchAll(/claude plugin install (\S+)/g)].map((match) => match[1])).toEqual(["mattpocock-skills@mattpocock"]);
  });

  it("leaves everything it did on its branch, committed or not, ignored files aside", async () => {
    const { files, worktree } = await session(async (worktree) => {
      await writeFile(join(worktree, "committed.txt"), "1\n");
      await git(worktree, "add", "committed.txt");
      await git(worktree, "commit", "--quiet", "-m", "Some of it");
      await writeFile(join(worktree, "staged.txt"), "2\n");
      await git(worktree, "add", "staged.txt");
      await writeFile(join(worktree, "new.txt"), "3\n");
      await rm(join(worktree, "README.md"));
      await mkdir(join(worktree, "node_modules"));
      await writeFile(join(worktree, "node_modules", "x.js"), "x\n");
      // Git was killed at work with the session.
      await writeFile(join(await git(worktree, "rev-parse", "--absolute-git-dir"), "index.lock"), "");
    });

    expect(await files()).toEqual([".gitignore", "committed.txt", "new.txt", "staged.txt"]);
    expect(existsSync(worktree)).toBe(false);
  });

  it("leaves it there when the session failed too, such as at its budget", async () => {
    const failure = new Error("claude-code exited with code 1");
    const { files, outcome } = await session((worktree) => writeFile(join(worktree, "half.txt"), "1\n"), { failure });

    expect(outcome).toBe(failure);
    expect(await files()).toContain("half.txt");
  });

  it("leaves it there when the agent worked on a branch of its own", async () => {
    const { files } = await session(async (worktree) => {
      await git(worktree, "switch", "--quiet", "-c", "feat/greeting");
      await writeFile(join(worktree, "greeting.txt"), "1\n");
      await git(worktree, "add", ".");
      await git(worktree, "commit", "--quiet", "-m", "Greet");
    });

    expect(await files()).toContain("greeting.txt");
  });

  it("runs no hook of the repo's or the owner's to commit it, and makes no commit when nothing is left", async () => {
    const { clone, files } = await session(async (worktree) => {
      const hooks = join(await git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"), "hooks");
      await mkdir(hooks, { recursive: true });
      for (const hook of ["pre-commit", "commit-msg", "reference-transaction"]) await writeFile(join(hooks, hook), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      await writeFile(join(worktree, "new.txt"), "1\n");
    });
    expect(await files()).toContain("new.txt");
    expect(await git(clone, "rev-list", "--count", "main..plain")).toBe("1");

    const untouched = await session(async () => {});
    expect(await git(untouched.clone, "rev-list", "--count", "main..plain")).toBe("0");
  });

  it("keeps the work around a repo of the agent's own that git can't add", async () => {
    const { files } = await session(async (worktree) => {
      await git(worktree, "init", "--quiet", "scratch");
      await writeFile(join(worktree, "before.txt"), "1\n");
      await writeFile(join(worktree, "with.txt"), "1\n");
    });

    expect(await files()).toEqual([".gitignore", "README.md", "before.txt", "with.txt"]);
  });

  it("says so when the work couldn't be kept, which isn't the session's doing", async () => {
    const { outcome } = await session((worktree) => rm(worktree, { recursive: true, force: true }));

    expect(outcome).toMatchObject({ name: "WorkNotKept" });
  });
});
