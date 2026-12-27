import type { BindMountSandboxHandle, RunOptions, RunResult, SandboxProvider } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cloneLocks } from "./clone-locks.ts";
import type { SandboxInvocation } from "./sandbox.ts";
import { sandcastleSandbox, type SandcastleSandboxOptions } from "./sandcastle-sandbox.ts";

// Sandcastle copies Claude Code's session out of a sandbox only after a turn
// that ends by itself. An interrupted turn's is copied by the factory, before
// the sandbox closes (#325).

const WORKTREE = "/home/agent/workspace";

/** A sandbox that says, in order, what was done with it, and a store of sessions that joins in. */
function harness({ known = [], captureFails = false }: { known?: string[]; captureFails?: boolean } = {}) {
  const steps: string[] = [];
  const handle = { worktreePath: WORKTREE, close: async () => void steps.push("closed") } as unknown as BindMountSandboxHandle;
  const docker = (() => ({ name: "docker", create: async () => handle })) as unknown as NonNullable<SandcastleSandboxOptions["docker"]>;
  const captured: unknown[] = [];
  const sessions: NonNullable<SandcastleSandboxOptions["sessions"]> = {
    existsOnHost: async (cwd, id) => known.includes(`${cwd} ${id}`),
    captureToHost: async ({ hostCwd, sandboxCwd, sessionId }) => {
      steps.push("captured");
      if (captureFails) throw new Error("no such file");
      captured.push({ hostCwd, sandboxCwd, sessionId });
    },
  };
  let runs = 0;
  /** Sandcastle's run(): the agent starts a session and works until it is aborted. */
  const run = async (options: RunOptions): Promise<RunResult> => {
    runs++;
    const provider = options.sandbox as unknown as { create(options: object): Promise<{ close(): Promise<void> }> };
    const sandbox = await provider.create({ worktreePath: "/repo/.sandcastle/worktrees/b" });
    options.agent.buildPrintCommand({ prompt: options.prompt!, dangerouslySkipPermissions: true });
    const stream = options.logging?.type === "file" ? options.logging.onAgentStreamEvent : undefined;
    const init = { type: "system", subtype: "init", session_id: "session-1" };
    stream?.({ type: "raw", line: JSON.stringify(init), iteration: 1, timestamp: new Date() });
    try {
      await new Promise((_, reject) => {
        const aborted = () => reject(new Error("aborted"));
        if (options.signal!.aborted) aborted();
        else options.signal!.addEventListener("abort", aborted);
      });
    } finally {
      await sandbox.close();
    }
    throw new Error("unreachable");
  };
  const sandbox = sandcastleSandbox({ docker, sessions, run, locks: cloneLocks(), repoDir: async () => "/repo", git: async () => "" });
  return { sandbox, steps, captured, runs: () => runs };
}

function invocation(controller: AbortController, overrides: Partial<SandboxInvocation> = {}): SandboxInvocation {
  return {
    targetRepo: "kobikis/example-app",
    image: "software-factory-sandbox:0123456789ab",
    branch: "factory/order-1/ticket-3",
    model: "claude-opus-5-5",
    prompt: "Implement Ticket #3",
    appendSystemPrompt: "",
    signal: controller.signal,
    onStreamEvent: () => {},
    ...overrides,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("the session of an aborted turn", () => {
  /** Aborts the turn once its agent has started. */
  async function abortedTurn(context: ReturnType<typeof harness>, overrides: Partial<SandboxInvocation>): Promise<void> {
    const controller = new AbortController();
    const started = new Promise<void>((resolve) => {
      overrides = { ...overrides, onStreamEvent: () => resolve() };
    });
    const turn = context.sandbox.invoke(invocation(controller, overrides));
    const ended = expect(turn).rejects.toThrow();
    await started;
    controller.abort(new Error("interrupted"));
    await ended;
  }

  it("is copied to the host before the sandbox closes, when the Run goes on in it later", async () => {
    const context = harness();

    await abortedTurn(context, { keepSession: () => true });

    expect(context.steps).toEqual(["captured", "closed"]);
    expect(context.captured).toEqual([{ hostCwd: "/repo", sandboxCwd: WORKTREE, sessionId: "session-1" }]);
  });

  it("isn't copied for a Run that was stopped", async () => {
    const context = harness();

    await abortedTurn(context, { keepSession: () => false });

    expect(context.steps).toEqual(["closed"]);
  });

  it("that can't be copied still lets the sandbox close", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const context = harness({ captureFails: true });

    await abortedTurn(context, { keepSession: () => true });

    expect(context.steps).toEqual(["captured", "closed"]);
  });
});

describe("resuming a session", () => {
  it("that isn't on the host says so, before any sandbox starts", async () => {
    const context = harness({ known: ["/another-clone session-1"] });

    await expect(context.sandbox.invoke(invocation(new AbortController(), { resumeSession: "session-1" }))).rejects.toMatchObject({ name: "SessionLost" });

    expect(context.runs()).toBe(0);
  });

  it("that is on the host starts the agent on it", async () => {
    const context = harness({ known: ["/repo session-1"] });
    const controller = new AbortController();
    const turn = context.sandbox.invoke(invocation(controller, { resumeSession: "session-1", onStreamEvent: () => controller.abort() }));

    await expect(turn).rejects.toThrow("aborted");
    expect(context.runs()).toBe(1);
  });
});
