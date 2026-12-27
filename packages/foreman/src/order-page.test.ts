import { describe, expect, it } from "vitest";
import { createForeman, type InboxItem, type OrderView, type RunView } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import {
  durationText,
  finishCheckText,
  orderCapUse,
  orderCostByRepo,
  orderCostByRole,
  orderOrigin,
  orderPhaseSteps,
  orderRuns,
  orderWaitingOn,
  runLog,
  specSummary,
  ticketAttempts,
  ticketWaves,
} from "./order-page.ts";

describe("an Order's Tickets in waves", () => {
  const ticket = (id: string, blockedBy: string[] = []) => ({ id, title: `Ticket ${id}`, roles: ["backend"], blockedBy, state: "Blocked" as const });

  it("puts each Ticket one wave right of its last blocker, ignoring blockers outside the Order", () => {
    const waves = ticketWaves([ticket("1"), ticket("2", ["1"]), ticket("3", ["1", "99"]), ticket("4", ["2", "3"]), ticket("5", ["1", "4"])]);
    expect(waves.map((wave) => wave.map((each) => each.id))).toEqual([["1"], ["2", "3"], ["4"], ["5"]]);
  });

  it("survives a cycle", () => {
    expect(ticketWaves([ticket("1", ["2"]), ticket("2", ["1"])]).flat()).toHaveLength(2);
  });
});

describe("a spec's summary", () => {
  it("is its first paragraph of prose, joined onto one line, past its headings and lists", () => {
    const body = ["# Dark mode", "", "## Problem Statement", "- not this", "The owner works at night", "and the UI is bright.", "", "More."].join("\n");
    expect(specSummary(body)).toBe("The owner works at night and the UI is bright.");
  });

  it("is empty for a spec with no prose", () => {
    expect(specSummary("# Title\n\n- [ ] a criterion")).toBe("");
  });
});

describe("an Order's Runs", () => {
  const NOW = new Date("2026-12-04T10:30:00.000Z");

  it("lists them newest first, each named for its Ticket and Role or its phase, with its attempt, status and duration", () => {
    const view = order({
      runs: [
        run({ id: "pm-1", role: "pm", status: "Finished", startedAt: "2026-12-04T10:00:00.000Z", lastActivityAt: "2026-12-04T10:02:30.000Z" }),
        run({ id: "pm-2", role: "pm", status: "Finished" }),
        run({ id: "impl-1", role: "backend", ticketId: "3", attempt: 1, status: "Finished" }),
        run({ id: "review-1", role: "frontend", ticketId: "3", attempt: 1, reviewer: true, status: "SandboxFailed", failure: "git said no" }),
        run({ id: "lens-1", role: "security", ticketId: "3", attempt: 1, reviewer: true, lens: "security", status: "Finished" }),
        run({ id: "impl-2", role: "backend", ticketId: "3", attempt: 1, status: "Running", startedAt: "2026-12-04T10:24:00.000Z" }),
        run({ id: "verifier", role: "verifier", status: "WaitingOnOwner" }),
      ],
    });

    expect(orderRuns(view, NOW).map(({ run, ...summary }) => ({ id: run.id, ...summary }))).toEqual([
      { id: "verifier", name: "Verifier", status: "Waiting on you" },
      { id: "impl-2", name: "Ticket #3 · backend", attempt: "attempt 1, pass 2", status: "Working", durationMs: 6 * 60_000 },
      { id: "lens-1", name: "Ticket #3 · security Lens", attempt: "attempt 1", status: "Finished" },
      { id: "review-1", name: "Ticket #3 · frontend review", attempt: "attempt 1", status: "Sandbox failed to start" },
      { id: "impl-1", name: "Ticket #3 · backend", attempt: "attempt 1", status: "Finished" },
      { id: "pm-2", name: "PM Run 2", status: "Finished" },
      { id: "pm-1", name: "PM Run 1", status: "Finished", durationMs: 150_000 },
    ]);
  });

  it("writes a duration in its largest units", () => {
    expect(durationText(45_000)).toBe("45s");
    expect(durationText(6 * 60_000 + 10_000)).toBe("6m");
    expect(durationText(65 * 60_000)).toBe("1h 5m");
  });

  it("counts a Ticket's attempts and the times its sandbox failed to start, which aren't attempts", () => {
    const view = order({
      runs: [
        run({ ticketId: "3", attempt: 1, status: "Failed" }),
        run({ ticketId: "3", attempt: 2, status: "SandboxFailed" }),
        run({ ticketId: "3", attempt: 2, status: "Running" }),
        run({ ticketId: "4", attempt: 1, status: "SandboxFailed" }),
      ],
    });
    expect(ticketAttempts(view, "3")).toEqual({ attempts: 2, sandboxRetries: 1 });
    expect(ticketAttempts(view, "5")).toEqual({ attempts: 0, sandboxRetries: 0 });
  });
});

