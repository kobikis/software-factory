import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

const TICKETS = [
  {
    key: "T1",
    title: "Persist the choice",
    body: "Remember the theme across visits.",
    roles: ["backend", "frontend"],
    risk: "low",
    blockedBy: [],
  },
  { key: "T2", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], risk: "low", blockedBy: ["T1"] },
];

const PASS = "Looks right to me.\n\n<verdict>pass</verdict>";

/** An Order building TICKETS: "Persist the choice" has its Implementer Run working. */
async function building(options: { maxReviewRounds?: number; settings?: { orderCapUsd?: number }; disabled?: readonly string[] } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, options);
  // Built-in skills the owner disabled on Factory settings before the Order.
  for (const name of options.disabled ?? []) {
    const disabled = await foreman.skills.setEnabled("factory", name, false);
    if (!disabled.ok) throw new Error(disabled.error);
  }
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(TICKETS));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  const branch = (title: string) => `factory/order-${orderId.slice(0, 8)}/ticket-${ticket(title).id}`;
  /** The Implementer of the Ticket commits on the Ticket's branch and finishes. */
  async function implement(title: string, summary: string, files: Record<string, string>) {
    const runId = ticket(title).runId!;
    const sha = await ports.repo.commit(TARGET_REPO, branch(title), summary, files, integrationBranch);
    await ports.agentRunner.finish(runId, summary, { branch: branch(title), commits: [sha] });
    return sha;
  }
  /** The Reviewer Runs working now, by Role. */
  const reviewers = () =>
    Object.fromEntries(
      ports.agentRunner.runs
        .filter((run) => run.request.readOnly === true && ports.agentRunner.state(run.runId) === "Running")
        .map((run) => [run.request.role, run]),
    );
  return { foreman, ports, events, orderId, order, ticket, branch, integrationBranch, implement, reviewers };
}

