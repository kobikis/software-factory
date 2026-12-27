import { describe, expect, it, vi } from "vitest";
import { createForeman } from "../index.ts";
import {
  CANNED_FAILING_PM,
  CANNED_PM_FAILURE,
  CANNED_HOLDOUT_SCENARIOS,
  CANNED_REFUSALS,
  CANNED_RETRO_LESSONS,
  CANNED_SMALL_ORDER,
  CANNED_TICKETS,
  CannedAgentRunner,
  createFakePorts,
  InMemoryEvidenceStore,
  InMemoryRepo,
} from "./index.ts";

describe("the canned agent runner", () => {
  it("cuts a multi-repo Order's Tickets across its repos, the later ones waiting on the first repo's", async () => {
    const agentRunner = new CannedAgentRunner({ ticketRunMs: 60_000, reviewRunMs: 0 });
    const ports = createFakePorts({ agentRunner });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: ["kobikis/api", "kobikis/web"] });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
    for (const answer of ["1 yes, 2 yes", "1 an e2e test"]) {
      await vi.waitFor(() => expect(order().awaitingAnswer).toBe(true));
      await foreman.execute({ type: "Answer", orderId: order().id, text: answer, from: "ui" });
    }
    await vi.waitFor(() => expect(foreman.inbox()).toHaveLength(1));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(order().phase).toBe("Building"));
    expect(order().tickets.map((ticket) => ticket.targetRepo)).toEqual(["kobikis/api", "kobikis/web", "kobikis/web", "kobikis/web"]);
  });

  it("takes an Order from grilling through Ticketing, every Ticket and Verifying to the merge Gate on its own", async () => {
    const repo = new InMemoryRepo();
    const evidenceStore = new InMemoryEvidenceStore();
    const agentRunner = new CannedAgentRunner({ ticketRunMs: 0, reviewRunMs: 0, repo, evidenceStore });
    const ports = createFakePorts({ agentRunner, repo, evidenceStore });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/app" });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;

    for (const answer of ["1 yes, 2 yes", "1 an e2e test"]) {
      await vi.waitFor(() => expect(order().awaitingAnswer).toBe(true));
      await foreman.execute({ type: "Answer", orderId: order().id, text: answer, from: "ui" });
    }
    await vi.waitFor(() => expect(foreman.inbox()).toHaveLength(1));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    // The canned Implementer of "Saved settings" asks one Question, and the Order pauses behind it.
    await vi.waitFor(() => expect(order().phase).toBe("Paused"));
    const [question] = foreman.inbox();
    expect(question).toMatchObject({ kind: "Question", ticketId: order().tickets.find((ticket) => ticket.title === "Saved settings")!.id });
    await foreman.execute({ type: "AnswerQuestion", itemId: question!.id, text: "Local storage.", from: "ui" });

    await vi.waitFor(() => expect(order().phase).toBe("MergeGate"));
    expect(order().tickets.map((ticket) => ticket.title)).toEqual(CANNED_TICKETS.map((ticket) => ticket.title));
    expect(order().tickets.every((ticket) => ticket.state === "Done")).toBe(true);
    const ticketRuns = agentRunner.runs.filter((run) => run.request.ticketId !== undefined && !run.request.readOnly);
    expect(ticketRuns).toHaveLength(CANNED_TICKETS.length);
    // Every Ticket was reviewed by one canned Reviewer per Role and per Lens its risk, areas and changed files call for,
    // and each passed it. "Saved settings" is high risk, and "Main screen", low risk, changed a session file.
    const reviews = order().runs.filter((run) => run.reviewer);
    expect(order().tickets.map((ticket) => ticket.lenses)).toEqual([
      [],
      [{ lens: "security", reason: expect.stringMatching(/^tickets\/\d+\/session\.ts changed \(auth\)$/), fromChanges: true }],
      [
        { lens: "security", reason: "high risk" },
        { lens: "privacy", reason: "high risk; areas: data" },
        { lens: "doubt", reason: "high risk" },
      ],
      [],
    ]);
    expect(reviews.map((run) => `${run.ticketId}:${run.role}`).sort()).toEqual(
      order()
        .tickets.flatMap((ticket) => [...ticket.roles, ...(ticket.lenses ?? []).map((lens) => lens.lens)].map((role) => `${ticket.id}:${role}`))
        .sort(),
    );
    expect(reviews.every((run) => run.verdict === "Passed")).toBe(true);
    // Each canned Implementer commits on its Ticket's branch, which lands on the Integration Branch.
    for (const ticket of order().tickets) {
      expect(ticket.commits).toEqual([{ sha: expect.any(String), subject: `Canned work on Ticket #${ticket.id}` }]);
      // ...and ends with an evidence map proving the Ticket's one acceptance criterion with that commit.
      expect(ticket.evidenceMap).toEqual({
        criteria: [{ number: 1, text: expect.any(String), proofs: [{ path: `tickets/${ticket.id}.md`, commit: ticket.commits![0]!.sha, note: expect.any(String) }] }],
      });
    }
    expect(await repo.log("kobikis/app", order().integrationBranch!)).toHaveLength(CANNED_TICKETS.length);
    // The canned PM wrote Holdout Scenarios while grilling, and the canned Verifier booted the app and passed every
    // one, keeping a screenshot and the script it ran for each.
    expect(order().holdout).toMatchObject({ scenarioCount: CANNED_HOLDOUT_SCENARIOS.length });
    expect(order().holdout!.rounds).toEqual([
      {
        number: 1,
        runId: expect.any(String),
        boot: { passed: true, evidence: expect.stringContaining("health check") },
        files: [{ path: "boot/app.log", contentType: "text/plain", size: expect.any(Number) }],
        results: CANNED_HOLDOUT_SCENARIOS.map((_, index) => ({
          scenarioId: `H${index + 1}`,
          passed: true,
          evidence: expect.stringContaining("Canned check"),
          files: [
            { path: `H${index + 1}/check.cjs`, contentType: "text/javascript", size: expect.any(Number) },
            { path: `H${index + 1}/screenshot.png`, contentType: "image/png", size: expect.any(Number) },
          ],
        })),
      },
    ]);
    // Every canned Run reports a small Cost, so the UI has spend to show.
    expect(order().runs.every((run) => (run.cost?.estimatedUsd ?? 0) > 0)).toBe(true);
    expect(foreman.costs().today.factory.estimatedUsd).toBeCloseTo(order().cost.total.estimatedUsd);

    // Merged, the canned Retro proposes its lessons and the Order closes.
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(order().phase).toBe("Closed"));
    expect(foreman.inbox().map((item) => item.title)).toEqual(
      CANNED_RETRO_LESSONS.map((lesson) => `Approve a lesson${lesson.kind === "lesson" && lesson.scope === "repo" ? " for kobikis/app" : ""}: ${lesson.kind === "lesson" ? lesson.title : ""}`),
    );
  });

  it("repeats a Brain lesson that names its repo, and proposes a Diff check rule for one it is asked to enforce", async () => {
    const repo = new InMemoryRepo();
    const agentRunner = new CannedAgentRunner({ ticketRunMs: 0, reviewRunMs: 0, repo });
    const ports = createFakePorts({ agentRunner, repo });
    const lesson = (title: string, recurrences: number) =>
      `---\naudience: everyone\nareas: all\nrecurrences: ${recurrences}\n---\n# ${title}\n\n- Learned: 2026-11-01T09:00:00.000Z via the UI\n\nA lesson.\n`;
    await ports.brainStore.commit({
      message: "Seed lessons",
      pages: [
        { path: "lessons/2026-11-01-console.md", content: lesson("No console.log in app", 3) },
        { path: "lessons/2026-11-02-flag.md", content: lesson("Name the flag in app", 1) },
        { path: "lessons/2026-11-03-other.md", content: lesson("Something about another repo", 1) },
      ],
    });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a logger", targetRepo: "kobikis/app" });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
    for (const answer of ["1 yes, 2 yes", "1 an e2e test"]) {
      await vi.waitFor(() => expect(order().awaitingAnswer).toBe(true));
      await foreman.execute({ type: "Answer", orderId: order().id, text: answer, from: "ui" });
    }
    await vi.waitFor(() => expect(foreman.inbox()).toHaveLength(1));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(foreman.inbox().some((item) => item.kind === "Question")).toBe(true));
    await foreman.execute({ type: "AnswerQuestion", itemId: foreman.inbox().find((item) => item.kind === "Question")!.id, text: "Local storage.", from: "ui" });
    await vi.waitFor(() => expect(foreman.inbox().some((item) => item.kind === "MergeGate")).toBe(true));

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox().find((item) => item.kind === "MergeGate")!.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(order().phase).toBe("Closed"));
    expect(foreman.inbox().map((item) => item.title)).toEqual(
      expect.arrayContaining(["Approve a repeat of the lesson: Name the flag in app", "Approve a Diff check rule for kobikis/app: No console.log in app"]),
    );
    expect(foreman.inbox().filter((item) => item.title.includes("another repo"))).toEqual([]);
  });

  it("fails the first grilling Run of an Order that asks for it, after some activity, and grills on Retry", async () => {
    const agentRunner = new CannedAgentRunner();
    const ports = createFakePorts({ agentRunner });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: `Add a dark mode toggle ${CANNED_FAILING_PM}`, targetRepo: "kobikis/app" });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;

    await vi.waitFor(() => expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "RunFailed", step: "grilling", reason: CANNED_PM_FAILURE })]));
    expect((foreman.inbox()[0] as { lastActivity: readonly unknown[] }).lastActivity).toEqual([expect.objectContaining({ kind: "text" })]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(order().awaitingAnswer).toBe(true));
  });

  it("plans an Order that asks for it as a small one, and in full once its spec is rejected", async () => {
    const agentRunner = new CannedAgentRunner({ ticketRunMs: 60_000 });
    const ports = createFakePorts({ agentRunner });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: `Rename the toggle ${CANNED_SMALL_ORDER}`, targetRepo: "kobikis/app" });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
    const grill = async () => {
      for (const answer of ["1 yes, 2 yes", "1 an e2e test"]) {
        await vi.waitFor(() => expect(order().awaitingAnswer).toBe(true));
        await foreman.execute({ type: "Answer", orderId: order().id, text: answer, from: "ui" });
      }
      await vi.waitFor(() => expect(order().phase).toBe("SpecGate"));
    };

    await grill();
    expect(order().planning).toBe("small");
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "SpecGate", plannedTicket: expect.objectContaining({ title: "The whole change" }) })]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "reject", comment: "Plan it in full.", from: "ui" });
    await grill();

    expect(order().planning).toBe("full");
    expect(order().conversation.map((message) => message.text).join("\n")).not.toContain("can't be used");
  });

  it("onboards a new repo with a one-commit branch, so its Onboarding PR waits in the Inbox", async () => {
    const agentRunner = new CannedAgentRunner({ ticketRunMs: 0 });
    const ports = createFakePorts({ agentRunner });
    ports.repoHost.setFiles("kobikis/new-app", []);
    const foreman = createForeman(ports);

    await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/new-app" });

    await vi.waitFor(() => expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "Onboarding" })]));
    expect(ports.repoHost.pullRequests).toEqual([expect.objectContaining({ targetRepo: "kobikis/new-app", state: "open" })]);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(foreman.orders()[0]?.awaitingAnswer).toBe(true));
  });

  it("trips the Diff check once per Ticket in a diff-check repo: each first pass goes back, and the next one is clean", async () => {
    // With a repo, each canned pass commits and proves its criterion with an evidence map.
    const repo = new InMemoryRepo();
    const agentRunner = new CannedAgentRunner({ ticketRunMs: 0, reviewRunMs: 0, ticketQuestions: {}, repo });
    const ports = createFakePorts({ agentRunner, repo });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/diff-check-demo" });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
    for (const answer of ["1 yes, 2 yes", "1 an e2e test"]) {
      await vi.waitFor(() => expect(order().awaitingAnswer).toBe(true));
      await foreman.execute({ type: "Answer", orderId: order().id, text: answer, from: "ui" });
    }
    await vi.waitFor(() => expect(foreman.inbox()).toHaveLength(1));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(order().phase).toBe("MergeGate"));
    for (const ticket of order().tickets) {
      const passes = order().runs.filter((run) => run.ticketId === ticket.id && run.reviewer !== true);
      // "Main screen" also adds a dependency manifest (see the canned runner).
      const manifest = ticket.title === "Main screen" ? 1 : 0;
      expect(passes.map((run) => run.diffCheck)).toEqual([
        {
          files: 2 + manifest,
          findings: [{ rule: "skipped-test", severity: "fail", path: `tests/ticket-${ticket.id}.test.ts`, line: 3, detail: ".only(" }],
        },
        { files: 1 + manifest, findings: [] },
      ]);
    }
  });

  it("is refused by Claude's account on the Runs it was scripted to refuse, then works again once resumed", async () => {
    const agentRunner = new CannedAgentRunner({ refusals: ["credit"] });
    const ports = createFakePorts({ agentRunner });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/app" });
    if (!started.ok) throw new Error(started.error);
    const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;

    await vi.waitFor(() => expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "ClaudeAccount", refusal: "credit" })]));
    expect(order().runs[0]).toMatchObject({ status: "Interrupted", failure: CANNED_REFUSALS.credit });
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    // The grilling starts again, and this time the canned PM asks its first round.
    await vi.waitFor(() => expect(order().awaitingAnswer).toBe(true));
  });
});
