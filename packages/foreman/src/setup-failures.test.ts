import { describe, expect, it } from "vitest";
import { createForeman, MAX_SETUP_FAILURES, SETUP_RETRY_BACKOFF_MS } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/demo-factory";
const PASS = "No findings.\n\n<verdict>pass</verdict>";
const SETUP =
  "The Run failed during sandbox setup, before its agent started: error: failed to delete '…/.git/worktrees/x': Permission denied";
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

describe("an Implementer Run that fails during sandbox setup", () => {
  it("shows as a setup failure, not Failed, and isn't a failed attempt: the same attempt starts again after a short backoff", async () => {
    const { ports, ticket, run, order } = await building();
    const first = ticket().runId!;

    await ports.agentRunner.failSetup(first, SETUP);

    expect(run(first)).toMatchObject({
      status: "SetupFailed",
      failure: SETUP,
      attempt: 1,
    });
    expect(ticket().state).toBe("Retrying");
    expect(ticket().failures ?? 0).toBe(0);
    expect(order().conversation.at(-1)?.text).toContain("not a failed attempt");
    await ports.clock.advance(SETUP_RETRY_BACKOFF_MS - SECOND);
    expect(ticket().runId).toBe(first);

    await ports.clock.advance(SECOND);

    const retry = ticket().runId!;
    expect(retry).not.toBe(first);
    expect(run(retry)).toMatchObject({ status: "Running", attempt: 1 });
    expect(ticket().state).toBe("Running");
  });

  it(`reaches the Inbox as a Failed Ticket, with the setup error as the reason, after ${MAX_SETUP_FAILURES} in a row`, async () => {
    const { foreman, ports, ticket } = await building();
    for (let failure = 1; failure < MAX_SETUP_FAILURES; failure++) {
      await ports.agentRunner.failSetup(ticket().runId!, SETUP);
      await ports.clock.advance(SETUP_RETRY_BACKOFF_MS);
    }
    const last = ticket().runId!;

    await ports.agentRunner.failSetup(last, SETUP);
    await ports.clock.advance(60 * 60 * SECOND);

    expect(ticket().state).toBe("Failed");
    const item = foreman.inbox().find((candidate) => candidate.kind === "FailedTicket");
    expect(item).toMatchObject({ ticketId: ticket().id });
    expect(item?.kind === "FailedTicket" && item.attempts.map((attempt) => attempt.reason)).toEqual([expect.stringContaining(SETUP)]);
    expect((await ports.tracker.getTicket(ticket().id))?.labels).toContain("ready-for-human");
  });

  it("counts only setup failures in a row: a Run whose agent got going starts the count again", async () => {
    const { ports, ticket } = await building();
    for (let failure = 1; failure < MAX_SETUP_FAILURES; failure++) {
      await ports.agentRunner.failSetup(ticket().runId!, SETUP);
      await ports.clock.advance(SETUP_RETRY_BACKOFF_MS);
    }

    await ports.agentRunner.progress(ticket().runId!, {
      kind: "text",
      text: "Reading the tokens.",
    });
    await ports.agentRunner.fail(ticket().runId!, "The tests would not pass.");
    await ports.clock.advance(60 * SECOND);
    for (let failure = 1; failure < MAX_SETUP_FAILURES; failure++) {
      await ports.agentRunner.failSetup(ticket().runId!, SETUP);
      expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
      await ports.clock.advance(SETUP_RETRY_BACKOFF_MS);
    }
  });
});

describe("a Reviewer Run that fails during sandbox setup", () => {
  it("doesn't stop the other Reviewers or fail the Implementer's attempt: that Reviewer alone starts again, and the work lands", async () => {
    const { ports, ticket, run, reviewers, implement } = await building(["backend", "frontend", "devops"]);
    const implementer = ticket().runId!;
    await implement();
    const { backend, frontend, devops } = reviewers();

    await ports.agentRunner.failSetup(devops!, SETUP);

    expect(run(devops!)).toMatchObject({
      status: "SetupFailed",
      failure: SETUP,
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

    await ports.clock.advance(SETUP_RETRY_BACKOFF_MS);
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
      for (const runId of Object.values(reviewers())) await ports.agentRunner.failSetup(runId, SETUP);
      expect(ticket().state).toBe("InReview");
      await ports.clock.advance(SETUP_RETRY_BACKOFF_MS);
    }

    expect(Object.keys(reviewers()).sort()).toEqual(["backend", "devops", "frontend"]);
    for (const runId of Object.values(reviewers())) await ports.agentRunner.finish(runId, PASS);

    expect(ticket().state).toBe("Done");
    expect(foreman.inbox().some((item) => item.kind === "FailedTicket")).toBe(false);
  });

  it(`fails the Ticket once one Reviewer fails ${MAX_SETUP_FAILURES} times in a row`, async () => {
    const { foreman, ports, ticket, reviewers, implement } = await building(["backend", "frontend"]);
    await implement();

    for (let failure = 1; failure < MAX_SETUP_FAILURES; failure++) {
      await ports.agentRunner.failSetup(reviewers().frontend!, SETUP);
      await ports.clock.advance(SETUP_RETRY_BACKOFF_MS);
    }
    await ports.agentRunner.failSetup(reviewers().frontend!, SETUP);

    expect(ticket().state).toBe("Failed");
    expect(foreman.inbox().find((item) => item.kind === "FailedTicket")).toMatchObject({ ticketId: ticket().id });
  });
});
