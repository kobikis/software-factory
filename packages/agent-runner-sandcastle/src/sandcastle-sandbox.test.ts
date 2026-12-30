import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentStreamEvent, CreateSandboxOptions, RunOptions, RunResult, Sandbox as SandcastleSandboxHandle, SandboxProvider } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { DEFAULT_DIFF_CHECK_RULES } from "@software-factory/foreman";
import { syncCommand } from "./sync-at-start.ts";
import { conflictMergeCommand, factorySandboxes, sandcastleSandbox, type LockedSandboxNetwork } from "./index.ts";
import type { AgentStreamEvent as RunnerStreamEvent, SandboxCommand, SandboxInvocation } from "./sandbox.ts";

/** Sandcastle's `run()`, recorded instead of starting Docker. */
function fakeRun(result: Partial<RunResult> = {}, stream: AgentStreamEvent[] = []) {
  const calls: RunOptions[] = [];
  const run = async (options: RunOptions): Promise<RunResult> => {
    calls.push(options);
    if (options.logging?.type === "file") for (const event of stream) options.logging.onAgentStreamEvent?.(event);
    return { iterations: [{ sessionId: "session-1" }], stdout: "", commits: [{ sha: "abc" }], branch: "b", ...result };
  };
  return { run, calls };
}

function invocation(overrides: Partial<SandboxInvocation> = {}): SandboxInvocation & { seen: RunnerStreamEvent[] } {
  const seen: RunnerStreamEvent[] = [];
  return {
    targetRepo: "kobikis/example-app",
    image: "sandcastle:example-app",
    branch: "factory/order-1/pm-2",
    model: "claude-opus-5-5",
    prompt: "/mattpocock-skills:grill-with-docs Add dark mode",
    appendSystemPrompt: "End with <questions>.",
    signal: new AbortController().signal,
    onStreamEvent: (event) => seen.push(event),
    seen,
    ...overrides,
  };
}

