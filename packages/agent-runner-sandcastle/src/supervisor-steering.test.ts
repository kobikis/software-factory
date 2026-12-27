import { describe, expect, it, vi } from "vitest";
import type { RunEvent, RunRequest } from "@software-factory/foreman";
import { SandcastleAgentRunner } from "./index.ts";
import { SessionLost } from "./sandbox.ts";
import { inspectBranch } from "./sandcastle-sandbox.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const TICKET_REQUEST: RunRequest = {
  role: "backend",
  prompt: "/mattpocock-skills:tdd Implement Ticket #34: Theme tokens",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
  ticketId: "34",
  baseBranch: "factory/order-0c9e4f7a/integration",
};

function harness() {
  const sandbox = new ScriptedSandbox();
  const runner = new SandcastleAgentRunner({ sandbox });
  const events: RunEvent[] = [];
  const onEvent = async (event: RunEvent) => {
    events.push(event);
  };
  async function reported<T extends RunEvent["type"]>(type: T): Promise<Extract<RunEvent, { type: T }>> {
    return vi.waitFor(() => {
      const found = events.findLast((event) => event.type === type);
      if (!found) throw new Error(`no ${type} yet`);
      return found as Extract<RunEvent, { type: T }>;
    });
  }
  return { sandbox, runner, events, onEvent, reported };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("the Supervisor's interruptions", () => {
  it("steers: aborts the turn at work and resumes the same session with the guidance, reporting no outcome", async () => {
    const { sandbox, runner, onEvent, events, reported } = harness();
    const { runId } = await runner.startRun(TICKET_REQUEST, onEvent);
    const first = await sandbox.next();
    first.stream(line.init("session-7"), line.text("Rewriting the build system."));

    await runner.steerRun(runId, "Return to the Ticket.");

    expect(first.invocation.signal.aborted).toBe(true);
    first.crash(new Error("The agent process was killed"));
    const second = await sandbox.next();
    expect(second.invocation).toMatchObject({ prompt: "Return to the Ticket.", resumeSession: "session-7", branch: first.invocation.branch });
    await settle();
    expect(events.map((event) => event.type)).toEqual(["RunProgressed"]);

    second.stream(line.init("session-7"), line.result({ text: "Tokens added.\n<promise>COMPLETE</promise>", sessionId: "session-7" })).exit();
    expect(await reported("RunFinished")).toMatchObject({ runId, summary: "Tokens added." });
  });

  it("holds: aborts the turn and keeps the session waiting, so the owner's answer resumes it", async () => {
    const { sandbox, runner, onEvent, events } = harness();
    const { runId } = await runner.startRun(TICKET_REQUEST, onEvent);
    const first = await sandbox.next();
    first.stream(line.init("session-8"));

    await runner.holdRun(runId);
    first.crash(new Error("killed"));
    await settle();
    expect(events).toEqual([]);

    await runner.resumeRun(runId, "Use the brand palette.");
    expect((await sandbox.next()).invocation).toMatchObject({ prompt: "Use the brand palette.", resumeSession: "session-8" });
  });

  it("holds for an MCP Ask call: the Run waits even if the agent's turn ends saying it's done, and the owner's decision resumes the same session", async () => {
    const { sandbox, runner, onEvent, events } = harness();
    const { runId } = await runner.startRun({ ...TICKET_REQUEST, mcpConnections: ["notes"] }, onEvent);
    const first = await sandbox.next();
    first.stream(line.init("session-9"));

    await runner.holdRun(runId);
    first.stream(line.result({ text: "Done.\n<promise>COMPLETE</promise>", sessionId: "session-9" })).exit();
    await settle();
    expect(events.filter((event) => event.type !== "RunCostUpdated")).toEqual([]);

    await runner.resumeRun(runId, "The owner approved your call to create_note on the MCP connection notes.");
    expect((await sandbox.next()).invocation).toMatchObject({ resumeSession: "session-9" });
  });

  it("tells a Run with MCP connections that a call waiting for the owner's approval ends its turn; others hear nothing of it", async () => {
    const { sandbox, runner, onEvent } = harness();
    await runner.startRun({ ...TICKET_REQUEST, mcpConnections: ["notes"] }, onEvent);
    await runner.startRun(TICKET_REQUEST, onEvent);

    expect((await sandbox.next()).invocation.appendSystemPrompt).toContain("An MCP call that waits for the owner's approval ends your turn");
    expect((await sandbox.next()).invocation.appendSystemPrompt).not.toContain("MCP call");
  });

  it("fails the Run if the interrupted turn's session wasn't captured", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(TICKET_REQUEST, onEvent);
    const first = await sandbox.next();
    await runner.steerRun(runId, "Back on track.");
    first.crash(new Error("killed"));
    expect((await reported("RunFailed")).reason).toMatch(/session was not captured/);
  });

  it("asks the sandbox to keep the session of a turn it interrupted, not of one that was stopped", async () => {
    const { sandbox, runner, onEvent } = harness();
    const held = await runner.startRun(TICKET_REQUEST, onEvent);
    const first = await sandbox.next();
    const stopped = await runner.startRun(TICKET_REQUEST, onEvent);
    const second = await sandbox.next();
    expect(first.invocation.keepSession!()).toBe(false);

    await runner.holdRun(held.runId);
    await runner.stopRun(stopped.runId);

    expect(first.invocation.keepSession!()).toBe(true);
    expect(second.invocation.keepSession!()).toBe(false);
  });

  it("goes on in a new session when the held one was lost, with its task, the last it said and the owner's answer", async () => {
    const { sandbox, runner, onEvent, events, reported } = harness();
    const { runId } = await runner.startRun({ ...TICKET_REQUEST, mergeAtStart: "factory/order-0c9e4f7a/integration" }, onEvent);
    const first = await sandbox.next();
    expect(first.invocation.mergeAtStart).toBeDefined();
    first.stream(line.init("session-8"), line.text("Which palette is the brand's?"));
    await runner.holdRun(runId);
    first.crash(new Error("killed"));
    await settle();

    await runner.resumeRun(runId, "Use the one in brand.css.");
    (await sandbox.next()).crash(new SessionLost("Claude Code's session session-8 isn't on the host."));

    const { invocation, ...again } = await sandbox.next().then((turn) => ({ invocation: turn.invocation, turn }));
    expect(invocation.resumeSession).toBeUndefined();
    expect(invocation.branch).toBe(first.invocation.branch);
    // The merge it started with is done, or in progress in the checkout.
    expect(invocation.mergeAtStart).toBeUndefined();
    expect(invocation.prompt.startsWith(TICKET_REQUEST.prompt)).toBe(true);
    expect(invocation.prompt).toContain("Which palette is the brand's?");
    expect(invocation.prompt.endsWith("Use the one in brand.css.")).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ type: "RunProgressed", activity: { kind: "text", text: expect.stringContaining("session was lost") } }));

    again.turn.stream(line.init("session-9"), line.result({ text: "Tokens added.\n<promise>COMPLETE</promise>", sessionId: "session-9" })).exit();
    expect(await reported("RunFinished")).toMatchObject({ runId, summary: "Tokens added." });
  });

  it("refuses to interrupt a Run that isn't working", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(TICKET_REQUEST, onEvent);
    (await sandbox.next()).stream(line.init("s"), line.result({ text: "Which palette?" })).exit();
    await reported("RunAsked");
    await expect(runner.steerRun(runId, "x")).rejects.toThrow(/not working/);
    await expect(runner.holdRun(runId)).rejects.toThrow(/not working/);
  });
});

