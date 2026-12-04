import { describe, expect, it, vi } from "vitest";
import { createForeman } from "../index.ts";
import { CANNED_TICKETS, CannedGrillingAgentRunner, createFakePorts } from "./index.ts";

describe("the canned agent runner", () => {
  it("takes an Order from grilling through Ticketing and every Ticket to Verifying on its own", async () => {
    const agentRunner = new CannedGrillingAgentRunner({ ticketRunMs: 0 });
    const ports = createFakePorts({ agentRunner });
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

    await vi.waitFor(() => expect(order().phase).toBe("Verifying"));
    expect(order().tickets.map((ticket) => ticket.title)).toEqual(CANNED_TICKETS.map((ticket) => ticket.title));
    expect(order().tickets.every((ticket) => ticket.state === "Done")).toBe(true);
    const ticketRuns = agentRunner.runs.filter((run) => run.request.ticketId !== undefined);
    expect(ticketRuns).toHaveLength(CANNED_TICKETS.length);
    // Every canned Run reports a small Cost, so the UI has spend to show.
    expect(order().runs.every((run) => (run.cost?.estimatedUsd ?? 0) > 0)).toBe(true);
    expect(foreman.costs().today.factory.estimatedUsd).toBeCloseTo(order().cost.total.estimatedUsd);
  });
});
