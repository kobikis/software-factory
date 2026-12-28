import { NO_CLAUDE_CREDENTIAL } from "@software-factory/agent-runner-sandcastle";
import type { InboxItem, OrderView, RunView } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { MAX_ROUNDS, scriptedOwner, type OwnersView } from "./scripted-owner.ts";

const run = (view: Partial<RunView> = {}): RunView => ({ id: "run-1", role: "pm", status: "WaitingOnOwner", ...view });

function order(view: Partial<OrderView> = {}): OrderView {
  return { id: "order-1", awaitingAnswer: false, conversation: [], runs: [], tickets: [], ...view } as unknown as OrderView;
}

/** An Order waiting on a grilling round. */
function grilling(round: Partial<NonNullable<OrderView["conversation"][number]["round"]>>): OrderView {
  return order({
    awaitingAnswer: true,
    runs: [run()],
    conversation: [
      { id: "1", at: "", author: "PM", text: "", round: { number: 1, questions: [{ number: 1, question: "An earlier one?", recommendedAnswer: "Not this" }] } },
      { id: "2", at: "", author: "PM", text: "", round: { number: 2, questions: [], ...round } },
    ],
  });
}

const item = (fields: object): InboxItem => ({ id: "item-1", openedAt: "", title: "The title", orderId: "order-1", ...fields }) as unknown as InboxItem;

const move = (view: Partial<OwnersView>) => scriptedOwner({ order: order(), inbox: [], capUsd: 15, atCap: false, answered: new Map(), failures: new Map(), ...view });

