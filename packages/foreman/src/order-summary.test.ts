import { describe, expect, it } from "vitest";
import type { InboxItem, OrderView, RunView, TicketView } from "./index.ts";
import { boardColumns, groupOrders, isOpenOrder, orderAge, summarizeOrder } from "./order-summary.ts";

const NO_COST = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 };

let nextId = 0;
function order(fields: Partial<OrderView> = {}): OrderView {
  nextId += 1;
  return {
    id: `order-${nextId}`,
    request: `Request ${nextId}`,
    targetRepo: "kobikis/turncall",
    targetRepos: [fields.targetRepo ?? "kobikis/turncall"],
    phase: "Building",
    createdAt: "2026-12-01T10:00:00.000Z",
    conversation: [],
    awaitingAnswer: false,
    runs: [],
    tickets: [],
    cost: { total: NO_COST, byRole: [] },
    costCapUsd: 20,
    ...fields,
  };
}

function ticket(id: string, state: TicketView["state"], fields: Partial<TicketView> = {}): TicketView {
  return { id, targetRepo: "kobikis/turncall", title: `Ticket ${id}`, roles: ["backend"], blockedBy: [], state, ...fields };
}

function run(fields: Partial<RunView>): RunView {
  return { id: `run-${Math.random()}`, role: "backend", status: "Running", ...fields };
}

function item(fields: Record<string, unknown>): InboxItem {
  return { id: `item-${Math.random()}`, openedAt: "2026-12-01T11:00:00.000Z", title: "Do something", ...fields } as unknown as InboxItem;
}

const PR = { number: 7, url: "https://github.com/kobikis/turncall/pull/7", title: "Order", branch: "factory/order-1/integration" };
const check = (state: "pending" | "passed" | "failed") => ({ name: `check-${Math.random()}`, state });

const detail = (o: OrderView, inbox: readonly InboxItem[] = []) => summarizeOrder(o, inbox).detail;
const group = (o: OrderView, inbox: readonly InboxItem[] = []) => summarizeOrder(o, inbox).group;

describe("which group an Order is in", () => {
  it("puts an Order with an open Inbox item, or waiting on a grilling answer, under Needs you", () => {
    const gated = order({ phase: "SpecGate" });
    expect(group(gated, [item({ kind: "SpecGate", orderId: gated.id })])).toBe("NeedsYou");
    expect(group(order({ phase: "Grilling", awaitingAnswer: true }))).toBe("NeedsYou");
    const planLimited = order({ hold: { reason: "PlanLimit", since: "2026-12-01T10:00:00.000Z" } });
    expect(group(planLimited, [item({ kind: "PlanLimit", orderIds: [planLimited.id] })])).toBe("NeedsYou");
  });

  it("ignores other Orders' items and resolved ones", () => {
    const o = order();
    expect(group(o, [item({ kind: "SpecGate", orderId: "someone-else" })])).toBe("Working");
    expect(group(o, [item({ kind: "SpecGate", orderId: o.id, resolution: { outcome: "Approved" } })])).toBe("Working");
  });

  it("puts merged, closed and abandoned Orders under Done, and the rest under Working", () => {
    expect(group(order({ phase: "Retro" }))).toBe("Done");
    expect(group(order({ phase: "Closed" }))).toBe("Done");
    expect(group(order({ phase: "Abandoned" }))).toBe("Done");
    for (const phase of ["Intake", "Onboarding", "Grilling", "Ticketing", "Building", "Paused", "Verifying", "MergeGate"] as const) {
      expect(group(order({ phase }))).toBe("Working");
    }
  });

  it("counts an Order open exactly while it isn't Done: a merged Order in its Retro is done", () => {
    for (const phase of ["Retro", "Closed", "Abandoned"] as const) expect(isOpenOrder(order({ phase }))).toBe(false);
    expect(isOpenOrder(order({ phase: "MergeGate" }))).toBe(true);
  });

  it("groups Orders newest first within each group", () => {
    const old = order({ createdAt: "2026-11-01T10:00:00.000Z" });
    const recent = order({ createdAt: "2026-12-02T10:00:00.000Z" });
    const done = order({ phase: "Closed" });
    const groups = groupOrders([old, done, recent], []);
    expect(groups.Working.map((s) => s.order.id)).toEqual([recent.id, old.id]);
    expect(groups.Done.map((s) => s.order.id)).toEqual([done.id]);
    expect(groups.NeedsYou).toEqual([]);
  });
});

