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

  it("matches a repo however its name is cased, as GitHub does, and names it as the Order spells it", async () => {
    const order = { targetRepo: "Kobikis/Example-API", targetRepos: ["Kobikis/Example-API", "Kobikis/Example-Web"] };
    expect(orderTicketId(order, "kobikis/example-api", "12")).toBe("12");
    expect(orderTicketId(order, "kobikis/example-web", "12")).toBe("Kobikis/Example-Web#12");
    expect(ticketRef(order, "kobikis/EXAMPLE-web#12")).toEqual({ targetRepo: "Kobikis/Example-Web", trackerId: "12" });

    const raw = new InMemoryTracker();
    expect(orderTracker(order, "kobikis/example-api", raw)).toBe(raw);
    const web = orderTracker(order, "Kobikis/Example-Web", raw);
    const button = await web.createTicket({ title: "Export button", body: "A button." });
    // A blocker another repo's tracker wrote with GitHub's casing is this repo's own Ticket.
    expect((await web.getTicket("kobikis/example-web#1"))?.id).toBe(button.id);
    const later = await web.createTicket({ title: "Spinner", body: "s", blockedBy: ["kobikis/example-web#1"] });
    expect((await raw.getTicket(later.id.split("#")[1]!))?.blockedBy).toEqual(["1"]);
  });
});