describe("an Order's Cost by Role", () => {
  it("gives each Role's Runs, Cost and share of the Order's total", () => {
    const usd = (estimatedUsd: number) => ({ ...NO_COST, estimatedUsd });
    const view = order({
      runs: [run({ role: "pm" }), run({ role: "pm" }), run({ role: "backend", ticketId: "3" })],
      cost: {
        total: usd(4),
        byRole: [
          { role: "pm", cost: usd(3) },
          { role: "backend", cost: usd(1) },
          { role: "supervisor", cost: usd(0) },
        ],
      },
    });
    expect(orderCostByRole(view).map(({ role, runs, share }) => ({ role, runs, share }))).toEqual([
      { role: "pm", runs: 2, share: 0.75 },
      { role: "backend", runs: 1, share: 0.25 },
      { role: "supervisor", runs: 0, share: 0 },
    ]);
    expect(orderCostByRole(order())).toEqual([]);
  });

  it("is broken down by Target Repo for a multi-repo Order, with the whole Order's Runs apart", () => {
    const usd = (estimatedUsd: number) => ({ ...NO_COST, estimatedUsd });
    const api = "kobikis/api";
    const web = "kobikis/web";
    const view = order({
      targetRepo: api,
      targetRepos: [api, web],
      tickets: [
        { id: "1", targetRepo: api, title: "Endpoint", roles: ["backend"], blockedBy: [], state: "Done" },
        { id: `${web}#1`, targetRepo: web, title: "Button", roles: ["frontend"], blockedBy: ["1"], state: "Running" },
      ],
      runs: [
        run({ role: "onboarding", targetRepo: web }),
        run({ role: "pm" }),
        run({ role: "backend", ticketId: "1" }),
        run({ role: "frontend", ticketId: `${web}#1` }),
        run({ role: "frontend", ticketId: `${web}#1`, reviewer: true }),
      ],
      cost: {
        total: usd(8),
        byRole: [],
        byRepo: [
          { targetRepo: api, cost: usd(2) },
          { targetRepo: web, cost: usd(4) },
        ],
        orderWide: usd(2),
      },
    });

    expect(orderCostByRepo(view).map(({ targetRepo, runs, cost, share }) => ({ targetRepo, runs, usd: cost.estimatedUsd, share }))).toEqual([
      { targetRepo: api, runs: 1, usd: 2, share: 0.25 },
      { targetRepo: web, runs: 3, usd: 4, share: 0.5 },
      { targetRepo: undefined, runs: 1, usd: 2, share: 0.25 },
    ]);
  });

  it("isn't broken down by repo for an Order of one repo", () => {
    expect(orderCostByRepo(order({ runs: [run({ role: "pm" })] }))).toEqual([]);
  });

  it("says how much of its cap the Order's Cost uses, and whether it reached it", () => {
    expect(orderCapUse({ cost: { total: { ...NO_COST, estimatedUsd: 5 }, byRole: [] }, costCapUsd: 20 })).toEqual({ costUsd: 5, capUsd: 20, share: 0.25, reached: false });
    expect(orderCapUse({ cost: { total: { ...NO_COST, estimatedUsd: 25 }, byRole: [] }, costCapUsd: 20 })).toEqual({ costUsd: 25, capUsd: 20, share: 1, reached: true });
  });
});