describe("what's happening, when the Order needs the owner", () => {
  it("names the item waiting on the owner", () => {
    const o = order({ phase: "MergeGate", tickets: [ticket("4", "Done")] });
    const cases: [Record<string, unknown>, string][] = [
      [{ kind: "SpecGate" }, "Spec Gate · spec ready to approve"],
      [{ kind: "MergeGate", pullRequest: PR, checks: [check("passed"), check("passed"), check("passed")] }, "Merge Gate · 3 of 3 Checks passed"],
      [{ kind: "MergeGate", pullRequest: PR, checks: [check("passed"), check("failed")] }, "Merge Gate · 1 of 2 Checks passed"],
      [{ kind: "MergeGate", pullRequest: PR, checks: [] }, "Merge Gate · ready to merge"],
      [{ kind: "Question", ticketId: "4", runId: "r", questions: [] }, "Ticket #4 · Question waiting on your answer"],
      [{ kind: "SeamCheck", runId: "r", questions: [] }, "Spec · seam check waiting on your answer"],
      [{ kind: "Onboarding", targetRepo: "kobikis/turncall", summary: "" }, "Onboarding · ready to approve"],
      [{ kind: "BrainChange" }, "Brain change · waiting on your approval"],
      [{ kind: "OrderCap", costUsd: 20.5, capUsd: 20 }, "On hold · reached its $20.00 cap"],
      [{ kind: "FailedTicket", ticketId: "4", attempts: [{}, {}, {}] }, "Ticket #4 · failed 3 attempts"],
      [{ kind: "VerifyingEscalation", failedRounds: 3, passed: 4, scenarioCount: 6 }, "Verifying · 3 rounds failed, 4 of 6 Holdout Scenarios passed"],
      [{ kind: "VerifierFailed", round: 2, attempts: 3, reason: "stalled" }, "Verifying · the Verifier failed round 2"],
      [{ kind: "RunFailed", step: "spec", runId: "r", role: "pm", reason: "boom", lastActivity: [] }, "Run failed · the PM Run failed while writing the spec"],
      [
        { kind: "CredentialRequest", runId: "r", targetRepo: "kobikis/turncall", secrets: ["STRIPE_KEY", "DB_URL"], reason: "" },
        "Real credentials requested · STRIPE_KEY, DB_URL",
      ],
      [{ kind: "CreateRepo", targetRepo: "kobikis/new-thing" }, "New repo · kobikis/new-thing doesn't exist yet"],
      [{ kind: "DeliveryRefused", branch: "factory/order-1", reason: "checked out", tries: 2, nextTryAt: "" }, "Delivery refused · trying again"],
    ];
    for (const [fields, expected] of cases) {
      expect(detail(o, [item({ orderId: o.id, ...fields })])).toBe(expected);
    }
    expect(detail(o, [item({ kind: "PlanLimit", orderIds: [o.id], resetsAt: "", resetKnown: true, message: "" })])).toBe("On hold · plan limit");
    const account = item({ kind: "ClaudeAccount", orderIds: [o.id], refusal: "credit", message: "Credit balance is too low" });
    expect(detail(o, [account])).toBe("On hold · Claude's account refused the work");
    expect(group(o, [account])).toBe("NeedsYou");
  });

  it("picks the oldest of several items", () => {
    const o = order({ phase: "Building" });
    const newer = item({ kind: "BrainChange", orderId: o.id, openedAt: "2026-12-02T10:00:00.000Z" });
    const older = item({ kind: "Question", orderId: o.id, ticketId: "2", openedAt: "2026-12-01T10:00:00.000Z" });
    expect(detail(o, [newer, older])).toBe("Ticket #2 · Question waiting on your answer");
  });

  it("names the grilling round waiting on the owner's answer", () => {
    expect(detail(order({ phase: "Grilling", awaitingAnswer: true, conversation: [pmRound(1), pmRound(2)] }))).toBe("Waiting on your answer to round 2");
  });
});

