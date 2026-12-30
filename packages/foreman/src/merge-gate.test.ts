import { describe, expect, it } from "vitest";
import { createForeman, DEFAULT_RECONCILE_EVERY_MS, ONBOARDING_FILES, type ForemanEvent, type ForemanOptions, type InboxItem } from "./index.ts";
import { CANNED_RUN_RECIPE, cannedCost, cannedVerdict, createFakePorts, InMemoryTracker, type FakePorts } from "./fakes/index.ts";
import { CHECKS_POLL_MS, CHECKS_SETTLE_MS, CHECKS_TIMEOUT_MS } from "./merge-gate.ts";

const REPO = "kobikis/example-app";
const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];

type MergeGateItem = Extract<InboxItem, { kind: "MergeGate" }>;

function factory(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

type Factory = ReturnType<typeof factory>;

/** The latest Run started for the Order. */
function lastRunOf({ ports }: Factory, orderId: string) {
  return ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
}

/** Starts an Order and takes it through grilling and the spec Gate, to its Tickets. */
async function ticketedOrder(context: Factory, request = "Add a dark mode toggle", tickets = TICKETS) {
  const { ports, foreman } = context;
  const started = await foreman.execute({ type: "StartOrder", request, targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, SPEC);
  const specGate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, "```json\n" + JSON.stringify(tickets) + "\n```");
  return { orderId, order };
}

/** Builds every Ticket that is Running, each committing one file on its own branch. */
async function buildRunningTickets(context: Factory, orderId: string, files?: Readonly<Record<string, string>>) {
  const { ports, foreman } = context;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  for (const ticket of order().tickets.filter((candidate) => candidate.state === "Running")) {
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(REPO, branch, `Work on ${ticket.title}`, files ?? { [`src/ticket-${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
    await ports.agentRunner.reportCost(ticket.runId!, cannedCost(0.5));
    await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
  }
}

/** The Verifier passes every Holdout Scenario. */
async function passVerifying(context: Factory, orderId: string) {
  const run = lastRunOf(context, orderId);
  expect(run.request.role).toBe("verifier");
  await context.ports.agentRunner.finish(run.runId, cannedVerdict(run.request.prompt));
}

/** An Order taken all the way to its merge Gate. */
async function atMergeGate(context: Factory, request = "Add a dark mode toggle", files?: Readonly<Record<string, string>>) {
  const order = await ticketedOrder(context, request);
  await buildRunningTickets(context, order.orderId, files);
  await passVerifying(context, order.orderId);
  return order;
}

function gateOf({ foreman }: Factory, orderId: string): MergeGateItem | undefined {
  return foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId);
}

describe("The merge Gate", () => {
  it("opens one PR from the Integration Branch to main, and shows it with its Checks, Holdout evidence and Cost", async () => {
    const context = factory();
    const { ports } = context;
    const { orderId, order } = await atMergeGate(context);

    const branch = `factory/order-${orderId.slice(0, 8)}/integration`;
    expect(order().phase).toBe("MergeGate");
    expect(ports.repoHost.pullRequests).toEqual([
      expect.objectContaining({ targetRepo: REPO, branch, state: "open", title: "Dark mode toggle" }),
    ]);
    const pr = ports.repoHost.pullRequests[0]!;
    expect(pr.body).toContain(order().spec!.url);
    expect(pr.body).toContain("3 of 3 Holdout Scenarios pass");
    expect(order().mergeGate).toEqual({ pullRequest: { number: pr.number, url: pr.url }, checks: [], checking: false, head: expect.any(String) });

    const gate = gateOf(context, orderId)!;
    expect(gate).toMatchObject({
      kind: "MergeGate",
      title: "Merge Dark mode toggle into main",
      pullRequest: { number: pr.number, url: pr.url },
      checks: [],
      holdout: { passed: 3, scenarioCount: 3 },
      cost: order().cost.total,
    });
    expect(gate.holdout.results.map((result) => result.scenarioId)).toEqual(["H1", "H2", "H3"]);
    expect(gate.cost.estimatedUsd).toBeGreaterThan(0);
    // How big the PR is, as the host reports it: one Ticket's one-line file.
    expect(gate.changeSize).toEqual({ files: 1, insertions: 1, deletions: 0 });
    // Nothing reached main: only the owner's approval merges.
    expect(pr.state).toBe("open");
  });

  it("waits for the PR's pending Checks before it opens", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.setCi(REPO, [{ name: "test", state: "pending" }]);
    const { orderId, order } = await atMergeGate(context);

    expect(gateOf(context, orderId)).toBeUndefined();
    expect(order().mergeGate).toMatchObject({ checks: [{ name: "test", state: "pending" }], checking: true });
    await ports.clock.advance(30_000);
    expect(gateOf(context, orderId)).toBeUndefined();

    ports.repoHost.setChecks(REPO, "1", [{ name: "test", state: "failed", url: "https://ci/1" }]);
    await ports.clock.advance(30_000);

    expect(order().mergeGate).toMatchObject({ checks: [{ name: "test", state: "failed" }], checking: false });
    expect(gateOf(context, orderId)?.checks).toEqual([{ name: "test", state: "failed", url: "https://ci/1" }]);
    expect(order().conversation.at(-1)!.text).toBe("The merge Gate is open: PR #1 has 0 of 1 Checks pass, 1 failed.");
  });

  it("waits out a settle window after the push, so an early rollup with an unrelated status doesn't open it (turncall#576)", async () => {
    const context = factory();
    const { ports } = context;
    // Right after the push GitHub holds only a docs deployment's status; the commit's own CI isn't registered yet.
    ports.repoHost.reportHeads(REPO);
    ports.repoHost.setCi(REPO, [{ name: "Mintlify Deployment", state: "passed" }]);
    const { orderId, order } = await atMergeGate(context);

    expect(gateOf(context, orderId)).toBeUndefined();
    expect(order().mergeGate).toMatchObject({ checking: true, head: expect.any(String) });

    ports.repoHost.setChecks(REPO, "1", [
      { name: "Mintlify Deployment", state: "passed" },
      { name: "test", state: "failed", url: "https://ci/test" },
      { name: "dco", state: "failed", url: "https://ci/dco" },
    ]);
    await ports.clock.advance(CHECKS_SETTLE_MS - 1);
    expect(gateOf(context, orderId)).toBeUndefined();
    await ports.clock.advance(1);

    expect(gateOf(context, orderId)?.checks.map((check) => [check.name, check.state])).toEqual([
      ["Mintlify Deployment", "passed"],
      ["test", "failed"],
      ["dco", "failed"],
    ]);
    expect(order().conversation.at(-1)!.text).toBe("The merge Gate is open: PR #1 has 1 of 3 Checks pass, 2 failed.");
  });

  it("waits out the settle window on an empty rollup, then opens showing no Checks", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.reportHeads(REPO);
    const { orderId, order } = await atMergeGate(context);

    expect(gateOf(context, orderId)).toBeUndefined();
    await ports.clock.advance(CHECKS_SETTLE_MS - 1);
    expect(gateOf(context, orderId)).toBeUndefined();
    await ports.clock.advance(1);

    expect(gateOf(context, orderId)?.checks).toEqual([]);
    expect(order().conversation.at(-1)!.text).toBe("The merge Gate is open: PR #1 has no Checks.");
  });

  it("keeps waiting while the host still reads Checks on the commit before the push", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.reportHeads(REPO);
    const { orderId, order } = await atMergeGate(context);

    // The PR's head hasn't moved to the pushed commit yet: what the host reads belongs to the old one.
    ports.repoHost.setChecks(REPO, "1", [{ name: "test", state: "passed" }], "0ld0ld0");
    await ports.clock.advance(CHECKS_SETTLE_MS + CHECKS_POLL_MS);
    expect(gateOf(context, orderId)).toBeUndefined();
    expect(order().mergeGate).toMatchObject({ checks: [], checking: true });

    ports.repoHost.setChecks(REPO, "1", [{ name: "test", state: "failed" }]);
    await ports.clock.advance(CHECKS_POLL_MS);
    expect(gateOf(context, orderId)?.checks).toEqual([{ name: "test", state: "failed" }]);
  });

  it("merges the PR into main when the owner approves, and the Order moves on to Retro", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, order } = await atMergeGate(context);

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, orderId)!.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(order().phase).toBe("Retro");
    expect(foreman.inbox()).toEqual([]);
    expect(order().conversation.at(-1)).toMatchObject({ text: "PR #1 is merged into main.", from: "slack" });
    // The Order's work is on main now: its Integration Branch has nothing main lacks.
    expect(await ports.repo.log(REPO, order().integrationBranch!)).toEqual([]);
  });

  it("stays open, and says why, when the host won't merge the PR", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, order } = await atMergeGate(context);
    ports.repoHost.refuseMerge("1", "Required status check \"test\" is failing.");
    const gate = gateOf(context, orderId)!;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: false, error: 'Couldn\'t merge PR #1: Required status check "test" is failing.' });
    expect(order().phase).toBe("MergeGate");
    expect(gateOf(context, orderId)?.id).toBe(gate.id);
  });

  it("needs a comment and a choice of Building or Grilling to reject", async () => {
    const context = factory();
    const { foreman } = context;
    const { orderId } = await atMergeGate(context);
    const itemId = gateOf(context, orderId)!.id;

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "reject", backTo: "Building", from: "ui" })).toEqual({
      ok: false,
      error: "Rejecting needs a comment saying what to change.",
    });
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "reject", comment: "Not yet.", from: "ui" })).toEqual({
      ok: false,
      error: "Rejecting the merge Gate needs a choice: back to Building or back to Grilling.",
    });
    expect(gateOf(context, orderId)?.id).toBe(itemId);
  });

  it("goes back to Building when rejected that way: the comment becomes Tickets, and the same PR comes back to the Gate", async () => {
    const context = factory();
    const { ports, foreman, events } = context;
    const { orderId, order } = await atMergeGate(context);
    const comment = "The toggle needs a keyboard shortcut.";

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, orderId)!.id, decision: "reject", comment, backTo: "Building", from: "ui" });

    expect(events.findLast((event) => event.type === "InboxItemResolved")).toMatchObject({
      item: { kind: "MergeGate", resolution: { outcome: "Rejected", comment, backTo: "Building", from: "ui" } },
    });
    expect(order().phase).toBe("Ticketing");
    expect(order().conversation.at(-1)).toMatchObject({ author: "Owner", text: comment, from: "ui" });
    const ticketing = lastRunOf(context, orderId);
    expect(ticketing.request.role).toBe("pm");
    expect(ticketing.request.prompt).toMatch(/^\/mattpocock-skills:to-tickets /);
    expect(ticketing.request.prompt).toContain(comment);

    const shortcut = [{ key: "T1", title: "Keyboard shortcut", body: "Toggle with Ctrl+D.", roles: ["frontend"], blockedBy: [] }];
    await ports.agentRunner.finish(ticketing.runId, "```json\n" + JSON.stringify(shortcut) + "\n```");

    expect(order().phase).toBe("Building");
    expect(order().tickets.map((ticket) => [ticket.title, ticket.state])).toEqual([
      ["Header toggle", "Done"],
      ["Keyboard shortcut", "Running"],
    ]);
    await buildRunningTickets(context, orderId);
    await passVerifying(context, orderId);

    expect(order().phase).toBe("MergeGate");
    expect(ports.repoHost.pullRequests).toHaveLength(1);
    expect(ports.repoHost.pullRequests[0]).toMatchObject({ state: "open", pushes: 2 });
    expect(gateOf(context, orderId)?.pullRequest.number).toBe("1");
  });

  it("goes back to Grilling when rejected that way, so the spec Gate runs again", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, order } = await atMergeGate(context);
    const comment = "This should have been a per-page setting, not a global one.";

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, orderId)!.id, decision: "reject", comment, backTo: "Grilling", from: "slack" });

    expect(order().phase).toBe("Grilling");
    const grilling = lastRunOf(context, orderId);
    expect(grilling.request.prompt).toMatch(/^\/mattpocock-skills:grill-with-docs /);
    expect(grilling.request.prompt).toContain(comment);
    await ports.agentRunner.finish(grilling.runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, "# Per-page dark mode\n\nEach page remembers its theme.");

    expect(order().phase).toBe("SpecGate");
    expect(foreman.inbox().map((item) => item.kind)).toEqual(["SpecGate"]);
  });

  it("closes the PR, unmerged, when the Order is abandoned at the Gate", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId } = await atMergeGate(context);

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(ports.repoHost.pullRequests[0]).toMatchObject({ state: "closed", closingComment: "The Order was abandoned from the UI." });
    expect(foreman.inbox()).toEqual([]);
  });
});

describe("A merge Gate whose PR needs a review", () => {
  const COMMAND = `gh pr merge memory://${REPO}/pull/1 --merge --admin`;

  /** An Order at its open Gate, on a repo whose main takes only reviewed PRs. */
  async function reviewedAtGate() {
    const context = factory();
    context.ports.repoHost.requireReviews(REPO);
    const { orderId, order } = await atMergeGate(context);
    return { ...context, orderId, order, gate: gateOf(context, orderId)! };
  }

  it("says so when it opens, on the item and in the conversation, and not on a repo that needs none", async () => {
    const { gate, order } = await reviewedAtGate();
    expect(gate.needsReview).toBe(true);
    expect(order().conversation.map((message) => message.text)).toContain("The merge Gate is open: PR #1 has no Checks. It needs an approving review before it can merge.");

    const plain = factory();
    const { orderId } = await atMergeGate(plain);
    expect(gateOf(plain, orderId)!.needsReview).toBeUndefined();
  });

  it("says what to do when the owner approves it, without merging it or bringing it up to date", async () => {
    const { ports, foreman, order, orderId, gate } = await reviewedAtGate();
    ports.repoHost.fallBehind(REPO, "1");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Couldn't merge PR #1: It needs an approving review/) });
    expect((result as { error: string }).error).toContain(`\`${COMMAND}\``);
    expect(ports.repoHost.branchUpdates).toEqual([]);
    expect(order().phase).toBe("MergeGate");
    expect(gateOf({ foreman } as Factory, orderId)?.id).toBe(gate.id);
  });

  it("closes as approved, and the Order goes on, once the owner merged the PR on the host", async () => {
    const { ports, foreman, order, gate } = await reviewedAtGate();
    ports.repoHost.ownerMerges(REPO, "1");

    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);

    expect(order().phase).toBe("Retro");
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === gate.id)?.resolution).toMatchObject({ outcome: "Approved" });
    expect(order().conversation.map((message) => message.text)).toContain("PR #1 is merged into main.");
  });

  it("learns it from an approval when the rule came after the Gate opened, and merges once someone reviewed the PR", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, order } = await atMergeGate(context);
    const { id } = gateOf(context, orderId)!;
    ports.repoHost.requireReviews(REPO);
    const approve = () => foreman.execute({ type: "ResolveInboxItem", itemId: id, decision: "approve", from: "ui" });

    expect(await approve()).toMatchObject({ ok: false });
    expect(gateOf(context, orderId)!.needsReview).toBe(true);

    ports.repoHost.review(REPO, "1");
    expect(await approve()).toEqual({ ok: true, orderId });
    expect(order().phase).toBe("Retro");
  });
});