describe("a Run's log", () => {
  it("puts the agent's activity, finish checks and the Supervisor's interventions in time order, in words; only the agent's own words are Markdown", () => {
    const log = runLog(
      run({
        status: "Running",
        activity: [
          { at: "2026-12-04T10:00:01.000Z", kind: "toolCall", name: "Read", args: "docs/agents/run-recipe.md" },
          { at: "2026-12-04T10:00:05.000Z", kind: "text", text: "Working on Ticket #3." },
          { at: "2026-12-04T10:00:09.000Z", kind: "finishCheck", check: { outcome: "failed", command: "npm test", continuation: 1 } },
          { at: "2026-12-04T10:00:20.000Z", kind: "finishCheck", check: { outcome: "passed", command: "npm test" } },
          { at: "2026-12-04T10:00:30.000Z", kind: "finishCheck", check: { outcome: "skipped", reason: "The Run Recipe has no Test section yet." } },
        ],
        supervision: {
          assessments: 2,
          errors: 0,
          interventions: [{ at: "2026-12-04T10:00:07.000Z", action: "steer", reason: "work_off_track 0.86" }],
        },
      }),
    );

    expect(log).toEqual([
      { at: "2026-12-04T10:00:01.000Z", kind: "Read", text: "docs/agents/run-recipe.md", tone: "tool" },
      { at: "2026-12-04T10:00:05.000Z", kind: "Says", text: "Working on Ticket #3.", tone: "text", markdown: true },
      { at: "2026-12-04T10:00:07.000Z", kind: "Supervisor", text: "Supervisor: Steered. work_off_track 0.86", tone: "warning" },
      {
        at: "2026-12-04T10:00:09.000Z",
        kind: "Check",
        text: "Finish check failed: the tests fail (npm test). The agent keeps working (continuation 1 of 2).",
        tone: "failed",
      },
      { at: "2026-12-04T10:00:20.000Z", kind: "Check", text: "Finish check passed: the tests pass (npm test).", tone: "done" },
      { at: "2026-12-04T10:00:30.000Z", kind: "Check", text: "Finish check skipped: The Run Recipe has no Test section yet.", tone: "warning" },
    ]);
  });

  it("says when the tests passed earlier on the same files and didn't run again", () => {
    expect(finishCheckText({ outcome: "passed", command: "npm test", unchangedSince: "2026-12-04T09:41:00.000Z" })).toMatch(
      /^Finish check passed: the tests pass \(npm test\), unchanged since \d\d:\d\d\.$/,
    );
  });

  it("names Lint as the failing step, so the tests didn't run, on a continuation and on the last check", () => {
    const lint = { outcome: "failed" as const, command: "npm run lint", output: "1 problem" };

    expect(finishCheckText({ outcome: "failed", lint, continuation: 1 })).toBe(
      "Finish check failed: Lint fails (`npm run lint`), so the tests didn't run. The agent keeps working (continuation 1 of 2).",
    );
    expect(finishCheckText({ outcome: "failed", lint })).toBe("Finish check failed: Lint fails (`npm run lint`), so the tests didn't run. Lint is still failing.");
    expect(finishCheckText({ outcome: "failed", lint: { ...lint, timedOut: true, timeLimitSeconds: 120 }, continuation: 2 })).toBe(
      "Finish check failed: Lint ran past its time limit (`npm run lint`), so the tests didn't run. The agent keeps working (continuation 2 of 2).",
    );
  });

  it("says Lint and the tests pass, and that the tests failed after Lint passed", () => {
    const lint = { outcome: "passed" as const, command: "npm run lint" };

    expect(finishCheckText({ outcome: "passed", command: "npm test", lint })).toBe("Finish check passed: Lint and the tests pass (npm run lint, npm test).");
    expect(finishCheckText({ outcome: "failed", command: "npm test", lint, continuation: 1 })).toBe(
      "Finish check failed: Lint passes, but the tests fail (npm test). The agent keeps working (continuation 1 of 2).",
    );
  });

  it("says when the Diff check or the evidence map stopped the agent before the tests ran", () => {
    const found = (foundBeforeTests: readonly ("diffCheck" | "evidenceMap")[]) =>
      runLog(
        run({
          status: "Running",
          activity: [
            {
              at: "2026-12-04T10:00:09.000Z",
              kind: "finishCheck",
              check: { outcome: "failed", command: "npm test", output: "Diff check: 1 finding.", foundBeforeTests, continuation: 1 },
            },
          ],
        }),
      )[0];

    expect(found(["diffCheck"])).toMatchObject({
      kind: "Check",
      text: "Finish check: the Diff check found problems, so the tests didn't run. The agent keeps working (continuation 1 of 2).",
      tone: "failed",
    });
    expect(found(["diffCheck", "evidenceMap"])?.text).toMatch(/^Finish check: the Diff check and the evidence map check found problems/);
  });

  it("ends with why the Run stopped: a sandbox or plan-limit interruption isn't a failed attempt", () => {
    const at = "2026-12-04T10:05:00.000Z";
    expect(runLog(run({ status: "SandboxFailed", failure: "git worktree add failed", lastActivityAt: at })).at(-1)).toEqual({
      at,
      kind: "Sandbox",
      text: "Sandbox failed to start, not a failed attempt: git worktree add failed",
      tone: "warning",
    });
    expect(runLog(run({ status: "Interrupted", failure: "Claude's plan limit was reached" })).at(-1)).toEqual({
      kind: "Paused",
      text: "Interrupted, not a failed attempt: Claude's plan limit was reached",
      tone: "warning",
    });
    expect(runLog(run({ status: "Failed", failure: "It stalled" })).at(-1)).toMatchObject({ kind: "Failed", text: "It stalled", tone: "failed" });
    expect(runLog(run({ status: "Finished", reviewer: true, verdict: "ChangesRequested" })).at(-1)).toMatchObject({
      kind: "Review",
      text: "Requested changes",
    });
    expect(runLog(run({ status: "Running", supervision: { assessments: 3, errors: 3, interventions: [], off: "3 errors in a row" } }))).toEqual([
      { kind: "Supervisor", text: "Supervisor: 3 errors in a row", tone: "muted" },
    ]);
  });

  it("ends a finished Implementer pass with its Diff check, before why its attempt failed", () => {
    const at = "2026-12-04T10:05:00.000Z";
    const failing = { files: 2, findings: [{ rule: "skipped-test", severity: "fail", path: "src/a.test.ts", line: 3, detail: ".skip(" }] } as const;
    const warning = { files: 1, findings: [{ rule: "file-too-long", severity: "warn", path: "src/big.ts", detail: "612 lines; the limit is 500" }] } as const;

    expect(runLog(run({ status: "Finished", diffCheck: { files: 2, findings: [] }, lastActivityAt: at }))).toEqual([
      { at, kind: "Diff check", text: "Diff check: clean (2 files).", tone: "done" },
    ]);
    expect(runLog(run({ status: "Finished", diffCheck: warning }))).toEqual([{ kind: "Diff check", text: "Diff check: clean, 1 warning (1 file).", tone: "warning" }]);
    expect(runLog(run({ status: "Failed", diffCheck: failing, failure: "Its Diff check is not converging." }))).toEqual([
      { kind: "Diff check", text: "Diff check: 1 finding.", tone: "failed" },
      { kind: "Failed", text: "Its Diff check is not converging.", tone: "failed" },
    ]);
  });
});