describe("what's happening, phase by phase", () => {
  it("says a new Order is starting, or queued behind the repo's other Orders", () => {
    expect(detail(order({ phase: "Intake" }))).toBe("Starting");
    expect(detail(order({ phase: "Intake", queued: { since: "2026-12-01T10:00:00.000Z" } }))).toBe("Queued behind other Orders on kobikis/turncall");
  });

  it("says the Target Repo is being onboarded", () => {
    expect(detail(order({ phase: "Onboarding", targetRepo: "local/notes" }))).toBe("Onboarding local/notes");
  });

  it("says how far grilling has got while the PM works", () => {
    expect(detail(order({ phase: "Grilling" }))).toBe("PM reading the request");
    expect(detail(order({ phase: "Grilling", conversation: [pmRound(1), pmRound(2)] }))).toBe("PM grilling · 2 rounds answered");
  });

  it("says the spec waits at the Spec Gate, and Tickets are being cut", () => {
    expect(detail(order({ phase: "SpecGate" }))).toBe("Spec Gate · spec ready to approve");
    expect(detail(order({ phase: "Ticketing" }))).toBe("PM cutting Tickets");
    const planned = { key: "T1", repo: "kobikis/turncall", title: "The toggle", body: "A toggle.", roles: ["frontend"], risk: "low", areas: [], touches: [], blockedBy: [] } as const;
    expect(detail(order({ phase: "Ticketing", planning: "small", smallOrderPlan: { spec: "# Toggle", ticket: planned } }))).toBe("Small Order · its one Ticket waits for the tracker");
    // Feedback at its merge Gate is cut by the PM, as for any Order.
    expect(detail(order({ phase: "Ticketing", planning: "small" }))).toBe("PM cutting Tickets");
  });

  it("names the one Run working on a Ticket while Building", () => {
    const building = order({
      tickets: [ticket("3", "Done"), ticket("4", "Running")],
      runs: [run({ ticketId: "3", status: "Finished" }), run({ ticketId: "4", role: "backend", attempt: 2 })],
    });
    expect(detail(building)).toBe("Ticket #4 · backend Implementer, attempt 2");
    const reviewing = order({ tickets: [ticket("4", "InReview")], runs: [run({ ticketId: "4", role: "frontend", reviewer: true })] });
    expect(detail(reviewing)).toBe("Ticket #4 · frontend Reviewer, attempt 1");
    const lens = order({ tickets: [ticket("4", "InReview")], runs: [run({ ticketId: "4", role: "security", reviewer: true, lens: "security" })] });
    expect(detail(lens)).toBe("Ticket #4 · security Lens, attempt 1");
  });

  it("counts several working Runs and names their Tickets", () => {
    const busy = order({
      tickets: [ticket("2", "Running"), ticket("3", "InReview")],
      runs: [run({ ticketId: "2" }), run({ ticketId: "3", reviewer: true }), run({ ticketId: "3", role: "frontend", reviewer: true })],
    });
    expect(detail(busy)).toBe("3 Runs working · Tickets #2, #3");
  });

  it("says what Building waits for when no Run is working", () => {
    expect(detail(order({ tickets: [ticket("5", "Retrying", { failures: 1 })] }))).toBe("Ticket #5 · retrying after a failed attempt");
    expect(detail(order({ tickets: [ticket("5", "Ready"), ticket("6", "Blocked")] }))).toBe("Waiting for a free Run");
    expect(detail(order({ phase: "Paused", tickets: [ticket("5", "NeedsInfo")] }))).toBe("Paused · every Ticket waits on your answer");
  });

  it("says an Order is on hold, before what its phase is doing", () => {
    const since = "2026-12-01T10:00:00.000Z";
    expect(detail(order({ hold: { reason: "OrderCap", since } }))).toBe("On hold · reached its $20.00 cap");
    expect(detail(order({ hold: { reason: "PlanLimit", since } }))).toBe("On hold · plan limit");
    expect(detail(order({ hold: { reason: "ClaudeAccount", since } }))).toBe("On hold · Claude's account refused the work");
  });

  it("names the Verifying round", () => {
    expect(detail(order({ phase: "Verifying" }))).toBe("Verifying · starting the Verifier");
    expect(detail(order({ phase: "Verifying", holdout: { path: "h", scenarioCount: 6, rounds: [{ number: 1 }, { number: 2 }] } }))).toBe(
      "Verifying · round 2",
    );
  });

  it("says the Merge Gate waits on Checks, or is opening its pull request", () => {
    const pullRequest = PR as unknown as NonNullable<OrderView["mergeGate"]>["pullRequest"];
    expect(detail(order({ phase: "MergeGate" }))).toBe("Merge Gate · opening the pull request");
    expect(detail(order({ phase: "MergeGate", mergeGate: { pullRequest, checks: [check("passed"), check("pending")], checking: true } }))).toBe(
      "Merge Gate · waiting on Checks, 1 of 2 Checks passed",
    );
  });

  it("says a merged Order is merged, with its Tickets and Holdout Scenarios", () => {
    expect(detail(order({ phase: "Retro" }))).toBe("Merged · writing the Retro");
    const rounds = [{ number: 1, results: [{ scenarioId: "H1", passed: true, evidence: "" }, { scenarioId: "H2", passed: false, evidence: "" }] }];
    const merged = order({ phase: "Closed", tickets: [ticket("1", "Done"), ticket("2", "Done")], holdout: { path: "h", scenarioCount: 2, rounds } });
    expect(detail(merged)).toBe("Merged · 2 Tickets · 1 of 2 Holdout Scenarios passed");
    expect(detail(order({ phase: "Closed", tickets: [ticket("1", "Done")] }))).toBe("Merged · 1 Ticket");
  });

  it("says an abandoned Order was abandoned, and how far it got", () => {
    expect(detail(order({ phase: "Abandoned" }))).toBe("Abandoned");
    expect(detail(order({ phase: "Abandoned", tickets: [ticket("1", "Done"), ticket("2", "Stopped")] }))).toBe("Abandoned · 1 of 2 Tickets done");
  });
});

