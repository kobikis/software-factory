import { describe, expect, it } from "vitest";
import { createForeman, MAX_SANDBOX_FAILURES, SANDBOX_RETRY_BACKOFF_MS } from "./index.ts";
import { cannedVerdict, createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/demo-factory";
const PASS = "No findings.\n\n<verdict>pass</verdict>";
const SANDBOX_ERROR =
  "The sandbox failed to start, before the agent started: error: failed to delete '…/.git/worktrees/x': Permission denied";
const SECOND = 1000;

/** An Order building one Ticket with these Roles, whose first Implementer Run is working. */
async function building(roles: readonly string[] = ["frontend"]) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const started = await foreman.execute({
    type: "StartOrder",
    request: "Add a dark mode toggle",
    targetRepo: TARGET_REPO,
  });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({
    type: "ResolveInboxItem",
    itemId: foreman.inbox()[0]!.id,
    decision: "approve",
    from: "ui",
  });
  const tickets = [
    {
      key: "T1",
      title: "Theme tokens",
      body: "Add light and dark tokens.",
      roles,
      risk: "low",
      blockedBy: [],
    },
  ];
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const run = (runId: string) => order().runs.find((candidate) => candidate.id === runId)!;
  const branch = () => `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  /** The Reviewer Runs working now, by Role. */
  const reviewers = () =>
    Object.fromEntries(
      ports.agentRunner.runs
        .filter((started) => started.request.readOnly === true && ports.agentRunner.state(started.runId) === "Running")
        .map((started) => [started.request.role, started.runId]),
    );
  /** The Implementer commits on the Ticket's branch and finishes, so its Reviewers start. */
  async function implement() {
    const sha = await ports.repo.commit(TARGET_REPO, branch(), "Tokens.", { "src/tokens.ts": "dark" }, order().integrationBranch!);
    await ports.agentRunner.finish(ticket().runId!, "Tokens.", {
      branch: branch(),
      commits: [sha],
    });
  }
  return { foreman, ports, order, ticket, run, reviewers, implement };
}

describe("a Ticket whose repo's .sandcastle/Dockerfile can't be read after a restart", () => {
  it("waits for it, read again every minute, and never counts a sandbox start failure", async () => {
    const { ports, order, reviewers, implement } = await building(["frontend", "backend"]);
    // The factory restarts while the Implementer works, and GitHub is down when it reads the repo's Dockerfile again.
    let down = true;
    const read = ports.repoHost.readFile.bind(ports.repoHost);
    ports.repoHost.readFile = async (targetRepo, path) => {
      if (down && path === ".sandcastle/Dockerfile") throw new Error("GitHub answered 503");
      return read(targetRepo, path);
    };
    const clock = new FakeClock(ports.clock.now());
    const restarted = createForeman({ ...ports, clock, eventLog: new InMemoryEventLog(), assistant: new ScriptedAssistant() });
    await restarted.ready();
    const now = () => restarted.orders().find((candidate) => candidate.id === order().id)!;

    await implement();
    for (let minute = 0; minute < 2 * MAX_SANDBOX_FAILURES; minute++) await clock.advance(60 * SECOND);

    expect(Object.keys(reviewers())).toEqual([]);
    expect(restarted.inbox().filter((item) => item.kind === "FailedTicket")).toEqual([]);
    expect(now().runs.filter((run) => run.status === "SandboxFailed" && run.waitedForImage !== true)).toEqual([]);
    expect(now().tickets[0]!.failures ?? 0).toBe(0);
    // Said once, not at every try.
    const said = now().conversation.filter((message) => message.text.startsWith("Couldn't read .sandcastle/Dockerfile"));
    expect(said.map((message) => message.text)).toEqual([
      "Couldn't read .sandcastle/Dockerfile from kobikis/demo-factory's default branch: GitHub answered 503. The Order's next Run waits; the factory reads it again every minute.",
    ]);

    down = false;
    await clock.advance(60 * SECOND);
    await clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "frontend"]);
    expect(now().tickets[0]!.state).toBe("InReview");
  });
});

describe("an Implementer Run that fails to start its sandbox", () => {
  it("shows as a sandbox start failure, not Failed, and isn't a failed attempt: the same attempt starts again after a short backoff", async () => {
    const { ports, ticket, run, order } = await building();
    const first = ticket().runId!;

    await ports.agentRunner.failSandbox(first, SANDBOX_ERROR);

    expect(run(first)).toMatchObject({
      status: "SandboxFailed",
      failure: SANDBOX_ERROR,
      attempt: 1,
    });
    expect(ticket().state).toBe("Retrying");
    expect(ticket().failures ?? 0).toBe(0);
    expect(order().conversation.at(-1)?.text).toContain("not a failed attempt");
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS - SECOND);
    expect(ticket().runId).toBe(first);

    await ports.clock.advance(SECOND);

    const retry = ticket().runId!;
    expect(retry).not.toBe(first);
    expect(run(retry)).toMatchObject({ status: "Running", attempt: 1 });
    expect(ticket().state).toBe("Running");
  });

  it(`reaches the Inbox as a Failed Ticket, with the sandbox error as the reason, after ${MAX_SANDBOX_FAILURES} in a row`, async () => {
    const { foreman, ports, ticket } = await building();
    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      await ports.agentRunner.failSandbox(ticket().runId!, SANDBOX_ERROR);
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }
    const last = ticket().runId!;

    await ports.agentRunner.failSandbox(last, SANDBOX_ERROR);
    await ports.clock.advance(60 * 60 * SECOND);

    expect(ticket().state).toBe("Failed");
    const item = foreman.inbox().find((candidate) => candidate.kind === "FailedTicket");
    expect(item).toMatchObject({ ticketId: ticket().id });
    expect(item?.kind === "FailedTicket" && item.attempts.map((attempt) => attempt.reason)).toEqual([expect.stringContaining(SANDBOX_ERROR)]);
    expect((await ports.tracker.getTicket(ticket().id))?.labels).toContain("ready-for-human");
  });

  it("counts only sandbox start failures in a row: a Run whose agent got going starts the count again", async () => {
    const { ports, ticket } = await building();
    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      await ports.agentRunner.failSandbox(ticket().runId!, SANDBOX_ERROR);
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }

    await ports.agentRunner.progress(ticket().runId!, {
      kind: "text",
      text: "Reading the tokens.",
    });
    await ports.agentRunner.fail(ticket().runId!, "The tests would not pass.");
    await ports.clock.advance(60 * SECOND);
    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      await ports.agentRunner.failSandbox(ticket().runId!, SANDBOX_ERROR);
      expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }
  });
});

describe("a Reviewer Run that fails to start its sandbox", () => {
  it("doesn't stop the other Reviewers or fail the Implementer's attempt: that Reviewer alone starts again, and the work lands", async () => {
    const { ports, ticket, run, reviewers, implement } = await building(["backend", "frontend", "devops"]);
    const implementer = ticket().runId!;
    await implement();
    const { backend, frontend, devops } = reviewers();

    await ports.agentRunner.failSandbox(devops!, SANDBOX_ERROR);

    expect(run(devops!)).toMatchObject({
      status: "SandboxFailed",
      failure: SANDBOX_ERROR,
    });
    expect(ports.agentRunner.state(backend!)).toBe("Running");
    expect(ports.agentRunner.state(frontend!)).toBe("Running");
    expect(run(implementer).status).toBe("Finished");
    expect(ticket().state).toBe("InReview");
    expect(ticket().failures ?? 0).toBe(0);

    // The others pass while the devops Reviewer waits out its backoff: the round isn't over yet.
    await ports.agentRunner.finish(backend!, PASS);
    await ports.agentRunner.finish(frontend!, PASS);
    expect(ticket().state).toBe("InReview");

    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    const again = reviewers().devops!;
    expect(again).not.toBe(devops);
    expect(run(again)).toMatchObject({
      role: "devops",
      reviewer: true,
      status: "Running",
      attempt: 1,
    });

    await ports.agentRunner.finish(again, PASS);

    expect(ticket().state).toBe("Done");
  });

  it("counts each Reviewer's failures alone: three that fail together twice, then start, never fail the Ticket", async () => {
    const { foreman, ports, ticket, reviewers, implement } = await building(["backend", "frontend", "devops"]);
    await implement();

    for (let together = 1; together <= 2; together++) {
      for (const runId of Object.values(reviewers())) await ports.agentRunner.failSandbox(runId, SANDBOX_ERROR);
      expect(ticket().state).toBe("InReview");
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "devops", "frontend"]);
    for (const runId of Object.values(reviewers())) await ports.agentRunner.finish(runId, PASS);

    expect(ticket().state).toBe("Done");
    expect(foreman.inbox().some((item) => item.kind === "FailedTicket")).toBe(false);
  });

  it(`fails the Ticket once one Reviewer fails ${MAX_SANDBOX_FAILURES} times in a row`, async () => {
    const { foreman, ports, ticket, reviewers, implement } = await building(["backend", "frontend"]);
    await implement();

    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      await ports.agentRunner.failSandbox(reviewers().frontend!, SANDBOX_ERROR);
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }
    await ports.agentRunner.failSandbox(reviewers().frontend!, SANDBOX_ERROR);

    expect(ticket().state).toBe("Failed");
    expect(foreman.inbox().find((item) => item.kind === "FailedTicket")).toMatchObject({ ticketId: ticket().id });
  });
});

/** A Foreman in the fake world, with what the tests below read of it. */
function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const latest = (role?: string) => ports.agentRunner.runs.filter((started) => role === undefined || started.request.role === role).at(-1)!;
  const order = () => foreman.orders()[0]!;
  const run = (runId: string) => order().runs.find((candidate) => candidate.id === runId)!;
  async function start() {
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
    if (!started.ok) throw new Error(started.error);
  }
  /** Grilling, the spec Gate and Ticketing, then one Ticket built and reviewed: its first Verifier Run is working. */
  async function verifying() {
    await start();
    const scenarios = [
      "A visitor who switches to dark mode still sees it after reloading the page.",
      "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
      "Switching themes never loses text typed into an open form.",
    ];
    await ports.agentRunner.finish(latest().runId, `Done.\n<holdout-scenarios>${JSON.stringify(scenarios)}</holdout-scenarios>`);
    await ports.agentRunner.finish(latest().runId, "# Dark mode\n\nA toggle.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    const tickets = [{ key: "T1", title: "Toggle", body: "A toggle.", roles: ["frontend"], risk: "low", blockedBy: [] }];
    await ports.agentRunner.finish(latest().runId, "```json\n" + JSON.stringify(tickets) + "\n```");
    await ports.agentRunner.finishReviewed(order().tickets[0]!.runId!, "Added the toggle.");
    expect(latest("verifier")).toBeDefined();
  }
  return { ports, foreman, latest, order, run, start, verifying };
}

describe("a Run of no Ticket that fails to start its sandbox", () => {
  it(`is a grilling PM Run that starts again after the backoff, and fails as any Run would only after ${MAX_SANDBOX_FAILURES} in a row`, async () => {
    const { ports, latest, order, run, start } = factory();
    await start();

    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      const failed = latest().runId;
      await ports.agentRunner.failSandbox(failed, SANDBOX_ERROR);
      expect(run(failed)).toMatchObject({ status: "SandboxFailed", failure: SANDBOX_ERROR });
      expect(order().conversation.at(-1)?.text).toContain("not a failed attempt");
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS - SECOND);
      expect(latest().runId).toBe(failed);
      await ports.clock.advance(SECOND);
      expect(latest()).toMatchObject({ request: { role: "pm" } });
      expect(ports.agentRunner.state(latest().runId)).toBe("Running");
    }
    const last = latest().runId;

    await ports.agentRunner.failSandbox(last, SANDBOX_ERROR);
    await ports.clock.advance(60 * 60 * SECOND);

    expect(run(last)).toMatchObject({ status: "Failed", failure: SANDBOX_ERROR });
    expect(latest().runId).toBe(last);
    expect(order().phase).toBe("Grilling");
  });

  it("is a Verifier Run that starts again for the same round without using up one of its attempts", async () => {
    const { ports, latest, order, verifying } = factory();
    await verifying();
    const first = latest("verifier").runId;

    await ports.agentRunner.failSandbox(first, SANDBOX_ERROR);
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    const again = latest("verifier").runId;
    expect(again).not.toBe(first);
    expect(latest("verifier").request.role).toBe("verifier");
    expect(order().holdout!.rounds).toEqual([{ number: 1, runId: again }]);
    await ports.agentRunner.finish(again, cannedVerdict(latest("verifier").request.prompt));
    expect(order().phase).toBe("MergeGate");
  });

  it("is an Onboarding Run that starts again after the backoff", async () => {
    const { ports, latest, order, start } = factory();
    ports.repoHost.setFiles(TARGET_REPO, []);
    await start();
    const first = latest().runId;
    expect(order().phase).toBe("Onboarding");

    await ports.agentRunner.failSandbox(first, SANDBOX_ERROR);
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    expect(latest().runId).not.toBe(first);
    expect(latest().request.role).toBe("devops");
    expect(order().phase).toBe("Onboarding");
  });

  it("is a Retro Run that starts again after the backoff, rather than closing the Order without a retro", async () => {
    const { ports, foreman, latest, order, verifying } = factory();
    await verifying();
    await ports.agentRunner.finish(latest("verifier").runId, cannedVerdict(latest("verifier").request.prompt));
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    const first = latest("retro").runId;
    expect(latest("retro").request.role).toBe("retro");

    await ports.agentRunner.failSandbox(first, SANDBOX_ERROR);
    expect(order().phase).toBe("Retro");
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    expect(latest("retro").runId).not.toBe(first);
    expect(latest("retro").request.role).toBe("retro");
    expect(order().phase).toBe("Retro");
  });

  it("isn't started again once its Order was abandoned meanwhile", async () => {
    const { ports, foreman, latest, order, start } = factory();
    await start();
    const failed = latest().runId;

    await ports.agentRunner.failSandbox(failed, SANDBOX_ERROR);
    await foreman.execute({ type: "AbandonOrder", orderId: order().id, from: "ui" });
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    expect(latest().runId).toBe(failed);
  });
});