describe("a Run's work in progress", () => {
  it("says that the agent is done, with only the finish check at work, until the agent goes on", async () => {
    const { sandbox, runner, onEvent } = harness();
    const { runId } = await runner.startRun(TICKET_REQUEST, onEvent);
    const turn = await sandbox.next();
    const finishing = async () => (await runner.workInProgress(runId)).finishing;
    turn.stream(line.init("s"), line.text("Writing the tokens."));
    expect(await finishing()).toBeUndefined();

    turn.stream(line.text("Tokens added.\n<promise>COMPLETE</promise>"));
    expect(await finishing()).toBe(true);

    // The finish check failed and sent it back to work.
    turn.stream(line.text("One test fails; fixing it."));
    expect(await finishing()).toBeUndefined();
  });

  it("reports its branch's changes, its output tail and its latest test output", async () => {
    const { sandbox, runner, onEvent } = harness();
    const { runId } = await runner.startRun(TICKET_REQUEST, onEvent);
    const turn = await sandbox.next();
    sandbox.branchWork.set(turn.invocation.branch, { changedFiles: ["src/theme.ts"], diff: "+export const dark = {};" });
    turn.stream(
      line.init("s"),
      line.text("Running the tests."),
      { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npx vitest run" } }] }, parent_tool_use_id: null },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Tests  1 failed | 4 passed" }] } },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "ls" } }] }, parent_tool_use_id: null },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "src" }] }] } },
    );

    const work = await runner.workInProgress(runId);

    expect(sandbox.inspections).toEqual([{ targetRepo: "kobikis/example-app", branch: turn.invocation.branch, baseBranch: TICKET_REQUEST.baseBranch }]);
    expect(work).toEqual({
      changedFiles: ["src/theme.ts"],
      diff: "+export const dark = {};",
      testOutput: "Tests  1 failed | 4 passed",
      outputTail: ["Running the tests.", "$ Bash npx vitest run", "Tests  1 failed | 4 passed", "$ Bash ls", "src"].join("\n"),
    });
  });

  it("reads uncommitted work in the branch's worktree, and only commits without one", async () => {
    const calls: { cwd: string; args: readonly string[] }[] = [];
    const git = (worktrees: string) => async (cwd: string, args: readonly string[]) => {
      calls.push({ cwd, args });
      if (args[0] === "worktree") return worktrees;
      if (args[0] === "ls-files") return "new.ts\n";
      if (args.includes("--name-only")) return "src/a.ts\n";
      return "+a";
    };
    const work = { branch: "factory/order-1/ticket-2", baseBranch: "factory/order-1/integration" };
    const listed = "worktree /clone\nHEAD abc\nbranch refs/heads/main\n\nworktree /clone/.sandcastle/worktrees/t2\nHEAD def\nbranch refs/heads/factory/order-1/ticket-2\n";

    expect(await inspectBranch(git(listed), "/clone", work)).toEqual({ changedFiles: ["src/a.ts", "new.ts"], diff: "+a" });
    expect(calls.filter((call) => call.args[0] === "diff").map((call) => [call.cwd, call.args.at(-1)])).toEqual([
      ["/clone/.sandcastle/worktrees/t2", "factory/order-1/integration"],
      ["/clone/.sandcastle/worktrees/t2", "factory/order-1/integration"],
    ]);

    calls.length = 0;
    expect(await inspectBranch(git("worktree /clone\nHEAD abc\nbranch refs/heads/main\n"), "/clone", work)).toEqual({
      changedFiles: ["src/a.ts"],
      diff: "+a",
    });
    expect(calls.find((call) => call.args[0] === "diff")).toMatchObject({ cwd: "/clone", args: ["diff", "--name-only", "factory/order-1/integration...factory/order-1/ticket-2"] });
  });
});