describe("an Order's Readiness checks", () => {
  const A = "kobikis/turncall";
  const B = "kobikis/turncall-charts";
  const repo = (targetRepo: string, state: "checking" | "failed" | "allowed") => ({ targetRepo, runs: 1, state });
  const failed = (o: OrderView, fields: Record<string, unknown> = {}) =>
    item({ kind: "ReadinessFailed", orderId: o.id, title: `${A} isn't ready to build on: its tests fail`, ...fields });

  it("are named after what the Order does while its repos are checked", () => {
    expect(detail(order({ phase: "Grilling", readiness: [repo(A, "checking")] }))).toBe(`PM reading the request · Readiness check of ${A} under way`);
    expect(detail(order({ phase: "Grilling", awaitingAnswer: true, readiness: [repo(A, "checking"), repo(B, "checking")] }))).toBe(
      `Waiting on your answer to round 0 · Readiness checks of ${A} and ${B} under way`,
    );
  });

  it("are what Building waits for", () => {
    const waiting = order({ tickets: [ticket("3", "Ready")], readiness: [repo(A, "checking"), repo(B, "allowed")] });
    expect(detail(waiting)).toBe(`Building waits for the Readiness check of ${A}`);
    expect(group(waiting)).toBe("Working");
  });

  it("need the owner once one failed, whose item the row links to", () => {
    const o = order({ readiness: [repo(A, "failed"), repo(B, "checking")] });
    const readinessItem = failed(o);
    const summary = summarizeOrder(o, [readinessItem]);
    expect(summary).toMatchObject({ group: "NeedsYou", detail: `Readiness check · ${A} isn't ready to build on: its tests fail · Building waits for the Readiness check of ${B}` });
    expect(summary.readinessItem).toBe(readinessItem);
    expect(summarizeOrder(order(), []).readinessItem).toBeUndefined();
  });

  it("aren't hidden by an older item of the Order's", () => {
    const o = order({ phase: "SpecGate", readiness: [repo(A, "failed")] });
    const gate = item({ kind: "SpecGate", orderId: o.id });
    expect(detail(o, [gate, failed(o, { openedAt: "2026-12-01T12:00:00.000Z" })])).toBe(`Spec Gate · spec ready to approve · Readiness check of ${A} waits for your choice`);
  });

  it("say nothing of an Order that is over", () => {
    expect(detail(order({ phase: "Abandoned", readiness: [repo(A, "checking")] }))).toBe("Abandoned");
    expect(detail(order({ phase: "Closed", readiness: [repo(A, "failed")] }))).toBe("Merged · 0 Tickets");
  });
});