describe("sandcastleSandbox", () => {
  it("runs one Claude Code turn in Docker on the Run's named branch of the Target Repo's clone", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async (repo) => `/repos/${repo}`, run });
    const signal = new AbortController().signal;

    await sandbox.invoke(invocation({ signal }));

    expect(calls[0]).toMatchObject({
      cwd: "/repos/kobikis/example-app",
      prompt: "/mattpocock-skills:grill-with-docs Add dark mode",
      branchStrategy: { type: "branch", branch: "factory/order-1/pm-2" },
      maxIterations: 1,
      signal,
    });
    expect(calls[0]!.sandbox.name).toBe("docker");
    expect(calls[0]!.resumeSession).toBeUndefined();
  });

  it("cuts a new Run branch from the base branch it is given", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

    await sandbox.invoke(invocation({ branch: "factory/order-1/ticket-3", baseBranch: "factory/order-1/integration" }));

    expect(calls[0]!.branchStrategy).toEqual({
      type: "branch",
      branch: "factory/order-1/ticket-3",
      baseBranch: "factory/order-1/integration",
    });
  });

  it("cuts a Run's branch from the repo's default branch as its host has it now, when it is given no base", async () => {
    const { run, calls } = fakeRun();
    const asked: string[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      // By the time Sandcastle cuts the branch, the fetch is done.
      run: (options) => (asked.push("run"), run(options)),
      git: async (cwd, args) => (asked.push([cwd, ...args].join(" ")), args[0] === "symbolic-ref" ? "refs/remotes/origin/trunk\n" : ""),
    });

    await sandbox.invoke(invocation());

    expect(asked).toEqual([
      "/repo symbolic-ref --quiet refs/remotes/origin/HEAD",
      "/repo fetch --quiet --no-tags origin +refs/heads/trunk:refs/remotes/origin/trunk",
      "run",
    ]);
    expect(calls[0]!.branchStrategy).toEqual({ type: "branch", branch: "factory/order-1/pm-2", baseBranch: "refs/remotes/origin/trunk" });
  });

  it("fetches nothing for a Run given its base, a turn that goes on in its session, or a clone without a remote", async () => {
    const { run, calls } = fakeRun();
    const fetched: string[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      sessions: { existsOnHost: async () => true, captureToHost: async () => {} } as never,
      git: async (_, args) => {
        if (args[0] === "fetch") fetched.push(args.join(" "));
        if (args[0] === "symbolic-ref") throw new Error("ref refs/remotes/origin/HEAD is not a symbolic ref");
        return "";
      },
    });

    await sandbox.invoke(invocation({ baseBranch: "factory/order-1/integration" }));
    await sandbox.invoke(invocation({ resumeSession: "session-1" }));
    await sandbox.invoke(invocation());

    expect(fetched).toEqual([]);
    expect(calls.map((call) => (call.branchStrategy as { baseBranch?: string }).baseBranch)).toEqual(["factory/order-1/integration", undefined, undefined]);
  });

  it("starts no agent on old code when the default branch can't be fetched", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      git: async (_, args) => {
        if (args[0] === "fetch") throw new Error("Could not resolve host: github.com");
        return "refs/remotes/origin/main\n";
      },
    });

    await expect(sandbox.invoke(invocation())).rejects.toMatchObject({
      name: "SandboxStartFailed",
      message: "kobikis/example-app's default branch couldn't be brought up to date: Could not resolve host: github.com",
    });
    expect(calls).toEqual([]);
  });

  it("gives the agent the Run's secrets through a private file it sources, never through any process's arguments", async () => {
    const secretsRoot = mkdtempSync(join(tmpdir(), "sf-sandbox-test-"));
    const dockers: DockerOptions[] = [];
    let duringTurn: { mode: number; content: string; dirMode: number } | undefined;
    const calls: RunOptions[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-token-123" },
      secretsDir: secretsRoot,
      docker: (options) => {
        dockers.push(options);
        return docker(options);
      },
      run: async (options) => {
        calls.push(options);
        const mount = dockers[0]!.mounts!.find((m) => m.sandboxPath === "/run/factory-env")!;
        const file = join(mount.hostPath, "env");
        duringTurn = { mode: statSync(file).mode & 0o777, dirMode: statSync(mount.hostPath).mode & 0o777, content: readFileSync(file, "utf8") };
        return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
      },
    });

    await sandbox.invoke(
      invocation({ env: { DATABASE_URL: "postgres://dev:pw-456@db", CLAUDE_CODE_OAUTH_TOKEN: "from-recipe", QUOTED: "it's" } }),
    );

    const secrets = ["oauth-token-123", "pw-456", "from-recipe", "it's"];
    // What becomes argv: Sandcastle turns agent and sandbox env into `docker run -e K=V`,
    // and the print command into `docker exec ... sh -c <command>`.
    const command = calls[0]!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true }).command;
    const argvSources = JSON.stringify([calls[0]!.agent.env, calls[0]!.sandbox.env ?? {}, dockers, command]);
    for (const secret of secrets) expect(argvSources).not.toContain(secret);
    expect(command.startsWith(". /run/factory-env/env && ")).toBe(true);
    expect(dockers[0]!.mounts).toContainEqual(expect.objectContaining({ sandboxPath: "/run/factory-env", readonly: true }));

    // The file is private while the turn runs, and the factory's own token wins over a Run Recipe secret of the same name.
    expect(duringTurn!.mode).toBe(0o600);
    expect(duringTurn!.dirMode).toBe(0o700);
    expect(duringTurn!.content).toContain("export DATABASE_URL='postgres://dev:pw-456@db'");
    expect(duringTurn!.content).toContain("export CLAUDE_CODE_OAUTH_TOKEN='oauth-token-123'");
    expect(duringTurn!.content).toContain(`export QUOTED='it'\\''s'`);
    // Nothing is left on disk once the turn ends.
    expect(readdirSync(secretsRoot)).toEqual([]);
  });

  it("removes the secrets file even when the turn fails", async () => {
    const secretsRoot = mkdtempSync(join(tmpdir(), "sf-sandbox-test-"));
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      secretsDir: secretsRoot,
      run: async () => {
        throw new Error("Docker went away");
      },
    });

    await expect(sandbox.invoke(invocation({ env: { API_KEY: "prod-key" } }))).rejects.toThrow("Docker went away");
    expect(readdirSync(secretsRoot)).toEqual([]);
  });

  it("refuses a secret whose name is not a shell variable name", async () => {
    const { run } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run, secretsDir: mkdtempSync(join(tmpdir(), "sf-sandbox-test-")) });

    await expect(sandbox.invoke(invocation({ env: { "BAD; rm": "x" } }))).rejects.toThrow(/not a valid environment variable name/);
  });

  it("mounts a Run's evidence folder into the sandbox and names it EVIDENCE_DIR for the agent", async () => {
    const { run, calls } = fakeRun();
    const dockers: DockerOptions[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      docker: (options) => {
        dockers.push(options);
        return docker();
      },
    });

    await sandbox.invoke(invocation({ evidenceDir: "/evidence/run-1" }));
    await sandbox.invoke(invocation());
    // Each turn in the image its Run started in (ADR-0018), never one fixed for the whole factory.
    await sandbox.invoke(invocation({ image: "software-factory-sandbox:0123456789ab" }));

    expect(dockers[0]).toMatchObject({
      mounts: [{ hostPath: "/evidence/run-1", sandboxPath: "/home/agent/evidence" }],
    });
    expect(calls[0]!.agent.env).toEqual({ EVIDENCE_DIR: "/home/agent/evidence" });
    expect(dockers[1]).toMatchObject({ imageName: "sandcastle:example-app" });
    expect(dockers[1]!.mounts).toBeUndefined();
    expect(dockers[2]).toMatchObject({ imageName: "software-factory-sandbox:0123456789ab" });
    expect(calls[1]!.agent.env ?? {}).toEqual({});
  });

  it("mounts a Run's library plugin read-only and passes it to Claude Code as a plugin directory, and nothing for a Run without one", async () => {
    const { run, calls } = fakeRun();
    const dockers: DockerOptions[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      docker: (options) => {
        dockers.push(options);
        return docker();
      },
    });

    await sandbox.invoke(invocation({ pluginDir: "/run-skills/run-1" }));
    await sandbox.invoke(invocation());

    expect(dockers[0]!.mounts).toEqual([{ hostPath: "/run-skills/run-1", sandboxPath: "/opt/library", readonly: true }]);
    const command = (index: number) => calls[index]!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true }).command;
    expect(command(0)).toContain("'--plugin-dir' '/opt/library'");
    expect(dockers[1]!.mounts).toBeUndefined();
    expect(command(1)).not.toContain("--plugin-dir");
  });

  it("refuses to mount a library plugin folder in the owner's home folder itself", async () => {
    const { run } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run, home: "/Users/owner" });

    await expect(sandbox.invoke(invocation({ pluginDir: "/Users/owner" }))).rejects.toThrow();
  });

  it("hands the finish-check hook an Implementer's test command and time limit, and asks Claude Code for hook events", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

    await sandbox.invoke(invocation({ finishCheck: { command: "npm ci && npm test", timeoutSeconds: 720 } }));
    await sandbox.invoke(invocation());

    expect(calls[0]!.agent.env).toEqual({
      FACTORY_FINISH_CHECK_COMMAND: "npm ci && npm test",
      FACTORY_FINISH_CHECK_TIMEOUT_SECONDS: "720",
    });
    expect(calls[1]!.agent.env ?? {}).toEqual({});
    for (const call of calls) {
      expect(call.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true }).command).toContain("'--include-hook-events'");
    }
  });

  it("hands the hook the Run Recipe's failed-first test command, when it has one", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

    await sandbox.invoke(invocation({ finishCheck: { command: "uv run pytest -q", timeoutSeconds: 600, failedFirstCommand: "uv run pytest -q --last-failed" } }));

    expect(calls[0]!.agent.env).toEqual({
      FACTORY_FINISH_CHECK_COMMAND: "uv run pytest -q",
      FACTORY_FINISH_CHECK_TIMEOUT_SECONDS: "600",
      FACTORY_FINISH_CHECK_FAILED_FIRST_COMMAND: "uv run pytest -q --last-failed",
    });
  });

  it("hands the hook the Run Recipe's Lint command and its own time limit, apart from the test command", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

    await sandbox.invoke(invocation({ finishCheck: { command: "npm test", timeoutSeconds: 600, lint: { command: "npm run lint", timeoutSeconds: 120 } } }));

    expect(calls[0]!.agent.env).toEqual({
      FACTORY_FINISH_CHECK_COMMAND: "npm test",
      FACTORY_FINISH_CHECK_TIMEOUT_SECONDS: "600",
      FACTORY_FINISH_CHECK_LINT_COMMAND: "npm run lint",
      FACTORY_FINISH_CHECK_LINT_TIMEOUT_SECONDS: "120",
    });
  });

  it("hands the hook the tree an earlier pass of the Ticket passed its tests on, with its command and time", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });
    const passedTree = { tree: "3637603947", command: "uv run pytest -q", at: "2026-12-12T09:41:00.000Z" };

    await sandbox.invoke(invocation({ finishCheck: { command: "uv run pytest -q", timeoutSeconds: 600, passedTree } }));

    expect(calls[0]!.agent.env).toEqual({
      FACTORY_FINISH_CHECK_COMMAND: "uv run pytest -q",
      FACTORY_FINISH_CHECK_TIMEOUT_SECONDS: "600",
      FACTORY_FINISH_CHECK_PASSED_TREE: "3637603947",
      FACTORY_FINISH_CHECK_PASSED_COMMAND: "uv run pytest -q",
      FACTORY_FINISH_CHECK_PASSED_AT: "2026-12-12T09:41:00.000Z",
    });
  });

  it("hands the hook the Integration Branch, the Diff check's rules and the Ticket's criteria count, for its checks before the tests", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });
    const rules = { ...DEFAULT_DIFF_CHECK_RULES, maxChangeLines: 1200 };
    const implementer = { baseBranch: "factory/order-1/integration", diffCheck: rules, finishCheck: { command: "npm test", timeoutSeconds: 600 } };

    await sandbox.invoke(invocation({ ...implementer, criteriaCount: 3 }));
    await sandbox.invoke(invocation({ ...implementer, criteriaCount: 0 }));
    await sandbox.invoke(invocation({ baseBranch: "factory/order-1/integration" }));

    expect(calls[0]!.agent.env).toEqual({
      FACTORY_FINISH_CHECK_COMMAND: "npm test",
      FACTORY_FINISH_CHECK_TIMEOUT_SECONDS: "600",
      FACTORY_FINISH_CHECK_BASE_BRANCH: "factory/order-1/integration",
      FACTORY_FINISH_CHECK_DIFF_RULES: JSON.stringify(rules),
      FACTORY_FINISH_CHECK_CRITERIA: "3",
    });
    expect(calls[1]!.agent.env).not.toHaveProperty("FACTORY_FINISH_CHECK_CRITERIA");
    // A Reviewer's turn starts on the same branch, but has no Diff check: nothing for the hook.
    expect(calls[2]!.agent.env ?? {}).toEqual({});
  });

  it("forbids the agent to push or merge, so no Run can reach main", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

    await sandbox.invoke(invocation());

    const command = calls[0]!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true });
    const settings = JSON.parse(/'--settings' '([^']*)'/.exec(command.command)![1]!) as {
      permissions: { deny: string[] };
    };
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Bash(git push:*)", "Bash(gh pr merge:*)"]));
  });

  it("forbids a read-only Run to edit files or commit, on top of what every Run is forbidden", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

    await sandbox.invoke(invocation({ readOnly: true }));
    await sandbox.invoke(invocation());

    const deny = (index: number) => {
      const command = calls[index]!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true });
      return (JSON.parse(/'--settings' '([^']*)'/.exec(command.command)![1]!) as { permissions: { deny: string[] } }).permissions.deny;
    };
    expect(deny(0)).toEqual(
      expect.arrayContaining(["Bash(git push:*)", "Edit", "Write", "NotebookEdit", "Bash(git commit:*)", "Bash(git merge:*)"]),
    );
    expect(deny(1)).not.toContain("Edit");
    expect(deny(1)).not.toContain("Bash(git commit:*)");
  });

  it("builds a Claude Code command with the model, the reply protocol and the prompt on stdin", async () => {
    const { run, calls } = fakeRun();
    const sessions = { existsOnHost: async () => true, captureToHost: async () => {} };
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run, sessions });

    await sandbox.invoke(invocation({ resumeSession: "session-1" }));

    expect(calls[0]!.resumeSession).toBe("session-1");
    const command = calls[0]!.agent.buildPrintCommand({
      prompt: "/mattpocock-skills:grill-with-docs Add dark mode",
      dangerouslySkipPermissions: true,
      resumeSession: "session-1",
    });
    expect(command.command).toContain("--model 'claude-opus-5-5'");
    expect(command.command).toContain("--output-format stream-json");
    expect(command.command).toContain("--resume 'session-1'");
    expect(command.command).toContain("'--append-system-prompt' 'End with <questions>.'");
    expect(command.stdin).toBe("/mattpocock-skills:grill-with-docs Add dark mode");
  });

  it("gives Claude Code the Brain's MCP server with its bearer token, so the agent can search the Brain", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      brainMcpUrl: "http://host.docker.internal:3000/api/mcp",
      brainMcpToken: "mcp-token",
    });

    await sandbox.invoke(invocation());

    const command = calls[0]!.agent.buildPrintCommand({ prompt: "x", dangerouslySkipPermissions: true });
    const config = JSON.stringify({
      mcpServers: {
        brain: { type: "http", url: "http://host.docker.internal:3000/api/mcp", headers: { Authorization: "Bearer mcp-token" } },
      },
    });
    expect(command.command).toContain(`'--mcp-config' '${config}'`);
  });

  it("passes the turn's budget to Claude Code as --max-budget-usd", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

    await sandbox.invoke(invocation({ maxBudgetUsd: 1.25 }));

    const command = calls[0]!.agent.buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: true });
    expect(command.command).toContain("--max-budget-usd 1.25");
  });

  it("forwards every stream event and returns the captured session and commits", async () => {
    const at = { iteration: 1, timestamp: new Date() };
    const { run } = fakeRun({ commits: [{ sha: "a1" }, { sha: "b2" }], branch: "factory/order-1/pm-2" }, [
      { type: "text", message: "hi", ...at },
      { type: "toolCall", name: "Read", formattedArgs: "GLOSSARY.md", ...at },
      { type: "raw", line: '{"type":"result"}', ...at },
    ]);
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });
    const call = invocation();

    const result = await sandbox.invoke(call);

    expect(result).toEqual({ sessionId: "session-1", commits: ["a1", "b2"], branch: "factory/order-1/pm-2" });
    expect(call.seen).toEqual([
      { type: "text", message: "hi" },
      { type: "toolCall", name: "Read", formattedArgs: "GLOSSARY.md" },
      { type: "raw", line: '{"type":"result"}' },
    ]);
  });

  it("reports every file a Run with editable paths changed, from the host clone's commits", async () => {
    const { run } = fakeRun({ commits: [{ sha: "a1" }, { sha: "b2" }] });
    const asked: { cwd: string; commits: readonly string[] }[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      changedFiles: async (cwd, commits) => (asked.push({ cwd, commits }), ["infra/main.tf", "src/app.ts"]),
    });

    const result = await sandbox.invoke(invocation({ editablePaths: ["infra/**"] }));

    expect(asked).toEqual([{ cwd: "/repo", commits: ["a1", "b2"] }]);
    expect(result.changedFiles).toEqual(["infra/main.tf", "src/app.ts"]);
    expect((await sandbox.invoke(invocation())).changedFiles).toBeUndefined();
  });
});