describe("Approving a merge Gate whose PR changed since it opened", () => {
  it("merges nothing, shows the PR as it is now, and merges that once the owner approves again", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.reportHeads(REPO);
    const { orderId, order } = await ticketedOrder(context, "Add a dark mode toggle");
    await buildRunningTickets(context, orderId);
    await passVerifying(context, orderId);
    await ports.clock.advance(CHECKS_SETTLE_MS + CHECKS_POLL_MS);
    const gate = gateOf(context, orderId)!;
    const approve = () => foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    const was = order().mergeGate!.head!;
    ports.repoHost.setChecks(REPO, "1", [{ name: "test", state: "passed" }], "abcdef0123");

    expect(await approve()).toEqual({
      ok: false,
      error: `Couldn't merge PR #1: it has changed since you were asked, from ${was.slice(0, 7)} to abcdef0. Look at it, then Approve again.`,
    });
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
    expect(gateOf(context, orderId)).toMatchObject({ id: gate.id, checks: [{ name: "test", state: "passed" }] });

    expect(await approve()).toEqual({ ok: true, orderId });
    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
  });

  it("merges a PR the factory itself brought up to date with one Approve", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.reportHeads(REPO);
    const { orderId, order } = await ticketedOrder(context, "Add a dark mode toggle");
    await buildRunningTickets(context, orderId);
    await passVerifying(context, orderId);
    await ports.clock.advance(CHECKS_SETTLE_MS + CHECKS_POLL_MS);
    ports.repoHost.fallBehind(REPO, "1");

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, orderId)!.id, decision: "approve", from: "ui" });
    await ports.clock.advance(CHECKS_SETTLE_MS + CHECKS_POLL_MS);

    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(order().phase).toBe("Retro");
  });
});