describe("the board", () => {
  const columns = (orders: OrderView[]) => boardColumns(orders, []).map((column) => [column.label, column.orders.map((s) => s.order.phase)]);

  it("has a column per phase from Grilling to the Merge Gate, even when empty, and leaves Done Orders off", () => {
    expect(columns([order({ phase: "Closed" }), order({ phase: "Abandoned" }), order({ phase: "Retro" })])).toEqual([
      ["Grilling", []],
      ["Spec Gate", []],
      ["Building", []],
      ["Verifying", []],
      ["Merge Gate", []],
    ]);
  });

  it("adds Intake and Onboarding when an Order is in them, and puts Ticketing and Paused Orders under Building", () => {
    expect(
      columns([order({ phase: "Onboarding" }), order({ phase: "Intake" }), order({ phase: "Ticketing" }), order({ phase: "Paused" }), order({ phase: "MergeGate" })]),
    ).toEqual([
      ["Intake", ["Intake"]],
      ["Onboarding", ["Onboarding"]],
      ["Grilling", []],
      ["Spec Gate", []],
      ["Building", ["Ticketing", "Paused"]],
      ["Verifying", []],
      ["Merge Gate", ["MergeGate"]],
    ]);
  });

  it("keeps an Order that needs the owner in its phase's column", () => {
    const gated = order({ phase: "SpecGate" });
    const specGate = boardColumns([gated], [item({ kind: "SpecGate", orderId: gated.id })]).find((column) => column.orders.length > 0);
    expect(specGate?.label).toBe("Spec Gate");
    expect(specGate?.orders.map((s) => [s.group, s.detail])).toEqual([["NeedsYou", "Spec Gate · spec ready to approve"]]);
  });
});

describe("the phase as a badge shows it", () => {
  it("spells out the gates and says merged Orders are merged", () => {
    expect(summarizeOrder(order({ phase: "SpecGate" }), []).phaseLabel).toBe("Spec Gate");
    expect(summarizeOrder(order({ phase: "MergeGate" }), []).phaseLabel).toBe("Merge Gate");
    expect(summarizeOrder(order({ phase: "Retro" }), []).phaseLabel).toBe("Merged");
    expect(summarizeOrder(order({ phase: "Closed" }), []).phaseLabel).toBe("Merged");
    expect(summarizeOrder(order({ phase: "Abandoned" }), []).phaseLabel).toBe("Abandoned");
    expect(summarizeOrder(order({ phase: "Ticketing" }), []).phaseLabel).toBe("Ticketing");
  });
});

describe("an Order's age", () => {
  const now = new Date("2026-12-04T12:00:00.000Z");
  it("is short: minutes, hours, then days", () => {
    expect(orderAge("2026-12-04T11:59:40.000Z", now)).toBe("now");
    expect(orderAge("2026-12-04T11:48:00.000Z", now)).toBe("12m");
    expect(orderAge("2026-12-04T10:30:00.000Z", now)).toBe("1h");
    expect(orderAge("2026-12-02T09:00:00.000Z", now)).toBe("2d");
  });
});

function pmRound(number: number) {
  return { id: String(number), at: "", author: "PM" as const, text: "", round: { number, questions: [] } };
}