describe("sandcastleSandbox's Sync at the start of a turn", () => {
  const sync = { command: "uv sync", timeoutSeconds: 240, inputs: ["uv.lock"] };

  it("runs in the sandbox before the agent, with time to spare past its own limit, beside a conflict pass's merge", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run, git: async () => "abc\n" });

    await sandbox.invoke(invocation({ sync }));
    await sandbox.invoke(invocation({ sync, mergeAtStart: "factory/order-1/integration" }));

    const hook = { command: syncCommand(sync), timeoutMs: 270_000 };
    expect(calls[0]!.hooks).toEqual({ sandbox: { onSandboxReady: [hook] } });
    expect(calls[1]!.hooks).toEqual({
      host: { onWorktreeReady: [{ command: conflictMergeCommand("factory/order-1/integration") }] },
      sandbox: { onSandboxReady: [hook] },
    });
  });
});

describe("sandcastleSandbox's conflict pass", () => {
  it("starts the worktree with the branch's merge in progress, before the agent starts, and only then", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run, git: async () => "abc\n" });

    await sandbox.invoke(invocation({ branch: "factory/order-1/ticket-3", mergeAtStart: "factory/order-1/integration" }));
    await sandbox.invoke(invocation({ branch: "factory/order-1/ticket-3" }));

    expect(calls[0]!.hooks).toEqual({ host: { onWorktreeReady: [{ command: conflictMergeCommand("factory/order-1/integration") }] } });
    expect(calls[1]!.hooks).toBeUndefined();
  });

  it("reports only the commits the merged branch didn't bring as the turn's", async () => {
    const { run } = fakeRun({ commits: [{ sha: "a1" }, { sha: "i9" }, { sha: "m3" }] });
    const asked: { cwd: string; args: readonly string[] }[] = [];
    const changed: (readonly string[])[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      git: async (cwd, args) => (asked.push({ cwd, args }), "m3\na1\n"),
      changedFiles: async (_cwd, commits) => (changed.push(commits), ["infra/main.tf"]),
    });

    const result = await sandbox.invoke(
      invocation({ branch: "factory/order-1/ticket-3", baseBranch: "factory/order-1/integration", mergeAtStart: "factory/order-1/integration", editablePaths: ["infra/**"] }),
    );

    expect(asked).toEqual([{ cwd: "/repo", args: ["rev-list", "refs/heads/factory/order-1/ticket-3", "--not", "refs/heads/factory/order-1/integration", "--"] }]);
    expect(result.commits).toEqual(["a1", "m3"]);
    expect(changed).toEqual([["a1", "m3"]]);
  });
});