/** Each step as "label:state", with a note after a slash. */
function steps(view: OrderView, newRuns?: Parameters<typeof orderPhaseSteps>[1]): string[] {
  return orderPhaseSteps(view, newRuns).map((step) => `${step.label}:${step.state}${step.note ? `/${step.note}` : ""}`);
}

describe("an Order's phases as steps", () => {
  it("marks the steps before the current one done and the rest waiting, leaving out Onboarding when there was none", () => {
    expect(steps(order({ phase: "Building" }))).toEqual([
      "Intake:done",
      "Grilling:done",
      "Spec Gate:done",
      "Building:current",
      "Verifying:waiting",
      "Merge Gate:waiting",
      "Done:waiting",
    ]);
  });

  it("shows Onboarding when the Order onboarded its repo", () => {
    expect(steps(order({ phase: "Onboarding" })).slice(0, 3)).toEqual(["Intake:done", "Onboarding:current", "Grilling:waiting"]);
    const onboarded = order({ phase: "Grilling", runs: [run({ role: "devops", status: "Finished" }), run()] });
    expect(steps(onboarded).slice(0, 3)).toEqual(["Intake:done", "Onboarding:done", "Grilling:current"]);
  });

  it("counts Ticketing and a pause for answers as Building, and the Retro as Done", () => {
    expect(steps(order({ phase: "Ticketing" }))[3]).toBe("Building:current");
    expect(steps(order({ phase: "Paused" }))[3]).toBe("Building:current/Paused for your answers");
    expect(steps(order({ phase: "Retro" })).at(-1)).toBe("Done:current/Retro");
    expect(steps(order({ phase: "Closed" }))).toEqual([
      "Intake:done",
      "Grilling:done",
      "Spec Gate:done",
      "Building:done",
      "Verifying:done",
      "Merge Gate:done",
      "Done:done",
    ]);
  });

  it("shows a hold on the current step: the Order's cap, a plan limit, Coding Hours or a queue", () => {
    const capped = order({ phase: "Grilling", hold: { reason: "OrderCap", since: "2026-12-04T10:00:00.000Z" } });
    expect(steps(capped)[1]).toBe("Grilling:current/On hold at its cap");
    expect(steps(order({ hold: { reason: "PlanLimit", since: "2026-12-04T10:00:00.000Z" } }))[3]).toBe("Building:current/On hold: plan limit");
    expect(steps(order({ hold: { reason: "ClaudeAccount", since: "2026-12-04T10:00:00.000Z" } }))[3]).toBe("Building:current/On hold: Claude account");
    expect(steps(order(), { state: "CodingHours", text: "Coding Hours until 19:00" })[3]).toBe("Building:current/Coding Hours until 19:00");
    expect(steps(order(), { state: "Open", text: "Runs may start" })[3]).toBe("Building:current");
    expect(steps(order({ phase: "Intake", queued: { since: "2026-12-04T10:00:00.000Z" } }))[0]).toBe("Intake:current/Queued behind the repo's other Orders");
  });

  it("says on Building what its Readiness checks still hold, after the Order's own hold", () => {
    const note = (fields: Partial<OrderView>) => orderPhaseSteps(order(fields)).find((step) => step.state === "current")?.note;
    const readiness = [{ targetRepo: "kobikis/example-app", runs: 1, state: "checking" as const }];
    expect(note({ readiness })).toBe("Waits for the Readiness check of kobikis/example-app");
    expect(note({ readiness: [{ ...readiness[0]!, state: "failed" }] })).toBe("Waits for your choice on the Readiness check of kobikis/example-app");
    expect(note({ readiness: [{ ...readiness[0]!, state: "failed" }, { ...readiness[0]!, targetRepo: "kobikis/example-api" }] })).toBe(
      "Waits for the Readiness check of kobikis/example-api and your choice on the Readiness check of kobikis/example-app",
    );
    expect(note({ readiness, hold: { reason: "OrderCap", since: "2026-12-04T10:00:00.000Z" } })).toBe("On hold at its cap");
    // The grilling goes on meanwhile.
    expect(note({ phase: "Grilling", readiness })).toBeUndefined();
  });

  it("ends an abandoned Order at Abandoned, with the steps it never finished skipped", () => {
    const abandoned = order({
      phase: "Abandoned",
      spec: { ticketId: "1", url: "https://github.com/kobikis/example-app/issues/1", title: "Dark mode", body: "…" },
    });
    expect(steps(abandoned)).toEqual([
      "Intake:done",
      "Grilling:done",
      "Spec Gate:skipped",
      "Building:skipped",
      "Verifying:skipped",
      "Merge Gate:skipped",
      "Abandoned:current",
    ]);
  });
});

