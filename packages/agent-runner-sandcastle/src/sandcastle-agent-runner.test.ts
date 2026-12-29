import { describe, expect, it, vi } from "vitest";
import type { RunEvent, RunRequest } from "@software-factory/foreman";
import { SandcastleAgentRunner } from "./index.ts";
import { SandboxGatewayDown, SandboxStartFailed } from "./sandbox.ts";
import { line, ScriptedSandbox } from "./scripted-sandbox.ts";

const PM_REQUEST: RunRequest = {
  role: "pm",
  prompt: "/mattpocock-skills:grill-with-docs Add a dark mode toggle",
  orderId: "0c9e4f7a-1111-2222-3333-444455556666",
  targetRepo: "kobikis/example-app",
  image: "software-factory-sandbox:0123456789ab",
};

function harness() {
  const sandbox = new ScriptedSandbox();
  const runner = new SandcastleAgentRunner({ sandbox });
  const events: RunEvent[] = [];
  const onEvent = async (event: RunEvent) => {
    events.push(event);
  };
  /** Waits until the Run has reported an event of this type, and returns the latest one. */
  async function reported<T extends RunEvent["type"]>(type: T): Promise<Extract<RunEvent, { type: T }>> {
    return vi.waitFor(() => {
      const found = events.findLast((event) => event.type === type);
      if (!found) throw new Error(`no ${type} yet`);
      return found as Extract<RunEvent, { type: T }>;
    });
  }
  return { sandbox, runner, events, onEvent, reported };
}