describe("sandcastleSandbox's commands", () => {
  const COMMAND: SandboxCommand = {
    targetRepo: "local/tools/offline",
    branch: "factory/order-1/local-tests-abcd1234",
    baseBranch: "factory/order-1/integration",
    command: "npm ci && npm test",
    timeoutSeconds: 600,
    image: "sandcastle:offline",
  };

  /** Sandcastle's `createSandbox()`, recorded instead of starting Docker; its `exec` answers with `result`. */
  /** One result per exec, in order; the last repeats. */
  function fakeCreateSandbox(...results: [{ exitCode: number; stdout: string } | Error, ...{ exitCode: number; stdout: string }[]]) {
    const result = results[0];
    const created: CreateSandboxOptions[] = [];
    const execs: string[] = [];
    let closed = 0;
    const createSandbox = async (options: CreateSandboxOptions) => {
      created.push(options);
      if (result instanceof Error) throw result;
      return {
        branch: options.branch,
        worktreePath: "/repo/.sandcastle/worktrees/x",
        exec: async (command: string) => (execs.push(command), { stderr: "", ...(results[Math.min(execs.length, results.length) - 1] as { exitCode: number; stdout: string }) }),
        close: async () => (closed++, { preservedWorktreePath: "/repo/.sandcastle/worktrees/x" }),
      } as unknown as SandcastleSandboxHandle;
    };
    return { createSandbox, created, execs, closed: () => closed };
  }

  it("runs the command with a time limit in a sandbox of the repo's image, with no secrets or mounts, on the throwaway branch", async () => {
    const fake = fakeCreateSandbox({ exitCode: 0, stdout: "12 passed\n" });
    const dockers: DockerOptions[] = [];
    const discarded: unknown[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-token-123" },
      createSandbox: fake.createSandbox,
      docker: (options) => (dockers.push(options), docker(options)),
      discardBranch: async (...args) => void discarded.push(args),
    });

    const result = await sandbox.runCommand!(COMMAND);

    expect(result).toEqual({ exitCode: 0, output: "12 passed\n" });
    expect(dockers).toHaveLength(1);
    expect(dockers[0]).toMatchObject({ imageName: "sandcastle:offline" });
    expect(dockers[0]!.mounts).toBeUndefined();
    expect(fake.created[0]).toMatchObject({ cwd: "/repo", branch: COMMAND.branch, baseBranch: COMMAND.baseBranch });
    expect(fake.execs).toEqual([`setpriv --no-new-privs -- timeout --kill-after=10 600 sh -c 'npm ci && npm test' 2>&1`]);
    expect(JSON.stringify(fake.created)).not.toContain("oauth-token-123");
    expect(fake.closed()).toBe(1);
    expect(discarded).toEqual([["/repo", COMMAND.branch, "/repo/.sandcastle/worktrees/x"]]);
  });

  it("says a command killed at its time limit timed out, quoting it for the shell", async () => {
    const fake = fakeCreateSandbox({ exitCode: 124, stdout: "still going" });
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", createSandbox: fake.createSandbox, discardBranch: async () => {} });

    expect(await sandbox.runCommand!({ ...COMMAND, command: "it's slow" })).toEqual({ exitCode: 124, output: "still going", timedOut: true });
    expect(fake.execs[0]).toBe(`setpriv --no-new-privs -- timeout --kill-after=10 600 sh -c 'it'\\''s slow' 2>&1`);
  });

  it("runs the command before first, in the same sandbox with its own time limit, keeping each one's exit code and output", async () => {
    const fake = fakeCreateSandbox({ exitCode: 0, stdout: "lint clean" }, { exitCode: 1, stdout: "1 failed" });
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", createSandbox: fake.createSandbox, discardBranch: async () => {} });

    const result = await sandbox.runCommand!({ ...COMMAND, before: { command: "npm run lint", timeoutSeconds: 120 } });

    expect(result).toEqual({ before: { exitCode: 0, output: "lint clean" }, exitCode: 1, output: "1 failed" });
    expect(fake.created).toHaveLength(1);
    expect(fake.execs).toEqual([
      `setpriv --no-new-privs -- timeout --kill-after=10 120 sh -c 'npm run lint' 2>&1`,
      `setpriv --no-new-privs -- timeout --kill-after=10 600 sh -c 'npm ci && npm test' 2>&1`,
    ]);
  });

  it("stops after a command before that fails or runs past its time limit: the command doesn't run", async () => {
    const failing = fakeCreateSandbox({ exitCode: 2, stdout: "unused x" });
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", createSandbox: failing.createSandbox, discardBranch: async () => {} });
    expect(await sandbox.runCommand!({ ...COMMAND, before: { command: "npm run lint", timeoutSeconds: 120 } })).toEqual({ before: { exitCode: 2, output: "unused x" } });
    expect(failing.execs).toHaveLength(1);
    expect(failing.closed()).toBe(1);

    const slow = fakeCreateSandbox({ exitCode: 124, stdout: "still linting" });
    const slowSandbox = sandcastleSandbox({ repoDir: async () => "/repo", createSandbox: slow.createSandbox, discardBranch: async () => {} });
    expect(await slowSandbox.runCommand!({ ...COMMAND, before: { command: "npm run lint", timeoutSeconds: 120 } })).toEqual({
      before: { exitCode: 124, output: "still linting", timedOut: true },
    });
    expect(slow.execs).toHaveLength(1);
  });

  it("fails as a sandbox start failure when the sandbox can't start, and still removes the throwaway branch", async () => {
    const fake = fakeCreateSandbox(new Error("no such image"));
    const discarded: unknown[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      createSandbox: fake.createSandbox,
      discardBranch: async (...args) => void discarded.push(args),
    });

    await expect(sandbox.runCommand!(COMMAND)).rejects.toThrow(/sandbox failed to start.*no such image/);
    expect(discarded).toEqual([["/repo", COMMAND.branch, undefined]]);
  });
});

