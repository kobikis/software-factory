import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";

const TICKETS = [{ key: "T1", title: "Persist the choice", body: "Remember the theme across visits.", roles: ["backend", "frontend"], risk: "low", blockedBy: [] }];

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

/** An Order whose one Ticket's Implementer finished: its backend and frontend Reviewers are working. */
async function inReview() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(TICKETS));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  const sha = await ports.repo.commit(TARGET_REPO, branch, "Save the theme", { "src/store.ts": "save" }, integrationBranch);
  await ports.agentRunner.finish(ticket().runId!, "Saved the theme.", { branch, commits: [sha] });
  /** The Reviewer Runs working now, by Role. */
  const reviewers = () =>
    Object.fromEntries(
      ports.agentRunner.runs
        .filter((run) => run.request.readOnly === true && ports.agentRunner.state(run.runId) === "Running")
        .map((run) => [run.request.role, run]),
    );
  const comments = async () => (await ports.tracker.listComments(ticket().id)).map((comment) => comment.body);
  return { ports, order, ticket, reviewers, comments };
}

describe("Verdicts that match their findings", () => {
  it("ask each Reviewer to mark every finding blocking or not", async () => {
    const { reviewers } = await inReview();

    expect(reviewers().backend!.request.prompt).toContain("[blocking]");
    expect(reviewers().backend!.request.prompt).toContain("[non-blocking]");
  });

  it("ask a Reviewer that requests changes without a finding once more, then count it as a failed review", async () => {
    const { ports, order, ticket, reviewers, comments } = await inReview();
    const first = reviewers().backend!;

    await ports.agentRunner.finish(first.runId, "This needs more work.\n\n<verdict>changes</verdict>");

    const again = reviewers().backend!;
    expect(again.runId).not.toBe(first.runId);
    expect(again.request).toMatchObject({ role: "backend", readOnly: true, ticketId: ticket().id });
    expect(again.request.prompt).toContain("Your verdict last time contradicted your findings: it requested changes without a blocking finding.");
    expect(order().runs.find((run) => run.id === first.runId)).toMatchObject({ status: "Finished", reviewer: true });
    expect(order().runs.find((run) => run.id === first.runId)?.verdict).toBeUndefined();
    expect(ticket().state).toBe("InReview");
    expect(await comments()).toContainEqual(
      "The backend Reviewer's verdict contradicted its findings (it requested changes without a blocking finding), so it is asked again.",
    );

    // The frontend Reviewer passing doesn't end the round while the backend Reviewer is asked again.
    await ports.agentRunner.finish(reviewers().frontend!.runId, "Fine.\n\n<verdict>pass</verdict>");
    expect(ticket().state).toBe("InReview");

    await ports.agentRunner.finish(again.runId, "<verdict>changes</verdict>");

    expect(order().runs.find((run) => run.id === again.runId)).toMatchObject({ status: "Failed" });
    expect(order().runs.find((run) => run.id === again.runId)?.failure).toBe(
      "The backend Reviewer's verdict contradicted its findings again: it requested changes without a blocking finding.",
    );
    expect(ticket().state).toBe("Retrying");
  });

  it("ask a Reviewer that passes the work with a blocking finding once more, and go on when its verdict then holds", async () => {
    const { ports, order, ticket, reviewers } = await inReview();
    const first = reviewers().frontend!;
    await ports.agentRunner.finish(reviewers().backend!.runId, "1. [non-blocking] The name could be shorter.\n\n<verdict>pass</verdict>");

    await ports.agentRunner.finish(first.runId, "1. [blocking] The saved theme is never read back.\n\n<verdict>pass</verdict>");

    const again = reviewers().frontend!;
    expect(again.runId).not.toBe(first.runId);
    expect(again.request.prompt).toContain("it passed the work with 1 blocking finding");
    expect(ticket().state).toBe("InReview");

    await ports.agentRunner.finish(again.runId, "1. [blocking] The saved theme is never read back.\n\n<verdict>changes</verdict>");

    expect(order().runs.find((run) => run.id === again.runId)).toMatchObject({ status: "Finished", verdict: "ChangesRequested" });
    expect(ticket().state).toBe("Running");
    const pass = ports.agentRunner.runs.find((run) => run.runId === ticket().runId)!;
    expect(pass.request.prompt).toContain("The saved theme is never read back.");
  });

  it("give a Reviewer asked again no third chance, even when its sandbox failed in between", async () => {
    const { ports, order, ticket, reviewers } = await inReview();
    await ports.agentRunner.finish(reviewers().backend!.runId, "<verdict>changes</verdict>");
    await ports.agentRunner.failSandbox(reviewers().backend!.runId, "The sandbox failed to start.");

    await ports.clock.advance(60_000);
    const restarted = reviewers().backend!;
    await ports.agentRunner.finish(restarted.runId, "<verdict>changes</verdict>");

    expect(order().runs.find((run) => run.id === restarted.runId)).toMatchObject({ status: "Failed" });
    expect(ticket().state).toBe("Retrying");
  });

  it("let a passing verdict with only non-blocking notes land, as before", async () => {
    const { ports, ticket, reviewers } = await inReview();

    await ports.agentRunner.finish(reviewers().backend!.runId, "- [non-blocking] Consider a constant.\n\n<verdict>pass</verdict>");
    await ports.agentRunner.finish(reviewers().frontend!.runId, "No findings.\n\n<verdict>pass</verdict>");

    expect(ticket().state).toBe("Done");
  });
});