const NO_COST = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 };

function order(fields: Partial<OrderView> = {}): OrderView {
  return {
    id: "order-1",
    request: "Add a dark mode toggle",
    targetRepo: "kobikis/example-app",
    targetRepos: [fields.targetRepo ?? "kobikis/example-app"],
    phase: "Building",
    createdAt: "2026-12-04T10:00:00.000Z",
    conversation: [],
    awaitingAnswer: false,
    runs: [],
    tickets: [],
    cost: { total: NO_COST, byRole: [] },
    costCapUsd: 20,
    ...fields,
  };
}

let nextRun = 0;
function run(fields: Partial<RunView> = {}): RunView {
  nextRun += 1;
  return { id: `run-${nextRun}`, role: "pm", status: "Running", ...fields };
}

function specGateItem(fields: Partial<Extract<InboxItem, { kind: "SpecGate" }>> = {}): InboxItem {
  return {
    kind: "SpecGate",
    id: "item-spec",
    openedAt: "2026-12-04T10:05:00.000Z",
    title: "Approve the spec: Dark mode",
    orderId: "order-1",
    spec: { ticketId: "1", url: "https://github.com/kobikis/example-app/issues/1", title: "Dark mode", body: "…" },
    ...fields,
  };
}

function questionItem(fields: Partial<Extract<InboxItem, { kind: "Question" }>> = {}): InboxItem {
  return {
    kind: "Question",
    id: "item-question",
    openedAt: "2026-12-04T10:10:00.000Z",
    title: "Answer the BACKEND Implementer of Ticket #3",
    orderId: "order-1",
    ticketId: "3",
    runId: "run-9",
    questions: [{ question: "Where should the choice be saved?" }],
    ...fields,
  };
}

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const order = (orderId: string) => foreman.orders().find((candidate) => candidate.id === orderId)!;
  return { ports, foreman, order };
}