describe("Role Reviewers", () => {
  it("start when the Implementer finishes: one read-only Reviewer Run per Role label, on the Implementer's work", async () => {
    const { ports, order, ticket, branch, integrationBranch, implement, reviewers, events } = await building();

    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });

    const started = reviewers();
    expect(Object.keys(started).sort()).toEqual(["backend", "frontend"]);
    for (const role of ["backend", "frontend"]) {
      const { request, runId } = started[role]!;
      expect(request).toMatchObject({
        role,
        readOnly: true,
        orderId: order().id,
        ticketId: ticket("Persist the choice").id,
        targetRepo: TARGET_REPO,
        baseBranch: branch("Persist the choice"),
      });
      expect(request.prompt).toMatch(/^\/mattpocock-skills:code-review /);
      expect(request.prompt).toContain(integrationBranch);
      expect(request.prompt).toContain("Remember the theme across visits.");
      expect(request.prompt).toContain(`${role} Role`);
      expect(order().runs.find((run) => run.id === runId)).toMatchObject({ role, reviewer: true, status: "Running" });
      expect(events).toContainEqual(expect.objectContaining({ type: "RunStarted", runId }));
    }
    // Under review, the Ticket isn't done and nothing has landed yet.
    expect(ticket("Persist the choice").state).toBe("InReview");
    expect(await ports.repo.log(TARGET_REPO, integrationBranch)).toEqual([]);
    expect((await ports.tracker.getTicket(ticket("Persist the choice").id))?.state).toBe("open");
    expect(ticket("Header toggle").state).toBe("Blocked");
  });

  it("land the Ticket's work and close it only once every Reviewer passes", async () => {
    const { ports, order, ticket, integrationBranch, implement, reviewers } = await building();
    const sha = await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const { backend, frontend } = reviewers();

    await ports.agentRunner.finish(backend!.runId, PASS);

    expect(ticket("Persist the choice").state).toBe("InReview");
    expect(order().runs.find((run) => run.id === backend!.runId)).toMatchObject({ status: "Finished", verdict: "Passed" });
    expect(await ports.repo.log(TARGET_REPO, integrationBranch)).toEqual([]);

    await ports.agentRunner.finish(frontend!.runId, PASS);

    expect(ticket("Persist the choice")).toMatchObject({ state: "Done", commits: [{ sha, subject: "Saved the theme." }] });
    expect(await ports.repo.log(TARGET_REPO, integrationBranch)).toEqual([{ sha, subject: "Saved the theme." }]);
    const published = await ports.tracker.getTicket(ticket("Persist the choice").id);
    expect(published?.state).toBe("closed");
    const comments = (await ports.tracker.listComments(ticket("Persist the choice").id)).map((comment) => comment.body);
    expect(comments).toContain("Saved the theme.");
    expect(comments).toContainEqual(expect.stringMatching(/^The backend Reviewer passed this Ticket/));
    // The next Ticket is free to start.
    expect(ticket("Header toggle").state).toBe("Running");
  });

  it("send findings back to a new Implementer pass on the same branch, which is reviewed again", async () => {
    const { ports, order, ticket, branch, integrationBranch, implement, reviewers } = await building();
    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const firstImplementer = ticket("Persist the choice").runId!;
    const { backend, frontend } = reviewers();
    await ports.agentRunner.finish(backend!.runId, PASS);

    await ports.agentRunner.finish(frontend!.runId, "1. The toggle state isn't read back on load.\n\n<verdict>changes</verdict>");

    expect(order().runs.find((run) => run.id === frontend!.runId)).toMatchObject({ verdict: "ChangesRequested" });
    const second = ticket("Persist the choice").runId!;
    expect(second).not.toBe(firstImplementer);
    expect(ticket("Persist the choice").state).toBe("Running");
    const { request } = ports.agentRunner.runs.find((run) => run.runId === second)!;
    expect(request).toMatchObject({ role: "backend", ticketId: ticket("Persist the choice").id, baseBranch: integrationBranch });
    expect(request.readOnly).toBeUndefined();
    expect(request.prompt).toMatch(/^\/mattpocock-skills:tdd /);
    expect(request.prompt).toContain("The toggle state isn't read back on load.");
    expect(request.prompt).not.toContain("Looks right to me.");
    expect(await ports.repo.log(TARGET_REPO, integrationBranch)).toEqual([]);
    const comments = (await ports.tracker.listComments(ticket("Persist the choice").id)).map((comment) => comment.body);
    expect(comments).toContainEqual(expect.stringContaining("The toggle state isn't read back on load."));

    // The second pass is reviewed by every Role again, and then it lands.
    const sha = await ports.repo.commit(TARGET_REPO, branch("Persist the choice"), "Read the theme back", { "src/load.ts": "load" });
    await ports.agentRunner.finish(second, "Read it back.", { branch: branch("Persist the choice"), commits: [sha] });
    expect(ticket("Persist the choice").state).toBe("InReview");
    const again = reviewers();
    expect(Object.keys(again).sort()).toEqual(["backend", "frontend"]);
    await ports.agentRunner.finish(again.backend!.runId, PASS);
    await ports.agentRunner.finish(again.frontend!.runId, PASS);

    expect(ticket("Persist the choice").state).toBe("Done");
    expect((await ports.repo.log(TARGET_REPO, integrationBranch)).map((commit) => commit.subject)).toEqual([
      "Saved the theme.",
      "Read the theme back",
    ]);
  });

  it("reject a Reviewer Run that committed: the Run fails, nothing lands, and the attempt fails and is retried", async () => {
    const { ports, order, ticket, integrationBranch, implement, reviewers, events } = await building();
    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const { backend, frontend } = reviewers();

    await ports.agentRunner.finish(backend!.runId, PASS, { branch: "factory/review", commits: ["abc1234"] });

    expect(order().runs.find((run) => run.id === backend!.runId)?.status).toBe("Failed");
    expect(events).toContainEqual(
      expect.objectContaining({ type: "RunFailed", runId: backend!.runId, reason: expect.stringMatching(/Reviewer.*read-only.*commit/) }),
    );
    expect(ticket("Persist the choice")).toMatchObject({ state: "Retrying", failures: 1 });
    // The attempt is over, so its other Reviewer stops.
    expect(ports.agentRunner.state(frontend!.runId)).toBe("Stopped");
    expect(order().runs.find((run) => run.id === frontend!.runId)?.status).toBe("Stopped");
    expect(await ports.repo.log(TARGET_REPO, integrationBranch)).toEqual([]);
  });

  it("fail a Reviewer Run that ends without a verdict, which fails the attempt", async () => {
    const { ports, order, ticket, implement, reviewers } = await building();
    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const { backend } = reviewers();

    await ports.agentRunner.finish(backend!.runId, "Seems fine, mostly.");

    expect(order().runs.find((run) => run.id === backend!.runId)?.status).toBe("Failed");
    expect(ticket("Persist the choice")).toMatchObject({ state: "Retrying", failures: 1 });
    expect(order().conversation.at(-1)?.text).toMatch(/verdict/);
  });

  it("fail the attempt when Reviewers still want changes after the last review round: it is retried from scratch", async () => {
    const { ports, ticket, implement, reviewers, order, integrationBranch } = await building({ maxReviewRounds: 1 });
    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const { backend, frontend } = reviewers();
    const implementer = ticket("Persist the choice").runId;

    await ports.agentRunner.finish(backend!.runId, "1. Missing a test.\n<verdict>changes</verdict>");
    await ports.agentRunner.finish(frontend!.runId, PASS);

    expect(ticket("Persist the choice")).toMatchObject({ state: "Retrying", failures: 1, runId: implementer });
    expect(order().runs.find((run) => run.id === implementer)).toMatchObject({
      status: "Failed",
      attempt: 1,
      failure: "Its Reviewers still request changes after 1 review round.",
    });
    expect(order().conversation.at(-1)?.text).toMatch(/Reviewers still request changes after 1 review round/);
    expect(await ports.repo.log(TARGET_REPO, integrationBranch)).toEqual([]);

    // After the backoff a fresh attempt starts: a new Implementer Run, not a review pass.
    await ports.clock.advance(60_000);
    const retry = ticket("Persist the choice").runId!;
    expect(retry).not.toBe(implementer);
    expect(ticket("Persist the choice").state).toBe("Running");
    expect(order().runs.find((run) => run.id === retry)).toMatchObject({ attempt: 2 });
    expect(ports.agentRunner.runs.find((run) => run.runId === retry)!.request.prompt).toMatch(
      /^\/mattpocock-skills:tdd Implement Ticket #/,
    );
  });

  it("hand the Ticket to the owner once two attempts' reviews in a row failed the same way", async () => {
    const { foreman, ports, ticket, implement, reviewers } = await building({ maxReviewRounds: 1 });
    for (let attempt = 1; attempt <= 2; attempt++) {
      await implement("Persist the choice", `Attempt ${attempt}.`, { "src/store.ts": `save ${attempt}` });
      const { backend, frontend } = reviewers();
      await ports.agentRunner.finish(backend!.runId, "1. Still missing a test.\n<verdict>changes</verdict>");
      await ports.agentRunner.finish(frontend!.runId, PASS);
      // The retry waits out its backoff: 1 minute.
      if (attempt < 2) await ports.clock.advance(attempt * 60_000);
    }

    // The same failure twice in a row (failure signatures): the third attempt isn't used.
    expect(ticket("Persist the choice")).toMatchObject({ state: "Failed", failures: 2 });
    expect(foreman.inbox()).toEqual([
      expect.objectContaining({
        kind: "FailedTicket",
        ticketId: ticket("Persist the choice").id,
        repeated: expect.objectContaining({ kind: "reason" }),
        attempts: [1, 2].map((attempt) => ({
          runId: expect.any(String),
          attempt,
          reason: "Its Reviewers still request changes after 1 review round.",
        })),
      }),
    ]);
  });

  it("run on the reviewer model with the per-Run budget, and later passes on the implementer model in the same attempt", async () => {
    const { foreman, ports, order, ticket, implement, reviewers } = await building();
    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const { backend, frontend } = reviewers();
    const { models, runBudgetUsd } = foreman.settings();
    expect(backend!.request).toMatchObject({ model: models.reviewer, budgetUsd: runBudgetUsd });
    expect(order().runs.find((run) => run.id === backend!.runId)).toMatchObject({ reviewer: true, attempt: 1 });

    await ports.agentRunner.finish(backend!.runId, PASS);
    await ports.agentRunner.finish(frontend!.runId, "1. Read it back.\n\n<verdict>changes</verdict>");

    const second = ticket("Persist the choice").runId!;
    expect(ports.agentRunner.runs.find((run) => run.runId === second)!.request).toMatchObject({
      model: models.implementer,
      budgetUsd: runBudgetUsd,
    });
    expect(order().runs.find((run) => run.id === second)).toMatchObject({ attempt: 1 });
  });

  it("wait, like every new Run, while the Order is on hold at its cap", async () => {
    const { foreman, ports, ticket, implement, reviewers } = await building({ settings: { orderCapUsd: 1 } });
    await ports.agentRunner.reportCost(ticket("Persist the choice").runId!, {
      inputTokens: 1,
      outputTokens: 1,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      estimatedUsd: 1,
    });

    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });

    expect(ticket("Persist the choice").state).toBe("InReview");
    expect(reviewers()).toEqual({});

    const cap = foreman.inbox().find((item) => item.kind === "OrderCap")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: cap.id, decision: "approve", from: "ui" });

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "frontend"]);
    await ports.agentRunner.passReviews();
    expect(ticket("Persist the choice").state).toBe("Done");
  });
});