describe("the scripted owner", () => {
  it("does nothing while nothing waits", () => {
    expect(move({ order: order({ runs: [run({ status: "Running" })] }) })).toBeUndefined();
  });

  it("ends the run at its cap, whatever else waits but a refusal by Claude", () => {
    const [gate, credit] = [item({ kind: "MergeGate" }), item({ kind: "ClaudeAccount", message: "No credit" })];

    expect(move({ atCap: true })).toEqual({ ending: { kind: "stopped at its cap" } });
    expect(move({ atCap: true, inbox: [gate], order: grilling({}) })).toEqual({ ending: { kind: "stopped at its cap" } });
    expect(move({ atCap: true, inbox: [credit] })).toEqual({ ending: { kind: "refused by Claude", reason: "No credit" } });
  });

  it("answers a grilling round with each recommended answer, and has no preference where there is none", () => {
    const questions = [
      { number: 1, question: "Who for?", recommendedAnswer: "Everyone." },
      { number: 2, question: "Which colour?" },
      { number: 3, question: "When?", recommendedAnswer: " " },
    ];

    expect(move({ order: grilling({ questions }) })).toEqual({
      command: {
        type: "Answer",
        orderId: "order-1",
        text: "1. Everyone.\n2. No preference: use your own judgement and carry on.\n3. No preference: use your own judgement and carry on.",
        from: "ui",
      },
    });
    expect(move({ order: grilling({}) })).toMatchObject({ command: { type: "Answer", text: "No preference: use your own judgement and carry on." } });
  });

  it("declines a repo that a grilling round proposes adding", () => {
    expect(move({ order: grilling({ proposedRepo: { targetRepo: "acme/other" } }) })).toMatchObject({ command: { type: "Answer", proposedRepo: "decline" } });
  });

  it.each(["Question", "SeamCheck"])("answers a %s with the recommended answers", (kind) => {
    const asked = item({ kind, runId: "run-1", questions: [{ question: "Where?", recommendedAnswer: "In the API." }, { question: "How?" }] });

    expect(move({ inbox: [asked] })).toEqual({
      command: { type: "AnswerQuestion", itemId: "item-1", text: "1. In the API.\n2. No preference: use your own judgement and carry on.", from: "ui" },
    });
  });

  it("ends the run, naming the question, when one Run keeps asking", () => {
    const questions = [{ number: 1, question: "Are you sure?" }];
    const ending = { ending: { kind: "ended early", reason: expect.stringMatching(/asked more than 20 times.*Are you sure\?/) } };

    expect(move({ order: grilling({ questions }), answered: new Map([["run-1", MAX_ROUNDS]]) })).toEqual(ending);
    expect(move({ inbox: [item({ kind: "Question", runId: "run-1", questions })], answered: new Map([["run-1", MAX_ROUNDS]]) })).toEqual(ending);
    expect(move({ order: grilling({ questions }), answered: new Map([["run-1", MAX_ROUNDS - 1], ["run-2", MAX_ROUNDS]]) })).toHaveProperty("command");
  });

  it("approves the spec with the run's own cap", () => {
    expect(move({ inbox: [item({ kind: "SpecGate" })] })).toEqual({ command: { type: "ResolveInboxItem", itemId: "item-1", decision: "approve", capUsd: 15, from: "ui" } });
  });

  it.each(["CredentialRequest", "BrainChange"])("refuses a %s, and the Order goes on", (kind) => {
    expect(move({ inbox: [item({ kind, runId: "run-1" })] })).toMatchObject({ command: { type: "ResolveInboxItem", itemId: "item-1", decision: "reject" } });
  });

  it("goes on without a passing Readiness check: the task's own tests decide its score", () => {
    expect(move({ inbox: [item({ kind: "ReadinessFailed", targetRepo: "local/one" })] })).toEqual({
      command: { type: "ResolveInboxItem", itemId: "item-1", decision: "reject", from: "ui" },
    });
  });

  it.each([
    [{ kind: "MergeGate" }, { kind: "finished" }],
    [{ kind: "OrderCap" }, { kind: "stopped at its cap" }],
    [{ kind: "ClaudeAccount", message: "Credit balance is too low" }, { kind: "refused by Claude", reason: "Credit balance is too low" }],
    [{ kind: "PlanLimit", message: "You've hit your limit" }, { kind: "refused by Claude", reason: "You've hit your limit" }],
    [{ kind: "SandboxGatewayDown", reason: "The port is taken" }, { kind: "not run", reason: "The port is taken" }],
    [{ kind: "SandboxBuildFailed" }, { kind: "not run", reason: "The title" }],
    [{ kind: "SandboxDockerfileOldForm" }, { kind: "not run", reason: "The title" }],
  ])("ends the run on %j", (fields, ending) => {
    expect(move({ inbox: [item(fields)] })).toEqual({ ending });
  });

  it.each([
    [{ kind: "VerifyingEscalation" }, /stopped on Verifying: The title$/],
    [{ kind: "FailedTicket", ticketId: "3", attempts: [{ runId: "a", attempt: 1, reason: "The tests fail." }] }, /stopped on Failed Ticket: The title \(The tests fail\.\)$/],
    [{ kind: "Onboarding" }, /stopped on Onboarding: The title$/],
    [{ kind: "MonthlyCeiling" }, /stopped on Monthly ceiling: The title$/],
    [{ kind: "CreateRepo" }, /stopped on New repo: The title$/],
    [{ kind: "McpAsk" }, /stopped on MCP call: The title$/],
  ])("ends the run as not solved, naming the item, on one it has no rule for: %j", (fields, reason) => {
    expect(move({ inbox: [item(fields)] })).toEqual({ ending: { kind: "ended early", reason: expect.stringMatching(reason) } });
  });

  it.each([
    ["RunFailed", { runId: "run-9", reason: "No space left" }, { role: "pm" }],
    ["FailedTicket", { ticketId: "3", attempts: [] }, { ticketId: "3", role: "backend" }],
    ["VerifierFailed", { reason: "No space left" }, { role: "verifier" }],
  ])("doesn't blame the side for a %s that came from a sandbox or a missing credential", (kind, fields, itsRun) => {
    const runs = [run({ id: "run-8", status: "Failed", ...itsRun }), run({ id: "run-9", status: "Failed", ...itsRun }), run({ id: "run-10", status: "Failed", role: "backend", ticketId: "other" })];
    const ended = (failure: object) => move({ order: order({ runs }), inbox: [item({ kind, ...fields })], failures: new Map([["run-9", { reason: "No space left", ...failure }]]) });

    expect(ended({ sandbox: true })).toEqual({ ending: { kind: "not run", reason: "No space left" } });
    expect(ended({ gatewayDown: true })).toEqual({ ending: { kind: "not run", reason: "No space left" } });
    expect(ended({ reason: NO_CLAUDE_CREDENTIAL })).toEqual({ ending: { kind: "refused by Claude", reason: NO_CLAUDE_CREDENTIAL } });
    expect(ended({})).toMatchObject({ ending: { kind: "ended early" } });
  });

  it("ends rather than answers when both wait, and puts what isn't the side's doing first", () => {
    const spec = item({ kind: "SpecGate" });
    const cap = item({ kind: "OrderCap" });
    const gate = item({ kind: "MergeGate" });
    const failed = item({ kind: "FailedTicket", ticketId: "3", attempts: [] });
    const refused = item({ kind: "ClaudeAccount", message: "No credit" });
    const kind = (...inbox: InboxItem[]) => {
      const moved = move({ inbox });
      return moved !== undefined && "ending" in moved ? moved.ending.kind : undefined;
    };

    expect(kind(spec, cap)).toBe("stopped at its cap");
    // It reached the Gate over its cap: that is still a stop.
    expect(kind(gate, cap)).toBe("stopped at its cap");
    expect(kind(failed, cap, refused)).toBe("refused by Claude");
    expect(kind(failed, item({ kind: "SandboxGatewayDown", reason: "down" }))).toBe("not run");
  });
});