describe("Approving a merge Gate whose PR fell behind main", () => {
  /** An Order at its open Gate on a repo with CI, its PR now behind main. */
  async function behindAtGate() {
    const context = factory();
    const { ports } = context;
    const { orderId, order } = await atMergeGate(context);
    ports.repoHost.setCi(REPO, [{ name: "test", state: "pending" }, { name: "lint", state: "pending" }]);
    ports.repoHost.fallBehind(REPO, "1");
    return { ...context, orderId, order, gate: gateOf(context, orderId)! };
  }

  const passing = [
    { name: "test", state: "passed" },
    { name: "lint", state: "passed" },
  ] as const;

  it("brings the PR up to date with main, then merges it once its Checks pass, and the Order moves on to Retro", async () => {
    const { ports, foreman, orderId, order, gate } = await behindAtGate();

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.repoHost.branchUpdates).toEqual(["1"]);
    expect(order().phase).toBe("MergeGate");
    expect(gateOf({ foreman } as Factory, orderId)?.id).toBe(gate.id);
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: "PR #1 was behind main, so the factory brought it up to date with main; it merges once its Checks pass.",
      from: "slack",
    });
    await ports.clock.advance(CHECKS_POLL_MS);
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");

    ports.repoHost.setChecks(REPO, "1", passing);
    await ports.clock.advance(CHECKS_POLL_MS);

    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(order().phase).toBe("Retro");
    expect(foreman.inbox()).toEqual([]);
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === gate.id)?.resolution).toMatchObject({ outcome: "Approved", from: "slack" });
    expect(order().conversation.map((message) => message.text)).toContain("PR #1 is merged into main.");
  });

  it("says which Checks failed after the update and keeps the item open; a later Approve merges once they pass", async () => {
    const { ports, foreman, orderId, order, gate } = await behindAtGate();
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    ports.repoHost.setChecks(REPO, "1", [{ name: "test", state: "failed" }, { name: "lint", state: "passed" }]);
    await ports.clock.advance(CHECKS_POLL_MS);

    expect(order().conversation.at(-1)!.text).toBe(
      "PR #1's Checks failed after it was brought up to date with main: test. It isn't merged: Approve again once they pass, or Reject.",
    );
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
    expect(gateOf({ foreman } as Factory, orderId)?.id).toBe(gate.id);

    ports.repoHost.setChecks(REPO, "1", passing);
    const again = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    expect(again).toEqual({ ok: true, orderId });
    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(order().phase).toBe("Retro");
  });

  it("says so when the Checks are still pending at the timeout", async () => {
    const { ports, foreman, order, gate } = await behindAtGate();
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    ports.repoHost.setChecks(REPO, "1", [{ name: "test", state: "passed" }, { name: "lint", state: "pending" }]);
    await ports.clock.advance(CHECKS_TIMEOUT_MS + CHECKS_POLL_MS);

    expect(order().conversation.at(-1)!.text).toBe(
      "PR #1's Checks were still pending 60 minutes after it was brought up to date with main (lint). It isn't merged: Approve again once they pass, or Reject.",
    );
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
    // The wait is over: Approve is no longer refused.
    ports.repoHost.setChecks(REPO, "1", passing);
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" })).toMatchObject({ ok: true });
    expect(order().phase).toBe("Retro");
  });

  it("returns the approval error, keeping the item open, when the PR can't be brought up to date", async () => {
    const { ports, foreman, orderId, order, gate } = await behindAtGate();
    ports.repoHost.refuseUpdate(REPO, "1", "merge conflict between base and head");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: false, error: "Couldn't merge PR #1: it is behind main and couldn't be brought up to date with it: merge conflict between base and head" });
    expect(order().phase).toBe("MergeGate");
    expect(gateOf({ foreman } as Factory, orderId)?.id).toBe(gate.id);
  });

  it("refuses Approve while it waits; Reject still sends the Order back and stops the wait", async () => {
    const { ports, foreman, orderId, order, gate } = await behindAtGate();
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "slack" })).toEqual({
      ok: false,
      error: "PR #1 was brought up to date with main and merges once its Checks pass; Reject to stop it.",
    });

    const rejected = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "reject", comment: "Add a shortcut.", backTo: "Grilling", from: "ui" });
    expect(rejected).toEqual({ ok: true, orderId });
    ports.repoHost.setChecks(REPO, "1", passing);
    await ports.clock.advance(CHECKS_POLL_MS * 3);

    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
    expect(order().phase).toBe("Grilling");
  });

  it("brings the PR up to date again when main moved again, and gives up after 3 updates", async () => {
    const { ports, foreman, order, gate } = await behindAtGate();
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    for (const updates of [1, 2, 3]) {
      expect(ports.repoHost.branchUpdates).toHaveLength(updates);
      // Main moves again before the Checks finish.
      ports.repoHost.fallBehind(REPO, "1");
      ports.repoHost.setChecks(REPO, "1", passing);
      await ports.clock.advance(CHECKS_POLL_MS);
    }

    expect(ports.repoHost.branchUpdates).toEqual(["1", "1", "1"]);
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
    expect(order().phase).toBe("MergeGate");
    expect(order().conversation.at(-1)!.text).toBe(
      "Couldn't merge PR #1: it was behind main again after the factory brought it up to date 3 times, so the factory stopped trying. It isn't merged: Approve again to try once more, or Reject.",
    );

    // A fresh Approve starts over.
    const again = await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    expect(again).toMatchObject({ ok: true });
    expect(ports.repoHost.branchUpdates).toHaveLength(4);
    ports.repoHost.setChecks(REPO, "1", passing);
    await ports.clock.advance(CHECKS_POLL_MS);
    expect(order().phase).toBe("Retro");
  });
});

