import { describe, expect, it } from "vitest";
import { InMemoryTracker } from "./fakes/index.ts";
import { orderTicketId, orderTracker, ticketRef, trackerTicketId } from "./ticket-ids.ts";

const ORDER = { targetRepo: "kobikis/example-api" };
const OTHER = "kobikis/example-web";

describe("an Order's Ticket ids", () => {
  it("keeps the first repo's ids bare and names another repo's owner/name#n", () => {
    expect(orderTicketId(ORDER, ORDER.targetRepo, "12")).toBe("12");
    expect(orderTicketId(ORDER, OTHER, "12")).toBe(`${OTHER}#12`);
    expect(ticketRef(ORDER, "12")).toEqual({ targetRepo: ORDER.targetRepo, trackerId: "12" });
    expect(ticketRef(ORDER, `${OTHER}#12`)).toEqual({ targetRepo: OTHER, trackerId: "12" });
    expect(trackerTicketId(`${OTHER}#12`)).toBe("12");
    expect(trackerTicketId("12")).toBe("12");
  });

  it("hands the first repo's tracker back as it is", () => {
    const tracker = new InMemoryTracker();
    expect(orderTracker(ORDER, ORDER.targetRepo, tracker)).toBe(tracker);
  });

  it("names another repo's Tickets and their blockers as the Order does, and its tracker sees its own numbers", async () => {
    const raw = new InMemoryTracker();
    const tracker = orderTracker(ORDER, OTHER, raw);

    const first = await tracker.createTicket({ title: "Call /export", body: "Fetch the CSV.", labels: ["order:1"] });
    const second = await tracker.createTicket({ title: "Export button", body: "A button.", labels: ["order:1"], blockedBy: [first.id] });
    await tracker.comment(second.id, "Waits for the call.");

    expect(first.id).toBe(`${OTHER}#1`);
    expect(second).toMatchObject({ id: `${OTHER}#2`, blockedBy: [`${OTHER}#1`] });
    expect((await raw.getTicket("2"))?.blockedBy).toEqual(["1"]);
    expect((await raw.listComments("2")).map((comment) => comment.body)).toEqual(["Waits for the call."]);
    expect((await tracker.frontier({ labels: ["order:1"], state: "open" })).map((ticket) => ticket.id)).toEqual([`${OTHER}#1`]);
    await tracker.closeTicket(first.id);
    expect((await tracker.getTicket(`${OTHER}#1`))?.state).toBe("closed");
    expect((await tracker.frontier({ labels: ["order:1"], state: "open" })).map((ticket) => ticket.id)).toEqual([`${OTHER}#2`]);
  });
});