describe("the Implementer's skill packs", () => {
  it("are the skills of every Role on the Ticket", async () => {
    const { ports, ticket } = await building();

    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket("Persist the choice").runId)!;

    expect(request.prompt).toMatch(/^\/mattpocock-skills:tdd Implement Ticket #/);
    // backend + frontend: each Role's pack, once each.
    expect(request.prompt).toContain("/mattpocock-skills:codebase-design");
    expect(request.prompt).toContain("/mattpocock-skills:domain-modeling");
    expect(request.prompt).toContain("/mattpocock-skills:prototype");
    expect(request.prompt.match(/\/mattpocock-skills:codebase-design/g)).toHaveLength(1);
  });

  it("leave out a Role-pack Built-in skill the owner disabled", async () => {
    const { ports, ticket } = await building({ disabled: ["domain-modeling"] });

    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket("Persist the choice").runId)!;

    expect(request.prompt).toMatch(/^\/mattpocock-skills:tdd Implement Ticket #/);
    expect(request.prompt).toContain("/mattpocock-skills:codebase-design");
    expect(request.prompt).toContain("/mattpocock-skills:prototype");
    expect(request.prompt).not.toContain("domain-modeling");
  });

  it("leave nothing to load when every skill of the Ticket's Roles is disabled", async () => {
    const { ports, ticket } = await building({ disabled: ["codebase-design", "domain-modeling", "prototype"] });

    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket("Persist the choice").runId)!;

    expect(request.prompt).toMatch(/^\/mattpocock-skills:tdd Implement Ticket #/);
    expect(request.prompt).not.toContain("Load these skills");
  });

  it("get a Role-pack Built-in skill back once the owner enables it, from the next pass on", async () => {
    const { foreman, ports, ticket, implement, reviewers } = await building({ disabled: ["domain-modeling"] });
    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const { backend, frontend } = reviewers();
    await ports.agentRunner.finish(backend!.runId, PASS);

    expect((await foreman.skills.setEnabled("factory", "domain-modeling", true)).ok).toBe(true);
    await ports.agentRunner.finish(frontend!.runId, "1. Read it back.\n\n<verdict>changes</verdict>");

    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket("Persist the choice").runId)!;
    expect(request.prompt).toMatch(/^\/mattpocock-skills:tdd Address the review findings/);
    expect(request.prompt).toContain("/mattpocock-skills:domain-modeling");
  });

  it("keep a disabled Role-pack skill out of a pass sent back with review findings too", async () => {
    const { ports, ticket, implement, reviewers } = await building({ disabled: ["domain-modeling"] });
    await implement("Persist the choice", "Saved the theme.", { "src/store.ts": "save" });
    const { backend, frontend } = reviewers();
    await ports.agentRunner.finish(backend!.runId, PASS);

    await ports.agentRunner.finish(frontend!.runId, "1. Read it back.\n\n<verdict>changes</verdict>");

    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket("Persist the choice").runId)!;
    expect(request.prompt).toMatch(/^\/mattpocock-skills:tdd Address the review findings/);
    expect(request.prompt).toContain("/mattpocock-skills:codebase-design");
    expect(request.prompt).not.toContain("domain-modeling");
  });

  it("don't touch the process skills: grilling still starts with grill-with-docs, which calls on domain-modeling, when it is disabled", async () => {
    const { ports } = await building({ disabled: ["domain-modeling"] });

    expect(ports.agentRunner.runs[0]!.request.prompt).toMatch(/^\/mattpocock-skills:grill-with-docs /);
  });

  it("can't lose a process skill: disabling one is refused, saying why", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);

    const refused = await foreman.skills.setEnabled("factory", "tdd", false);

    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/tdd is a process skill.*always on/i) });
    expect((await foreman.skills.list()).builtIns.find((skill) => skill.name === "tdd")).toMatchObject({ enabled: true, locked: true });
  });
});