describe("SandcastleAgentRunner", () => {
  it("sends the Run's prompt to Claude Code verbatim, so a slash command runs its skill", async () => {
    const { sandbox, runner, onEvent } = harness();

    await runner.startRun(PM_REQUEST, onEvent);

    const turn = await sandbox.next();
    expect(turn.invocation).toMatchObject({
      prompt: "/mattpocock-skills:grill-with-docs Add a dark mode toggle",
      targetRepo: "kobikis/example-app",
    });
    expect(turn.invocation.resumeSession).toBeUndefined();
  });

  it("tells the sandbox which Run each turn is for, so its container is marked with it", async () => {
    const { sandbox, runner, onEvent } = harness();

    const { runId } = await runner.startRun(PM_REQUEST, onEvent);

    expect((await sandbox.next()).invocation.runId).toBe(runId);
  });

  it("stops the sandboxes an earlier factory process left running, through its sandbox", async () => {
    const sandbox = new ScriptedSandbox();
    let stopped = 0;
    const runner = new SandcastleAgentRunner({ sandbox: Object.assign(sandbox, { stopLeftovers: async () => void stopped++ }) });

    await runner.stopLeftoverSandboxes();

    expect(stopped).toBe(1);
  });

  it("works every turn in the sandbox image the Run's request names", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(PM_REQUEST, onEvent);
    const first = await sandbox.next();
    expect(first.invocation.image).toBe("software-factory-sandbox:0123456789ab");
    first.stream(line.init("session-1"), line.result({ text: "<questions>[{\"question\":\"Who?\"}]</questions>", sessionId: "session-1" })).exit();
    await reported("RunAsked");

    await runner.resumeRun(runId, "Everyone.");

    expect((await sandbox.next()).invocation.image).toBe("software-factory-sandbox:0123456789ab");
  });

  it("turns a questions block at the end of the agent's turn into RunAsked", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(PM_REQUEST, onEvent);

    const reply = [
      "I read the glossary. A few questions first.",
      "<questions>",
      JSON.stringify([
        { question: "Who is this for?", recommendedAnswer: "Every signed-in user." },
        { question: "Behind a feature flag?" },
      ]),
      "</questions>",
    ].join("\n");
    (await sandbox.next()).stream(line.init("session-1"), line.text(reply), line.result({ text: reply })).exit();

    expect(await reported("RunAsked")).toEqual({
      type: "RunAsked",
      runId,
      preamble: "I read the glossary. A few questions first.",
      questions: [
        { question: "Who is this for?", recommendedAnswer: "Every signed-in user." },
        { question: "Behind a feature flag?" },
      ],
    });
  });

  it("resumes the same captured session with the owner's reply, then finishes with the Run's commits", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(PM_REQUEST, onEvent);
    const first = await sandbox.next();
    first.stream(line.init("session-abc"), line.result({ text: "Who is this for?", sessionId: "session-abc" })).exit({ commits: ["a1"] });
    await reported("RunAsked");

    await runner.resumeRun(runId, "Every signed-in user.");

    const second = await sandbox.next();
    expect(second.invocation).toMatchObject({
      prompt: "Every signed-in user.",
      resumeSession: "session-abc",
      branch: first.invocation.branch,
    });
    second
      .stream(line.init("session-abc"), line.result({ text: "Spec drafted.\n<promise>COMPLETE</promise>", sessionId: "session-abc" }))
      .exit({ commits: ["b2"] });
    expect(await reported("RunFinished")).toEqual({
      type: "RunFinished",
      runId,
      summary: "Spec drafted.",
      branch: first.invocation.branch,
      commits: ["a1", "b2"],
    });
  });

  it("continues a finished Run in its same session with the Foreman's prompt, on its branch, then finishes with all its commits", async () => {
    const { sandbox, runner, onEvent, events, reported } = harness();
    const { runId } = await runner.startRun(PM_REQUEST, onEvent);
    const first = await sandbox.next();
    first.stream(line.init("session-abc"), line.result({ text: "Onboarded.\n<promise>COMPLETE</promise>", sessionId: "session-abc" })).exit({ commits: ["a1"] });
    await reported("RunFinished");

    await runner.continueRun(runId, "The image didn't build: fix it.");

    const second = await sandbox.next();
    expect(second.invocation).toMatchObject({
      prompt: "The image didn't build: fix it.",
      resumeSession: "session-abc",
      branch: first.invocation.branch,
      image: PM_REQUEST.image,
    });
    second
      .stream(line.init("session-abc"), line.result({ text: "Fixed.\n<promise>COMPLETE</promise>", sessionId: "session-abc" }))
      .exit({ commits: ["b2"] });
    await vi.waitFor(() => expect(events.filter((event) => event.type === "RunFinished")).toHaveLength(2));
    expect(events.findLast((event) => event.type === "RunFinished")).toEqual({
      type: "RunFinished",
      runId,
      summary: "Fixed.",
      branch: first.invocation.branch,
      commits: ["a1", "b2"],
    });
  });

  it("starts a conflict pass's first turn with the Integration Branch's merge in progress, and no later turn", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const request: RunRequest = { ...PM_REQUEST, role: "backend", ticketId: "12", mergeAtStart: "factory/order-0c9e4f7a/integration" };
    const { runId } = await runner.startRun(request, onEvent);
    const first = await sandbox.next();
    expect(first.invocation.mergeAtStart).toBe("factory/order-0c9e4f7a/integration");
    first.stream(line.init("s"), line.result({ text: "Which side wins?", sessionId: "s" })).exit();
    await reported("RunAsked");

    await runner.resumeRun(runId, "Keep both.");

    expect((await sandbox.next()).invocation.mergeAtStart).toBeUndefined();
  });

  it("syncs its dependencies at the start of every turn, as each has a sandbox of its own, and tells the agent", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const sync = { command: "uv sync --frozen", timeoutSeconds: 240, inputs: ["uv.lock"] };
    const { runId } = await runner.startRun({ ...PM_REQUEST, role: "backend", ticketId: "12", sync }, onEvent);
    const first = await sandbox.next();
    expect(first.invocation.sync).toEqual(sync);
    expect(first.invocation.appendSystemPrompt).toMatch(/uv\.lock[^]*`uv sync --frozen`[^]*\/tmp\/factory-sync\.log/);
    first.stream(line.init("s"), line.result({ text: "Which side wins?", sessionId: "s" })).exit();
    await reported("RunAsked");

    await runner.resumeRun(runId, "Keep both.");

    expect((await sandbox.next()).invocation.sync).toEqual(sync);
  });

  it("only continues a Run that finished", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(PM_REQUEST, onEvent);
    const turn = await sandbox.next();

    await expect(runner.continueRun(runId, "too early")).rejects.toThrow(/not finished/);
    turn.stream(line.init("s"), line.result({ text: "Who?", sessionId: "s" })).exit();
    await reported("RunAsked");
    await expect(runner.continueRun(runId, "an answer")).rejects.toThrow(/not finished/);
    await expect(runner.continueRun("no-such-run", "hi")).rejects.toThrow(/No Run/);
  });

  it("treats a turn that ends in plain words as one question to the owner", async () => {
    const { sandbox, runner, onEvent, reported } = harness();
    const { runId } = await runner.startRun(PM_REQUEST, onEvent);

    (await sandbox.next()).stream(line.init("s"), line.result({ text: "Should dark mode follow the OS setting?" })).exit();

    expect(await reported("RunAsked")).toEqual({
      type: "RunAsked",
      runId,
      questions: [{ question: "Should dark mode follow the OS setting?" }],
    });
  });

  it("reports what the agent does while it works", async () => {
    const { sandbox, runner, onEvent, reported, events } = harness();
    const { runId } = await runner.startRun(PM_REQUEST, onEvent);

    (await sandbox.next())
      .stream(line.init("s"), line.text("Reading the glossary."), line.toolUse("Read", { file_path: "GLOSSARY.md" }))
      .stream(line.result({ text: "Who is this for?" }))
      .exit();
    await reported("RunAsked");

    expect(events.filter((event) => event.type === "RunProgressed")).toEqual([
      { type: "RunProgressed", runId, activity: { kind: "text", text: "Reading the glossary." } },
      { type: "RunProgressed", runId, activity: { kind: "toolCall", name: "Read", args: '{"file_path":"GLOSSARY.md"}' } },
    ]);
  });

  describe("MCP connections (ADR-0023)", () => {
    it("reaches them only when given the gateway for them, and hands each turn the Run's connections", async () => {
      const sandbox = new ScriptedSandbox();
      expect(new SandcastleAgentRunner({ sandbox }).reachesMcpConnections).toBe(false);
      const runner = new SandcastleAgentRunner({ sandbox, reachesMcpConnections: true });
      expect(runner.reachesMcpConnections).toBe(true);

      const events: RunEvent[] = [];
      const { runId } = await runner.startRun({ ...PM_REQUEST, mcpConnections: ["notes"] }, async (event) => void events.push(event));
      const first = await sandbox.next();
      expect(first.invocation.mcpConnections).toEqual(["notes"]);
      first.stream(line.init("s"), line.result({ text: "Who?", sessionId: "s" })).exit();
      await vi.waitFor(() => expect(events.some((event) => event.type === "RunAsked")).toBe(true));
      await runner.resumeRun(runId, "Everyone.");

      expect((await sandbox.next()).invocation.mcpConnections).toEqual(["notes"]);
    });

    it("leaves a connection's tool calls to the gateway's report, which shortens them; the Brain's and the others stay in its activity", async () => {
      const { sandbox, runner, onEvent, reported, events } = harness();
      const { runId } = await runner.startRun({ ...PM_REQUEST, mcpConnections: ["notes"] }, onEvent);

      (await sandbox.next())
        .stream(line.init("s"), line.toolUse("mcp__notes__search_notes", { query: "x".repeat(5000) }), line.toolUse("mcp__brain__search_brain", { query: "dark mode" }))
        .stream(line.result({ text: "Who is this for?" }))
        .exit();
      await reported("RunAsked");

      expect(events.filter((event) => event.type === "RunProgressed")).toEqual([
        { type: "RunProgressed", runId, activity: { kind: "toolCall", name: "mcp__brain__search_brain", args: '{"query":"dark mode"}' } },
      ]);
    });
  });

  describe("Cost", () => {
    it("reports the turn's tokens across every model and Claude Code's cost estimate before the Run asks", async () => {
      const { sandbox, runner, onEvent, reported, events } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next())
        .stream(
          line.init("s"),
          line.result({
            text: "Who is this for?",
            totalCostUsd: 0.42,
            models: {
              "claude-opus-5-5": { input: 1000, output: 200, cacheRead: 5000, cacheCreation: 300, usd: 0.4 },
              "claude-haiku-4-5": { input: 50, output: 10, usd: 0.02 },
            },
          }),
        )
        .exit();
      await reported("RunAsked");

      expect(events.filter((event) => event.type !== "RunProgressed").map((event) => event.type)).toEqual([
        "RunCostUpdated",
        "RunAsked",
      ]);
      expect(await reported("RunCostUpdated")).toEqual({
        type: "RunCostUpdated",
        runId,
        models: ["claude-haiku-4-5", "claude-opus-5-5"],
        cost: { inputTokens: 1050, outputTokens: 210, cacheReadInputTokens: 5000, cacheCreationInputTokens: 300, estimatedUsd: 0.42 },
      });
    });

    it("counts a resumed session's earlier spend once: the Run's Cost is the session's latest total", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const opus = (input: number, output: number, usd: number) => ({ "claude-opus-5-5": { input, output, usd } });

      (await sandbox.next()).stream(line.init("s"), line.result({ text: "Q1?", models: opus(1000, 100, 0.5) })).exit();
      await reported("RunAsked");
      await runner.resumeRun(runId, "A1");
      // Claude Code's result after --resume includes the first turn's spend.
      (await sandbox.next()).stream(line.init("s"), line.result({ text: "Q2?", models: opus(1600, 180, 0.8) })).exit();

      await vi.waitFor(async () =>
        expect((await reported("RunCostUpdated")).cost).toEqual({
          inputTokens: 1600,
          outputTokens: 180,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          estimatedUsd: 0.8,
        }),
      );
    });

    it("keeps the Run's Cost when a crashed turn reports zeros", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      (await sandbox.next())
        .stream(line.init("s"), line.result({ text: "Q1?", models: { m: { input: 1000, output: 100, usd: 0.5 } } }))
        .exit();
      await reported("RunAsked");
      await runner.resumeRun(runId, "A1");

      (await sandbox.next()).stream(line.result({ text: "crashed", isError: true, totalCostUsd: 0 })).exit();

      expect(await reported("RunFailed")).toMatchObject({ reason: "crashed" });
      expect((await reported("RunCostUpdated")).cost).toMatchObject({ inputTokens: 1000, estimatedUsd: 0.5 });
    });
  });

  describe("the Run's budget", () => {
    const opus = (usd: number) => ({ "claude-opus-5-5": { input: 1000, output: 100, usd } });

    it("gives each turn what is left of the Run's budget, so Claude Code stops there itself", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun({ ...PM_REQUEST, budgetUsd: 2 }, onEvent);

      const first = await sandbox.next();
      expect(first.invocation.maxBudgetUsd).toBe(2);
      first.stream(line.init("s"), line.result({ text: "Q1?", models: opus(0.75) })).exit();
      await reported("RunAsked");
      await runner.resumeRun(runId, "A1");

      expect((await sandbox.next()).invocation.maxBudgetUsd).toBe(1.25);
    });

    it("sets no limit on a Run without a budget", async () => {
      const { sandbox, runner, onEvent } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      expect((await sandbox.next()).invocation.maxBudgetUsd).toBeUndefined();
    });

    it("fails the Run, saying so, when Claude Code stops at the budget", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun({ ...PM_REQUEST, budgetUsd: 2 }, onEvent);

      (await sandbox.next())
        .stream(line.init("s"), line.result({ text: "", isError: true, subtype: "error_max_budget_usd", models: opus(2.1) }))
        .exit();

      expect(await reported("RunFailed")).toMatchObject({ reason: "It reached its per-Run budget of $2.00." });
      expect((await reported("RunCostUpdated")).cost.estimatedUsd).toBe(2.1);
    });
  });

  describe("failures", () => {
    it("fails the Run with Sandcastle's error when the sandbox fails", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).crash(Object.assign(new Error("Docker image sandcastle:example-app not found"), { _tag: "ImageNotFoundError" }));

      expect(await reported("RunFailed")).toEqual({
        type: "RunFailed",
        runId,
        reason: "Docker image sandcastle:example-app not found",
      });
    });

    it("reports a failure before the agent started as a sandbox start failure, with the sandbox's reason", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const reason = "The sandbox failed to start, before the agent started: error: failed to delete 'x': Permission denied";

      (await sandbox.next()).crash(new SandboxStartFailed(reason));

      expect(await reported("RunFailed")).toEqual({ type: "RunFailed", runId, reason, sandbox: true });
    });

    it("reports a Run the locked network's gateway kept from starting as gatewayDown, with the reason", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const reason = "The sandbox gateway isn't running, so the Run was not started: Docker is down.";

      (await sandbox.next()).crash(new SandboxGatewayDown(reason));

      expect(await reported("RunFailed")).toEqual({ type: "RunFailed", runId, reason, gatewayDown: true });
    });

    it("signals a plan limit, with the reset time, when Claude Code's rate limit is rejected", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const limit = "You've hit your session limit · resets 3:45pm";

      const resetsAt = Date.parse("2026-12-04T15:45:00Z") / 1000;
      (await sandbox.next())
        .stream(line.init("s"), line.rateLimit("rejected", resetsAt), line.result({ text: limit, isError: true }))
        .crash(new Error(limit));

      expect(await reported("RunFailed")).toEqual({
        type: "RunFailed",
        runId,
        reason: limit,
        planLimit: { message: limit, resetsAt: "2026-12-04T15:45:00.000Z" },
      });
    });

    it("signals a plan limit from the usage-limit text alone", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).crash(new Error("You've hit your weekly limit · resets Mon 12:00am"));

      expect((await reported("RunFailed")).planLimit).toEqual({ message: "You've hit your weekly limit · resets Mon 12:00am" });
    });

    it("does not mistake a throttle warning for a plan limit", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next())
        .stream(line.init("s"), line.rateLimit("allowed_warning", 1_800_000_000), line.result({ text: "Who is this for?" }))
        .exit();

      await reported("RunAsked");
    });

    it("reports Claude's account refusing the work for lack of credit, from the result text", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).stream(line.init("s"), line.result({ text: "Credit balance is too low", isError: true })).exit();

      expect(await reported("RunFailed")).toEqual({
        type: "RunFailed",
        runId,
        reason: "Credit balance is too low",
        account: { kind: "credit", message: "Credit balance is too low" },
      });
    });

    it("reports a credit refusal from Claude Code's exit error", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).crash(new Error("claude-code exited with code 1: Credit balance is too low"));

      expect((await reported("RunFailed")).account).toEqual({ kind: "credit", message: "claude-code exited with code 1: Credit balance is too low" });
    });

    it.each([
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}',
      "Invalid API key · Please run /login",
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      "OAuth token has expired. Please obtain a new token or refresh your existing token.",
    ])("reports Claude refusing the credential: %s", async (text) => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).stream(line.init("s"), line.result({ text, isError: true })).exit();

      expect((await reported("RunFailed")).account).toEqual({ kind: "credential", message: text });
    });

    it("redacts a credential the refusal message quotes, in the reason too", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);
      const planted = ["sk", "ant", "api03", "Zq9".repeat(12)].join("-");

      (await sandbox.next()).crash(new Error(`claude-code exited with code 1: API Error: 401 Invalid bearer token: Bearer ${planted}`));

      const failed = await reported("RunFailed");
      expect(failed.account?.kind).toBe("credential");
      expect(JSON.stringify(failed)).not.toContain(planted);
      expect(JSON.stringify(failed)).not.toContain("Zq9Zq9");
      expect(failed.account?.message).toContain("Invalid bearer token");
    });

    it.each([
      "The app's login test fails: its API answers 401 Unauthorized for an expired token.",
      'Tests fail: POST /api/session returned 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}',
      "I couldn't finish: the app's own client got authentication_error from its backend (invalid x-api-key).",
    ])("gives no account refusal for the agent quoting a Target Repo's own 401: %s", async (text) => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).stream(line.init("s"), line.result({ text, isError: true })).exit();

      const failed = await reported("RunFailed");
      expect(failed.reason).toBe(text);
      expect(failed.account).toBeUndefined();
    });

    it("gives no account refusal for a Target Repo's 401 in the agent's error output", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).crash(new Error("claude-code exited with code 1: npm test: GET /me answered 401: authentication_error, bad token"));

      expect((await reported("RunFailed")).account).toBeUndefined();
    });

    it("gives an ordinary failure no account refusal", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).stream(line.init("s"), line.result({ text: "Tests fail: tokens missing", isError: true })).exit();

      const failed = await reported("RunFailed");
      expect(failed.reason).toBe("Tests fail: tokens missing");
      expect(failed.account).toBeUndefined();
    });

    it("fails a turn that ends with nothing to say", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next()).stream(line.init("s"), line.result({ text: "" })).exit();

      expect((await reported("RunFailed")).reason).toMatch(/without finishing or asking/);
    });

    it("fails a skill Run whose sandbox image lacks Matt Pocock's skills plugin, saying how to fix it", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next())
        .stream(
          { ...line.init("s"), plugins: [{ name: "other-plugin", path: "/home/agent/.claude/plugins/other" }] },
          line.result({ text: "Unknown slash command: mattpocock-skills:grill-with-docs" }),
        )
        .exit();

      expect((await reported("RunFailed")).reason).toMatch(/mattpocock-skills plugin.*sandbox image/);
    });

    it("runs a skill Run whose sandbox image has the skills plugin", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      (await sandbox.next())
        .stream(
          { ...line.init("s"), plugins: [{ name: "mattpocock-skills", path: "/home/agent/.claude/plugins/mattpocock-skills" }] },
          line.result({ text: "Done.\n<promise>COMPLETE</promise>" }),
        )
        .exit();

      await reported("RunFinished");
    });

    it("refuses a Run without a Target Repo", async () => {
      const { runner, onEvent } = harness();
      const { targetRepo: _, ...withoutRepo } = PM_REQUEST;

      await expect(runner.startRun(withoutRepo, onEvent)).rejects.toThrow(/Target Repo/);
    });
  });

  describe("stopping and resuming", () => {
    it("only resumes a Run that is waiting on the owner", async () => {
      const { sandbox, runner, onEvent } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      await sandbox.next();

      await expect(runner.resumeRun(runId, "too early")).rejects.toThrow(/not waiting/);
      await expect(runner.resumeRun("no-such-run", "hi")).rejects.toThrow(/No Run/);
    });

    it("kills a working Run's agent and reports nothing more", async () => {
      const { sandbox, runner, onEvent, events } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const turn = await sandbox.next();

      await runner.stopRun(runId);

      expect(turn.invocation.signal.aborted).toBe(true);
      turn.stream(line.text("late words"), line.result({ text: "<promise>COMPLETE</promise>" })).exit();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(events).toEqual([]);
    });

    it("is idle only once a stopped Run's sandbox is gone, not as soon as the Run is stopped", async () => {
      const { sandbox, runner, onEvent } = harness();
      await runner.whenIdle();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const turn = await sandbox.next();
      let idle = false;

      await runner.stopRun(runId);
      const waiting = runner.whenIdle().then(() => (idle = true));
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(turn.invocation.signal.aborted).toBe(true);
      expect(idle).toBe(false);
      turn.crash(new Error("aborted"));
      await waiting;
    });

    it("says a turn's Cost is unknown when Claude Code was cut off before it gave one", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);
      (await sandbox.next()).stream(line.init("session-1")).crash(new Error("The sandbox died"));
      expect(await reported("RunFailed")).toMatchObject({ reason: "The sandbox died", costUnknown: true });

      const told = harness();
      await told.runner.startRun(PM_REQUEST, told.onEvent);
      (await told.sandbox.next()).stream(line.init("session-1"), line.result({ text: "API Error", isError: true, totalCostUsd: 0.2 })).exit();
      expect(await told.reported("RunFailed")).not.toHaveProperty("costUnknown");
    });

    it("stops a waiting Run so it can't be resumed", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      (await sandbox.next()).stream(line.init("s"), line.result({ text: "Q?" })).exit();
      await reported("RunAsked");

      await runner.stopRun(runId);

      await expect(runner.resumeRun(runId, "answer")).rejects.toThrow(/Stopped/);
    });
  });

  describe("workspace", () => {
    it("gives each Run its own named branch and the model of its Role", async () => {
      const sandbox = new ScriptedSandbox();
      const runner = new SandcastleAgentRunner({ sandbox, models: { backend: "claude-sonnet-test" } });
      const noop = async () => {};

      const pm = await runner.startRun(PM_REQUEST, noop);
      const backend = await runner.startRun({ ...PM_REQUEST, role: "backend", ticketId: "34" }, noop);
      const [pmTurn, backendTurn] = [await sandbox.next(), await sandbox.next()];

      expect(pmTurn.invocation).toMatchObject({ model: "claude-opus-5-5", branch: `factory/order-0c9e4f7a/pm-${pm.runId.slice(0, 8)}` });
      expect(backendTurn.invocation).toMatchObject({ model: "claude-sonnet-test", branch: "factory/order-0c9e4f7a/ticket-34" });
      expect(backend.runId).not.toBe(pm.runId);
    });

    it("runs the model the Foreman's Settings chose for the Run, over the runner's own default", async () => {
      const { sandbox, runner, onEvent } = harness();

      await runner.startRun({ ...PM_REQUEST, model: "claude-opus-6" }, onEvent);

      expect((await sandbox.next()).invocation.model).toBe("claude-opus-6");
    });

    it("starts a Ticket Run's branch from the Integration Branch it is given", async () => {
      const sandbox = new ScriptedSandbox();
      const runner = new SandcastleAgentRunner({ sandbox });
      const noop = async () => {};

      await runner.startRun({ ...PM_REQUEST, role: "backend", ticketId: "34", baseBranch: "factory/order-0c9e4f7a/integration" }, noop);
      await runner.startRun(PM_REQUEST, noop);
      const [ticketTurn, pmTurn] = [await sandbox.next(), await sandbox.next()];

      expect(ticketTurn.invocation.baseBranch).toBe("factory/order-0c9e4f7a/integration");
      expect(pmTurn.invocation.baseBranch).toBeUndefined();
    });

    it("gives a read-only Reviewer Run its own branch, cut from the Implementer's work, and makes the sandbox read-only", async () => {
      const { sandbox, runner, onEvent } = harness();
      const implementerBranch = "factory/order-0c9e4f7a/ticket-34";

      const { runId } = await runner.startRun(
        { ...PM_REQUEST, role: "frontend", ticketId: "34", readOnly: true, baseBranch: implementerBranch },
        onEvent,
      );
      await runner.startRun({ ...PM_REQUEST, role: "backend", ticketId: "34" }, onEvent);
      const [reviewerTurn, implementerTurn] = [await sandbox.next(), await sandbox.next()];

      expect(reviewerTurn.invocation).toMatchObject({
        readOnly: true,
        baseBranch: implementerBranch,
        branch: `factory/order-0c9e4f7a/ticket-34-review-frontend-${runId.slice(0, 8)}`,
      });
      expect(implementerTurn.invocation.readOnly).toBeUndefined();
    });

    it("rejects a read-only Run that committed anyway: it fails instead of finishing", async () => {
      const { sandbox, runner, onEvent, reported, events } = harness();
      const { runId } = await runner.startRun({ ...PM_REQUEST, role: "backend", ticketId: "34", readOnly: true }, onEvent);

      const done = "Fixed it myself.\n<verdict>pass</verdict>\n<promise>COMPLETE</promise>";
      (await sandbox.next()).stream(line.init("s"), line.result({ text: done })).exit({ commits: ["c0ffee1"] });

      expect(await reported("RunFailed")).toEqual({
        type: "RunFailed",
        runId,
        reason: "The Run is read-only, but it made 1 commit (c0ffee1).",
      });
      expect(events.some((event) => event.type === "RunFinished")).toBe(false);
    });

    it("passes a Run's editable paths to the sandbox, and fails the Run if its commits changed anything else", async () => {
      const { sandbox, runner, onEvent, reported, events } = harness();
      const editablePaths = ["infra/**", ".github/**"];
      const { runId } = await runner.startRun({ ...PM_REQUEST, role: "devops", ticketId: "34", editablePaths }, onEvent);

      const turn = await sandbox.next();
      expect(turn.invocation.editablePaths).toEqual(editablePaths);
      const done = "Done.\n<promise>COMPLETE</promise>";
      turn.stream(line.init("s"), line.result({ text: done })).exit({ commits: ["c0ffee1"], changedFiles: ["infra/main.tf", "src/app.ts"] });

      expect(await reported("RunFailed")).toEqual({
        type: "RunFailed",
        runId,
        reason: "The devops Run may change only infra/**, .github/**, but its commits changed src/app.ts.",
      });
      expect(events.some((event) => event.type === "RunFinished")).toBe(false);
    });

    it("tells the agent how to ask the owner and how to say it's done", async () => {
      const { sandbox, runner, onEvent } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      const { appendSystemPrompt } = (await sandbox.next()).invocation;
      expect(appendSystemPrompt).toContain("<questions>");
      expect(appendSystemPrompt).toContain("<promise>COMPLETE</promise>");
    });

    it("tells an agent with a finish check to leave the whole suite to the factory, and no other agent", async () => {
      const { sandbox, runner, onEvent } = harness();
      await runner.startRun({ ...PM_REQUEST, role: "backend", ticketId: "8", finishCheck: { command: "npm test", timeoutSeconds: 600 } }, onEvent);
      await runner.startRun(PM_REQUEST, onEvent);

      const [implementer, pm] = [await sandbox.next(), await sandbox.next()];
      expect(implementer.invocation.appendSystemPrompt).toContain("the factory runs the repo's whole Test command itself");
      expect(implementer.invocation.appendSystemPrompt).toContain("run only the tests that cover what you change");
      expect(pm.invocation.appendSystemPrompt).not.toContain("Test command");
    });

    it("tells the agent it can't write the Brain, only propose changes, and can search it", async () => {
      const { sandbox, runner, onEvent } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      const { appendSystemPrompt } = (await sandbox.next()).invocation;
      expect(appendSystemPrompt).toContain("<brain-proposal>");
      expect(appendSystemPrompt).toContain("search_brain");
    });
  });

  describe("Brain proposals", () => {
    const decision = { kind: "decision", title: "Use CSS variables", text: "Every colour is a variable." };
    const lesson = { kind: "lesson", title: "Grill harder", text: "Ask about flags." };

    it("reports each proposal block in the agent's last words before the Run finishes, and leaves them out of the summary", async () => {
      const { sandbox, runner, onEvent, events, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const reply = [
        "Done.",
        `<brain-proposal>${JSON.stringify(decision)}</brain-proposal>`,
        "<brain-proposal>",
        JSON.stringify(lesson),
        "</brain-proposal>",
        "<promise>COMPLETE</promise>",
      ].join("\n");

      (await sandbox.next()).stream(line.init("s1"), line.result({ text: reply })).exit();

      expect((await reported("RunFinished")).summary).toBe("Done.");
      expect(events.filter((event) => event.type !== "RunCostUpdated")).toEqual([
        { type: "RunProposedBrainChange", runId, proposal: decision },
        { type: "RunProposedBrainChange", runId, proposal: lesson },
        expect.objectContaining({ type: "RunFinished" }),
      ]);
    });

    it("reports proposals from a turn that asks the owner, too", async () => {
      const { sandbox, runner, onEvent, events, reported } = harness();
      const { runId } = await runner.startRun(PM_REQUEST, onEvent);
      const reply = `<brain-proposal>${JSON.stringify(lesson)}</brain-proposal>\nWho is this for?`;

      (await sandbox.next()).stream(line.init("s1"), line.result({ text: reply, sessionId: "s1" })).exit();

      expect(await reported("RunAsked")).toMatchObject({ questions: [{ question: "Who is this for?" }] });
      expect(events).toContainEqual({ type: "RunProposedBrainChange", runId, proposal: lesson });
    });

    it("drops a block that isn't a JSON object, and keeps going", async () => {
      const { sandbox, runner, onEvent, events, reported } = harness();
      await runner.startRun(PM_REQUEST, onEvent);
      const reply = "<brain-proposal>not json</brain-proposal>\nAll done.\n<promise>COMPLETE</promise>";

      (await sandbox.next()).stream(line.init("s1"), line.result({ text: reply })).exit();

      expect((await reported("RunFinished")).summary).toBe("All done.");
      expect(events.some((event) => event.type === "RunProposedBrainChange")).toBe(false);
    });
  });

  describe("secrets", () => {
    const DEVOPS_REQUEST: RunRequest = {
      ...PM_REQUEST,
      role: "devops",
      ticketId: "7",
      prompt: "/mattpocock-skills:tdd Implement Ticket #7: Rotate the webhook",
      secrets: { STRIPE_API_KEY: "sk_test_dev" },
    };

    it("gives every turn the Run's dev secrets, and a resumed turn the approved credentials for that turn only", async () => {
      const { sandbox, runner, onEvent, events } = harness();
      const asked = (times: number) =>
        vi.waitFor(() => expect(events.filter((event) => event.type === "RunAsked")).toHaveLength(times));
      const { runId } = await runner.startRun(DEVOPS_REQUEST, onEvent);
      const first = await sandbox.next();
      first.stream(line.init("s-1"), line.result({ text: "Which account?", sessionId: "s-1" })).exit();
      await asked(1);

      await runner.resumeRun(runId, "Approved.", { secrets: { STRIPE_API_KEY: "sk_live_prod" } });
      const second = await sandbox.next();
      second.stream(line.result({ text: "One more question?", sessionId: "s-1" })).exit();
      await asked(2);
      await runner.resumeRun(runId, "Go on.");
      const third = await sandbox.next();

      expect(first.invocation.env).toEqual({ STRIPE_API_KEY: "sk_test_dev" });
      expect(second.invocation.env).toEqual({ STRIPE_API_KEY: "sk_live_prod" });
      expect(third.invocation.env).toEqual({ STRIPE_API_KEY: "sk_test_dev" });
    });

    it("gives a Run without secrets no environment of its own", async () => {
      const { sandbox, runner, onEvent } = harness();
      await runner.startRun(PM_REQUEST, onEvent);

      expect((await sandbox.next()).invocation.env).toBeUndefined();
    });

    it("turns a credentials block at the end of a devops Run's turn into RunRequestedCredentials, and waits", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun(DEVOPS_REQUEST, onEvent);

      const reply = [
        "The webhook only exists in live mode.",
        "<credentials>",
        JSON.stringify({ secrets: ["STRIPE_API_KEY"], reason: "Re-point the live webhook." }),
        "</credentials>",
      ].join("\n");
      (await sandbox.next()).stream(line.init("s-1"), line.result({ text: reply, sessionId: "s-1" })).exit();

      expect(await reported("RunRequestedCredentials")).toEqual({
        type: "RunRequestedCredentials",
        runId,
        secrets: ["STRIPE_API_KEY"],
        reason: "Re-point the live webhook.",
      });
      await expect(runner.resumeRun(runId, "Approved.", { secrets: { STRIPE_API_KEY: "sk_live" } })).resolves.toBeUndefined();
    });

    it("turns an Implementer's issues block into RunRequestedIssues and waits, even beside the completion signal", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      const { runId } = await runner.startRun({ ...DEVOPS_REQUEST, role: "backend" }, onEvent);
      const issues = [{ title: "Move to the new model", body: "The old one is deprecated.", labels: ["enhancement"] }, { title: "Record to S3", body: "Skips a copy." }];
      const first = await sandbox.next();
      expect(first.invocation.appendSystemPrompt).toContain("<issues>");
      first.stream(line.init("s-1"), line.result({ text: `Ranked.\n<issues>\n${JSON.stringify(issues)}\n</issues>\n<promise>COMPLETE</promise>`, sessionId: "s-1" })).exit();

      expect(await reported("RunRequestedIssues")).toEqual({ type: "RunRequestedIssues", runId, issues: [issues[0], { ...issues[1], labels: [] }] });
      await expect(runner.resumeRun(runId, "- #586")).resolves.toBeUndefined();
    });

    it("tells only Implementers how to have issues filed, and reads no such block from anyone else", async () => {
      const { sandbox, runner, onEvent, reported } = harness();
      await runner.startRun({ ...DEVOPS_REQUEST, role: "backend", readOnly: true }, onEvent);
      const reviewer = await sandbox.next();

      expect(reviewer.invocation.appendSystemPrompt).not.toContain("<issues>");
      reviewer.stream(line.init("s-1"), line.result({ text: `The prompt says <issues>[]</issues>.\n<promise>COMPLETE</promise>`, sessionId: "s-1" })).exit();
      expect(await reported("RunFinished")).toMatchObject({ summary: "The prompt says <issues>[]</issues>." });
    });

    it("tells only devops Runs how to ask for real credentials", async () => {
      const { sandbox, runner, onEvent } = harness();
      await runner.startRun(DEVOPS_REQUEST, onEvent);
      await runner.startRun({ ...DEVOPS_REQUEST, role: "backend", ticketId: "8" }, onEvent);

      const [devops, backend] = [await sandbox.next(), await sandbox.next()];
      expect(devops.invocation.appendSystemPrompt).toContain("<credentials>");
      expect(devops.invocation.appendSystemPrompt).toMatch(/never print, log, commit/i);
      expect(backend.invocation.appendSystemPrompt).not.toContain("<credentials>");
    });
  });

  describe("evidence", () => {
    const VERIFIER_REQUEST: RunRequest = {
      ...PM_REQUEST,
      role: "verifier",
      prompt: "You are the Verifier…",
      baseBranch: "factory/order-0c9e4f7a/integration",
      collectsEvidence: true,
    };

    it("gives a Run that collects evidence an evidence folder of its own on every turn, made before the agent starts", async () => {
      const sandbox = new ScriptedSandbox();
      const folders: string[] = [];
      const runner = new SandcastleAgentRunner({
        sandbox,
        evidenceFolder: async (runId) => {
          folders.push(runId);
          return `/evidence/${runId}`;
        },
      });

      const { runId } = await runner.startRun(VERIFIER_REQUEST, async () => {});
      const verifier = await sandbox.next();
      await runner.startRun(PM_REQUEST, async () => {});
      const pm = await sandbox.next();

      expect(folders).toEqual([runId]);
      expect(verifier.invocation.evidenceDir).toBe(`/evidence/${runId}`);
      expect(pm.invocation.evidenceDir).toBeUndefined();
    });

    it("refuses to start a Run that collects evidence when its folder can't be made", async () => {
      const sandbox = new ScriptedSandbox();
      const runner = new SandcastleAgentRunner({
        sandbox,
        evidenceFolder: async () => {
          throw new Error("disk full");
        },
      });

      await expect(runner.startRun(VERIFIER_REQUEST, async () => {})).rejects.toThrow("disk full");
      expect(sandbox.invocations).toEqual([]);
    });
  });
});