describe("Open Orders per Target Repo", () => {
  it("lets a third Order on the same repo wait in Intake until one of the first two merges", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const first = await ticketedOrder(context, "Add a dark mode toggle");
    const second = await ticketedOrder(context, "Add a footer");
    const runsBefore = ports.agentRunner.runs.length;

    const started = await foreman.execute({ type: "StartOrder", request: "Add a search box", targetRepo: REPO });
    const elsewhere = await foreman.execute({ type: "StartOrder", request: "Fix the docs", targetRepo: "kobikis/other-app" });
    if (!started.ok || !elsewhere.ok) throw new Error("not started");
    const third = () => foreman.orders().find((order) => order.id === started.orderId)!;

    expect(third()).toMatchObject({ phase: "Intake", queued: { since: "2026-12-04T10:00:00.000Z" } });
    expect(third().conversation.at(-1)!.text).toBe(
      `Waiting: ${REPO} already has 2 open Orders. This one starts when one of them merges or is abandoned.`,
    );
    // The Order on another repo started grilling; the third one started nothing.
    expect(ports.agentRunner.runs.slice(runsBefore).map((run) => run.request.orderId)).toEqual([elsewhere.orderId]);

    await buildRunningTickets(context, first.orderId);
    await passVerifying(context, first.orderId);
    expect(third().phase).toBe("Intake");
    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, first.orderId)!.id, decision: "approve", from: "ui" });

    expect(third().queued).toBeUndefined();
    expect(third().phase).toBe("Grilling");
    expect(second.order().phase).toBe("Building");
  });

  it("starts a waiting Order when the owner raises the limit", async () => {
    const context = factory({ settings: { maxOpenOrdersPerRepo: 1 } });
    const { foreman } = context;
    await ticketedOrder(context, "Add a dark mode toggle");
    const started = await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: REPO });
    if (!started.ok) throw new Error(started.error);
    expect(foreman.orders().find((order) => order.id === started.orderId)!.phase).toBe("Intake");

    await foreman.execute({ type: "UpdateSettings", settings: { maxOpenOrdersPerRepo: 2 }, from: "ui" });

    expect(foreman.orders().find((order) => order.id === started.orderId)!.phase).toBe("Grilling");
  });

  it("has the second Order merge main in and re-run its Checks before its Gate when the first merges", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const first = await atMergeGate(context, "Add a dark mode toggle", { "src/theme.ts": "dark\n" });
    const second = await atMergeGate(context, "Add a footer", { "src/footer.ts": "footer\n" });
    const secondGate = gateOf(context, second.orderId)!;
    ports.repoHost.setCi(REPO, [{ name: "test", state: "pending" }]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, first.orderId)!.id, decision: "approve", from: "ui" });

    // The second Gate was decided on an old main, so it is withdrawn until main is in and Checks pass again.
    expect(foreman.inbox().find((item) => item.id === secondGate.id)).toBeUndefined();
    expect(gateOf(context, second.orderId)).toBeUndefined();
    expect(second.order().conversation.map((message) => message.text)).toContain(
      "Merged 1 commit from main into the Integration Branch and pushed it to PR #2. Waiting for its Checks.",
    );
    expect(second.order().mergeGate).toMatchObject({ checking: true, checks: [{ name: "test", state: "pending" }] });
    expect(ports.repoHost.pullRequests[1]).toMatchObject({ pushes: 2, state: "open" });

    ports.repoHost.setChecks(REPO, "2", [{ name: "test", state: "passed" }]);
    await ports.clock.advance(30_000);

    expect(gateOf(context, second.orderId)?.checks).toEqual([{ name: "test", state: "passed" }]);
    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, second.orderId)!.id, decision: "approve", from: "ui" });
    expect(ports.repoHost.pullRequests.map((pr) => pr.state)).toEqual(["merged", "merged"]);
  });

  it("sends the Order back to Building with a Ticket to merge main in when main conflicts with its Integration Branch", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const first = await atMergeGate(context, "Add a dark mode toggle", { "src/theme.ts": "dark\n" });
    const second = await atMergeGate(context, "Make the theme blue", { "src/theme.ts": "blue\n" });

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, first.orderId)!.id, decision: "approve", from: "ui" });

    expect(second.order().phase).toBe("Building");
    const ticket = second.order().tickets.at(-1)!;
    expect(ticket).toMatchObject({ title: "Merge main into the Integration Branch", state: "Running", roles: ["frontend"] });
    expect((await ports.tracker.getTicket(ticket.id))?.body).toContain("src/theme.ts");
    expect(second.order().conversation.map((message) => message.text)).toContain(
      `Main conflicts with the Integration Branch in src/theme.ts. Filed Ticket #${ticket.id} to merge it in and went back to Building.`,
    );
  });
});

