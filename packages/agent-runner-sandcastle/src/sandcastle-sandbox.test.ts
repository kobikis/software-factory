import { describe, expect, it } from "vitest";
import type { AgentStreamEvent, RunOptions, RunResult } from "@ai-hero/sandcastle";
import { docker, type DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { sandcastleSandbox } from "./index.ts";
import type { AgentStreamEvent as RunnerStreamEvent, SandboxInvocation } from "./sandbox.ts";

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

  it("puts the Run's secrets into the agent's environment at run time, not into the image or the repo", async () => {
    const { run, calls } = fakeRun();
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      imageName: "sandcastle:example-app",
      agentEnv: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-token" },
    });

    await sandbox.invoke(invocation({ env: { DATABASE_URL: "postgres://dev", CLAUDE_CODE_OAUTH_TOKEN: "from-recipe" } }));

    // The factory's own token wins over a Run Recipe secret of the same name.
    expect(calls[0]!.agent.env).toEqual({ DATABASE_URL: "postgres://dev", CLAUDE_CODE_OAUTH_TOKEN: "oauth-token" });
    expect(calls[0]!.sandbox.env ?? {}).toEqual({});
    expect(JSON.stringify(calls[0]!.sandbox)).not.toContain("postgres://dev");
  });

  it("mounts a Run's evidence folder into the sandbox and names it EVIDENCE_DIR for the agent", async () => {
    const { run, calls } = fakeRun();
    const dockers: DockerOptions[] = [];
    const sandbox = sandcastleSandbox({
      repoDir: async () => "/repo",
      run,
      imageName: "sandcastle:example-app",
      docker: (options) => {
        dockers.push(options);
        return docker();
      },
    });

    await sandbox.invoke(invocation({ evidenceDir: "/evidence/run-1" }));
    await sandbox.invoke(invocation());

    expect(dockers[0]).toEqual({
      imageName: "sandcastle:example-app",
      mounts: [{ hostPath: "/evidence/run-1", sandboxPath: "/home/agent/evidence" }],
    });
    expect(calls[0]!.agent.env).toEqual({ EVIDENCE_DIR: "/home/agent/evidence" });
    expect(dockers[1]).toEqual({ imageName: "sandcastle:example-app" });
    expect(calls[1]!.agent.env ?? {}).toEqual({});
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
    const sandbox = sandcastleSandbox({ repoDir: async () => "/repo", run });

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
});