async function started(result: Promise<{ ok: boolean; orderId?: string; error?: string }>): Promise<string> {
  const done = await result;
  if (!done.ok) throw new Error(done.error);
  return done.orderId!;
}

describe("where an Order came from", () => {
  it("is the UI for an Order started there, even once the Slack Surface gives it a thread", async () => {
    const { foreman, order } = await factory();
    const orderId = await started(foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" }));
    await foreman.execute({ type: "LinkSlackThread", orderId, slackThread: { channel: "CFACTORY", threadTs: "1.1" } });

    expect(orderOrigin(order(orderId))).toBe("UI");
  });

  it("is Slack for an Order started in a Slack thread", async () => {
    const { foreman, order } = await factory();
    const orderId = await started(
      foreman.execute({
        type: "StartOrder",
        request: "Fix the login redirect",
        targetRepo: "kobikis/example-app",
        slackThread: { channel: "CWORK", threadTs: "2.2" },
      }),
    );

    expect(orderOrigin(order(orderId))).toBe("Slack");
  });

  it("is the Assistant for an Order saved from an Assistant suggestion, before the Assistant moved to kobikis/qbot", () => {
    expect(orderOrigin(order({ startedFrom: "assistant" }))).toBe("Assistant");
  });
});

describe("what an Order waits on", () => {
  it("is the owner's answer to the PM's grilling round, answered from the Order itself", () => {
    const grilling = order({
      phase: "Grilling",
      awaitingAnswer: true,
      conversation: [
        { id: "1", at: "2026-12-04T10:01:00.000Z", author: "PM", text: "", round: { number: 1, questions: [{ number: 1, question: "Who?" }] } },
        { id: "2", at: "2026-12-04T10:02:00.000Z", author: "Owner", text: "Everyone", from: "ui" },
        { id: "3", at: "2026-12-04T10:03:00.000Z", author: "PM", text: "", round: { number: 2, questions: [{ number: 1, question: "Flag?" }] } },
      ],
    });

    expect(orderWaitingOn(grilling, [])).toEqual({
      on: "owner",
      title: "Answer the PM's grilling round 2",
      reason: "The PM waits for your answers before it writes the spec.",
      more: 0,
      answerHere: true,
    });
  });

  it("is the Order's oldest open Inbox item, with what its choices do, and how many more wait", () => {
    const gate = specGateItem();
    const other = specGateItem({ id: "other", orderId: "order-2" });
    const later = questionItem({ openedAt: "2026-12-04T11:00:00.000Z" });

    expect(orderWaitingOn(order({ phase: "SpecGate" }), [later, other, gate])).toEqual({
      on: "owner",
      title: "Approve the spec: Dark mode",
      reason: "Approve it, or reject it with a comment.",
      item: gate,
      more: 1,
      answerHere: false,
    });
  });

  it("is answered from the Order itself when it is the Order's one open Question", () => {
    const question = questionItem();
    expect(orderWaitingOn(order({ phase: "Paused" }), [question])).toMatchObject({ on: "owner", item: question, answerHere: true });
    expect(orderWaitingOn(order(), [question, questionItem({ id: "second" })])).toMatchObject({ item: question, more: 1, answerHere: false });
  });

  it("counts a plan-limit pause that holds the Order among its items", () => {
    const planLimit: InboxItem = {
      kind: "PlanLimit",
      id: "item-limit",
      openedAt: "2026-12-04T10:00:00.000Z",
      title: "Claude's plan limit paused 1 Order",
      resetsAt: "2026-12-04T15:45:00.000Z",
      resetKnown: true,
      message: "You've hit your session limit",
      orderIds: ["order-1"],
    };
    expect(orderWaitingOn(order({ hold: { reason: "PlanLimit", since: "2026-12-04T10:00:00.000Z" } }), [planLimit])).toMatchObject({
      on: "owner",
      title: "Claude's plan limit paused 1 Order",
      item: planLimit,
    });
  });

  it("is the Claude account item for an Order it holds, even before the PM's grilling round", () => {
    const account: InboxItem = {
      kind: "ClaudeAccount",
      id: "item-account",
      openedAt: "2026-12-04T10:00:00.000Z",
      title: "Claude's account refused the work: its credit ran out. 1 Order is held until you resume.",
      refusal: "credit",
      message: "Credit balance is too low",
      orderIds: ["order-1"],
    };
    const held = order({ phase: "Grilling", awaitingAnswer: true, hold: { reason: "ClaudeAccount", since: "2026-12-04T10:00:00.000Z" } });
    expect(orderWaitingOn(held, [account])).toMatchObject({ on: "owner", title: account.title, item: account, answerHere: false });
  });

  it("is the item that lifts a hold before the PM's grilling round, which can't go on while the Order is held", () => {
    const capItem: InboxItem = {
      kind: "OrderCap",
      id: "item-cap",
      orderId: "order-1",
      openedAt: "2026-12-04T10:05:00.000Z",
      title: "Continue past the $0.01 cap?",
      capUsd: 0.01,
      costUsd: 0.02,
    };
    const held = order({ phase: "Grilling", awaitingAnswer: true, hold: { reason: "OrderCap", since: "2026-12-04T10:05:00.000Z" } });
    expect(orderWaitingOn(held, [capItem])).toMatchObject({ on: "owner", title: "Continue past the $0.01 cap?", item: capItem, answerHere: false });
  });

  it("is nothing from the owner while Runs work, saying what works and what the next decision is", () => {
    const building = order({ runs: [run({ ticketId: "3", role: "backend" }), run({ ticketId: "4", role: "frontend" }), run({ status: "Finished" })] });
    expect(orderWaitingOn(building, [])).toEqual({
      on: "factory",
      title: "Nothing from you",
      reason: "2 Ticket Runs are working. The next decision is the Merge Gate, after Verifying.",
      more: 0,
      answerHere: false,
    });
    expect(orderWaitingOn(order({ phase: "Grilling", runs: [run()] }), []).reason).toBe(
      "The PM is working. The next decision is the Spec Gate, after grilling.",
    );
    expect(orderWaitingOn(order({ phase: "Verifying", runs: [run({ role: "verifier" })] }), []).reason).toBe(
      "The Verifier is working. The next decision is the Merge Gate.",
    );
    expect(orderWaitingOn(order({ phase: "Verifying", runs: [run({ role: "changelog" })] }), []).reason).toBe(
      "The changelog Run is working. The next decision is the Merge Gate.",
    );
  });

  it("counts a failed Readiness check that waits beside the PM's grilling round", () => {
    const failed = { kind: "ReadinessFailed", id: "item-readiness", openedAt: "2026-12-04T10:00:00.000Z", title: "Not ready", orderId: "order-1", targetRepo: "kobikis/example-app", part: "tests", problem: "its tests fail" } as InboxItem;
    expect(orderWaitingOn(order({ phase: "Grilling", awaitingAnswer: true }), [failed])).toMatchObject({ title: "Answer the PM", more: 1, answerHere: true });
  });

  it("says that a repo is being checked, or that Building waits for it", () => {
    const readiness = [{ targetRepo: "kobikis/example-app", runs: 1, state: "checking" as const }];
    expect(orderWaitingOn(order({ phase: "Grilling", runs: [run()], readiness }), []).reason).toBe(
      "The PM is working. Readiness check of kobikis/example-app under way. The next decision is the Spec Gate, after grilling.",
    );
    expect(orderWaitingOn(order({ readiness }), []).reason).toBe(
      "Building waits for the Readiness check of kobikis/example-app. The next decision is the Merge Gate, after Verifying.",
    );
  });

  it("says why a queued Order waits, and that the merge Gate waits for its Checks", () => {
    expect(orderWaitingOn(order({ phase: "Intake", queued: { since: "2026-12-04T10:00:00.000Z" } }), []).reason).toBe(
      "kobikis/example-app already has as many open Orders as Settings allow. It starts when one of them merges or is abandoned.",
    );
    const checking = order({
      phase: "MergeGate",
      mergeGate: { pullRequest: { number: "7", url: "https://github.com/kobikis/example-app/pull/7" }, checks: [], checking: true },
    });
    expect(orderWaitingOn(checking, []).reason).toBe("The PR's Checks are running. The Merge Gate opens when they finish.");
  });

  it("says a plan-limit hold lifts on its own when no Inbox item is left to act on", () => {
    expect(orderWaitingOn(order({ hold: { reason: "PlanLimit", since: "2026-12-04T10:00:00.000Z" } }), []).reason).toBe(
      "Claude's plan limit was reached. It starts no new Runs until the limit resets, then resumes on its own.",
    );
  });

  it("says Claude's account holds the Order until the owner resumes", () => {
    expect(orderWaitingOn(order({ hold: { reason: "ClaudeAccount", since: "2026-12-04T10:00:00.000Z" } }), []).reason).toBe(
      "Claude's account refused the work. It starts no new Runs until you fix the account and resume from the Inbox.",
    );
  });

  it("is nobody once the Order is closed or abandoned", () => {
    expect(orderWaitingOn(order({ phase: "Closed" }), [])).toMatchObject({ on: "nobody", title: "Nothing: the Order is closed" });
    expect(orderWaitingOn(order({ phase: "Abandoned" }), [specGateItem()])).toMatchObject({
      on: "nobody",
      title: "Nothing: the Order was abandoned",
    });
  });
});