describe("A Local repo's local tests Check, with the Run Recipe's Lint", () => {
  const LOCAL = "local/tools/offline";
  const LINT_SECTION = "## Lint\n\n```sh\nnpm run lint\n```\n";
  const LINT = { command: "npm run lint", timeoutSeconds: 120 };

  /** A Foreman with one hand-onboarded Local repo whose Run Recipe is `recipe`, its Order taken to the merge Gate. */
  async function localAtMergeGate(recipe: string) {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: "/Users/owner/code" });
    ports.localRepos.add("/Users/owner/code/tools/offline", LOCAL);
    ports.repoHost.writeFile(LOCAL, ONBOARDING_FILES.runRecipe, recipe);
    const localTracker = new InMemoryTracker();
    const foreman = createForeman({ ...ports, trackerFor: (targetRepo) => (targetRepo.startsWith("local/") ? localTracker : ports.tracker) });
    const runOf = () => ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: LOCAL });
    if (!started.ok) throw new Error(started.error);
    const { orderId } = started;
    const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
    await ports.agentRunner.finish(runOf().runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
    await ports.agentRunner.finish(runOf().runId, SPEC);
    const specGate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(runOf().runId, "```json\n" + JSON.stringify(TICKETS) + "\n```");
    for (const ticket of order().tickets.filter((candidate) => candidate.state === "Running")) {
      const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
      const sha = await ports.repo.commit(LOCAL, branch, `Work on ${ticket.title}`, { [`src/ticket-${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
      await ports.agentRunner.reportCost(ticket.runId!, cannedCost(0.5));
      await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
    }
    await ports.agentRunner.finish(runOf().runId, cannedVerdict(runOf().request.prompt));
    expect(order().phase).toBe("MergeGate");
    const check = () => foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId)!.checks[0]!;
    const said = () => order().conversation.at(-1)!.text;
    return { ports, order, check, said };
  }

  const withLint = () => localAtMergeGate(`${CANNED_RUN_RECIPE}\n${LINT_SECTION}`);

  it("asks the runner to run Lint first, with its own time limit, ahead of the tests", async () => {
    const { ports } = await withLint();

    expect(ports.agentRunner.testRuns.map((run) => run.request)).toEqual([
      expect.objectContaining({ test: { command: "npm ci && npm test", timeoutSeconds: 600, lint: LINT }, lint: LINT }),
    ]);
  });

  it("fails on a failing Lint, naming it and showing the end of its output; the tests didn't run", async () => {
    const { ports, check, said } = await withLint();
    const output = `${"x".repeat(10_000)}\nsrc/a.ts: 'x' is unused`;

    await ports.agentRunner.finishTests({ outcome: "failed", lint: { outcome: "failed", command: "npm run lint", output } });

    const reason = "Lint (`npm run lint`) fails on the Integration Branch, so the local tests (`npm ci && npm test`) didn't run.";
    expect(check()).toMatchObject({ name: "local tests", state: "failed", reason });
    expect(check().output!.length).toBeLessThanOrEqual(4000);
    expect(check().output).toMatch(/src\/a\.ts: 'x' is unused$/);
    expect(said()).toBe(`${reason} Done stays blocked until they pass.`);
  });

  it("fails on a Lint past its time limit, saying the limit", async () => {
    const { ports, check, said } = await withLint();

    await ports.agentRunner.finishTests({ outcome: "failed", lint: { outcome: "failed", command: "npm run lint", output: "still linting", timedOut: true, timeLimitSeconds: 120 } });

    const reason = "Lint (`npm run lint`) ran past its time limit of 2 minutes on the Integration Branch, so the local tests (`npm ci && npm test`) didn't run.";
    expect(check()).toEqual({ name: "local tests", state: "failed", reason, output: "still linting" });
    expect(said()).toContain(reason);
  });

  it("says Lint passed, but the tests failed or ran past their limit, with the tests' output", async () => {
    const failing = await withLint();
    await failing.ports.agentRunner.finishTests({ outcome: "failed", output: "1 test failed", lint: { outcome: "passed", command: "npm run lint" } });
    expect(failing.check()).toEqual({
      name: "local tests",
      state: "failed",
      reason: "Lint passed, but the local tests (`npm ci && npm test`) fail on the Integration Branch.",
      output: "1 test failed",
    });

    const slow = await withLint();
    await slow.ports.agentRunner.finishTests({ outcome: "failed", output: "waiting…", timedOut: true, lint: { outcome: "passed", command: "npm run lint" } });
    expect(slow.check()).toMatchObject({ reason: "Lint passed, but the local tests (`npm ci && npm test`) ran past their time limit of 10 minutes on the Integration Branch." });
    expect(slow.said()).toBe("Lint passed, but the local tests (`npm ci && npm test`) ran past their time limit of 10 minutes on the Integration Branch. Done stays blocked until they pass.");
  });

  it("says Lint and the local tests pass once both do", async () => {
    const { ports, check, said } = await withLint();

    await ports.agentRunner.finishTests({ outcome: "passed", output: "12 passed", lint: { outcome: "passed", command: "npm run lint" } });

    expect(check()).toEqual({ name: "local tests", state: "passed", output: "12 passed" });
    expect(said()).toBe("Lint (`npm run lint`) and the local tests (`npm ci && npm test`) pass on the Integration Branch.");
  });

  it("asks for no Lint, and reads as before, when the Run Recipe has none", async () => {
    const { ports, said } = await localAtMergeGate(CANNED_RUN_RECIPE);

    expect(ports.agentRunner.testRuns[0]!.request.lint).toBeUndefined();
    await ports.agentRunner.finishTests({ outcome: "passed", output: "12 passed" });
    expect(said()).toBe("The local tests (`npm ci && npm test`) pass on the Integration Branch.");
  });

  it("fails for the missing Test section when the recipe has Lint alone, saying Lint didn't run either", async () => {
    const { ports, check } = await localAtMergeGate(`${CANNED_RUN_RECIPE.slice(0, CANNED_RUN_RECIPE.indexOf("## Test"))}${LINT_SECTION}`);

    expect(ports.agentRunner.testRuns).toEqual([]);
    expect(check()).toEqual({
      name: "local tests",
      state: "failed",
      reason: `The Run Recipe (${ONBOARDING_FILES.runRecipe}) on the default branch has no Test section, so there are no local tests to run. Add one (see the README's "Finish check"). Its Lint section didn't run either: Lint only runs before the tests.`,
    });
  });
});