describe("sandcastleSandbox's containers, which the factory marks as its own", () => {
  /** Sandcastle's Docker provider without Docker: its sandbox gets a container name, as Sandcastle's does. */
  function namingDocker() {
    const dockers: DockerOptions[] = [];
    let count = 0;
    const provider = (options: DockerOptions): SandboxProvider => {
      dockers.push(options);
      return {
        ...docker(options),
        create: async () => ({ worktreePath: "/home/agent/workspace", sandboxId: `sandcastle-${++count}`, close: async () => {} }),
      } as unknown as SandboxProvider;
    };
    return { provider, dockers };
  }

  /** Sandcastle's `run()` as far as the container goes: starts it, calls `during`, then closes it. */
  const runStartingTheSandbox =
    (during: () => void = () => {}, before: () => void = () => {}) =>
    async (options: RunOptions): Promise<RunResult> => {
      before();
      const handle = await (options.sandbox as unknown as { create(o: unknown): Promise<{ close(): Promise<void> }> }).create({});
      during();
      await handle.close();
      return { iterations: [{ sessionId: "s" }], stdout: "", commits: [], branch: "b" };
    };

  it("marks a Run's container with the factory, its process and the Run, beside the network's env", async () => {
    const { provider, dockers } = namingDocker();
    const sandboxes = factorySandboxes({ instance: "/repos", onShutdown: () => {} });
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run: runStartingTheSandbox(), docker: provider, sandboxes });

    await sandbox.invoke(invocation({ runId: "run-42" }));

    expect(dockers[0]!.env).toEqual(sandboxes.env("run-42"));
    expect(dockers[0]!.env).toMatchObject({ SOFTWARE_FACTORY_RUN: "run-42" });
  });

  it("removes the containers of turns still at work when the factory is told to stop, and not those that closed", async () => {
    const { provider } = namingDocker();
    let stop: (() => void) | undefined;
    // Sandcastle's own shutdown hook, from the worktree it makes before the sandbox, removes sandboxes one at a time
    // and then exits: the factory's listens first.
    let listeningBeforeSandcastle = false;
    const removed: string[][] = [];
    const sandboxes = factorySandboxes({ instance: "/repos", onShutdown: (handler) => (stop = handler), dockerSync: (args) => void removed.push([...args]) });
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run: runStartingTheSandbox(
        () => stop!(),
        () => (listeningBeforeSandcastle = stop !== undefined),
      ),
      docker: provider,
      sandboxes,
    });

    await sandbox.invoke(invocation());
    stop!();

    expect(listeningBeforeSandcastle).toBe(true);
    expect(removed).toEqual([["rm", "-f", "sandcastle-1"]]);
  });

  it("stops the sandboxes an earlier factory process left, through the factory's own", async () => {
    let stopped = 0;
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      sandboxes: { ...factorySandboxes({ instance: "/repos" }), stopLeftovers: async () => void stopped++ },
    });

    await sandbox.stopLeftovers!();

    expect(stopped).toBe(1);
  });
});

describe("a Run's MCP connections with FACTORY_SANDBOX_EGRESS=open (ADR-0023)", () => {
  /** The gateway open sandboxes reach their connections through: a key per turn, for its Run, released when the turn ends. */
  function openGateway(fails = false) {
    const keys = new Map<string, string>();
    let made = 0;
    return {
      keys,
      gateway: {
        async ready() {
          if (fails) throw new Error("listen EADDRINUSE");
        },
        admit(runId: string) {
          const key = `sf-gateway-turn-open-${++made}`;
          keys.set(key, runId);
          return { key, release: () => void keys.delete(key) };
        },
        mcpUrl: (name: string) => `http://host.docker.internal:41999/mcp/${name}`,
      },
    };
  }
  const mcpServersOf = (calls: RunOptions[]) => {
    const command = calls[0]!.agent.buildPrintCommand({ prompt: "x", dangerouslySkipPermissions: true }).command;
    const quoted = /'--mcp-config' '([^']*)'/.exec(command)?.[1];
    return quoted === undefined ? undefined : (JSON.parse(quoted) as { mcpServers: Record<string, unknown> }).mcpServers;
  };

  it("still reaches them only through the gateway, with a turn's key, never a credential, released when the turn ends", async () => {
    const { run, calls } = fakeRun();
    const { gateway, keys } = openGateway();
    let heldDuringTurn: string[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run: async (options) => ((heldDuringTurn = [...keys.values()]), run(options)),
      brainMcpUrl: "http://host.docker.internal:3000/api/mcp",
      brainMcpToken: "mcp-token",
      mcpGateway: gateway,
    });

    await sandbox.invoke(invocation({ runId: "run-3", mcpConnections: ["notes"] }));

    expect(heldDuringTurn).toEqual(["run-3"]);
    expect(keys.size).toBe(0);
    expect(mcpServersOf(calls)).toEqual({
      brain: { type: "http", url: "http://host.docker.internal:3000/api/mcp", headers: { Authorization: "Bearer mcp-token" } },
      notes: { type: "http", url: "http://host.docker.internal:41999/mcp/notes", headers: { Authorization: "Bearer sf-gateway-turn-open-1" } },
    });
  });

  it("runs the turn without its connections when that gateway can't start, rather than failing the Run", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run, brainMcpUrl: "http://b/api/mcp", mcpGateway: openGateway(true).gateway });

    await sandbox.invoke(invocation({ runId: "run-3", mcpConnections: ["notes"] }));

    expect(Object.keys(mcpServersOf(calls)!)).toEqual(["brain"]);
  });
});

describe("a Run's MCP connections on the locked network (ADR-0023)", () => {
  it("releases the turn's key even when setting up the turn's connections fails", async () => {
    const { run } = fakeRun();
    let released = 0;
    const network: LockedSandboxNetwork = {
      name: "sf-sandbox",
      env: {},
      agentEnv: {},
      brainMcpUrl: "http://sf-gateway:8080/brain-mcp",
      mcpUrl: () => {
        throw new Error("the gateway has no MCP route");
      },
      reservedNames: new Set(),
      ready: async () => {},
      holdsCredential: () => false,
      admit: () => ({ agentEnv: { FACTORY_GATEWAY_TOKEN: "sf-gateway-turn-locked-1" }, release: () => void released++ }),
      admitSecondVendor: () => undefined,
    };
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run, network });

    await expect(
      sandbox.invoke(invocation({ runId: "run-3", mcpConnections: ["notes"], claude: { name: "ANTHROPIC_API_KEY", value: ["sk-", "PLANTED-TURN-CLAUDE"].join("") } })),
    ).rejects.toThrow("the gateway has no MCP route");
    expect(released).toBe(1);
  });
});
