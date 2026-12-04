import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

/** An Order whose spec the owner just approved, so its Ticketing Run is the latest Run. */
async function orderInTicketing(options: { maxConcurrentRuns?: number } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({
    type: "StartOrder",
    request: "Add a dark mode toggle",
    targetRepo: "kobikis/example-app",
  });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", SPEC);
  const item = foreman.inbox()[0]!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const latestRun = () => ports.agentRunner.runs.at(-1)!;
  return { foreman, ports, events, orderId, order, latestRun, specTicketId: order().spec!.ticketId };
}

/** What a Ticketing Run ends with: Tickets as a JSON block, blockers first. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

const THREE_TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember the theme.", roles: ["backend", "frontend"], blockedBy: ["T1"] },
  { key: "T3", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: ["T1"] },
];

describe("the Ticketing Run", () => {
  it("starts when the spec Gate is approved, with to-tickets and the approved spec", async () => {
    const { ports, orderId, order, events, specTicketId } = await orderInTicketing();

    expect(ports.agentRunner.runs[2]).toEqual({
      runId: "run-3",
      request: { role: "pm", orderId, prompt: expect.stringMatching(/^\/mattpocock-skills:to-tickets /) },
    });
    const prompt = ports.agentRunner.runs[2]!.request.prompt;
    expect(prompt).toContain(SPEC);
    expect(prompt).toContain(`#${specTicketId}`);
    expect(order()).toMatchObject({ phase: "Ticketing", runs: [{}, {}, { id: "run-3", role: "pm", status: "Running" }] });
    expect(events.at(-1)).toMatchObject({ type: "RunStarted", runId: "run-3" });
  });
});

describe("cutting Tickets", () => {
  it("publishes the Run's Tickets with blockers and Role labels, scoped to the Order, and moves it to Building", async () => {
    const { ports, orderId, order, events } = await orderInTicketing();

    await ports.agentRunner.finish("run-3", ticketsMessage(THREE_TICKETS));

    const orderLabel = `order:${orderId}`;
    const published = await ports.tracker.listTickets({ labels: [orderLabel] });
    expect(published).toEqual([
      {
        id: expect.any(String),
        title: "Theme tokens",
        body: "Add light and dark tokens.",
        labels: ["ready-for-agent", orderLabel, "role:frontend"],
        blockedBy: [],
        state: "open",
      },
      {
        id: expect.any(String),
        title: "Persist the choice",
        body: "Remember the theme.",
        labels: ["ready-for-agent", orderLabel, "role:backend", "role:frontend"],
        blockedBy: [published[0]!.id],
        state: "open",
      },
      expect.objectContaining({ title: "Header toggle", blockedBy: [published[0]!.id] }),
    ]);
    const [t1, t2, t3] = published.map((ticket) => ticket.id);
    expect(order()).toMatchObject({
      phase: "Building",
      tickets: [
        { id: t1, title: "Theme tokens", roles: ["frontend"], blockedBy: [], state: "Running", runId: "run-4" },
        { id: t2, title: "Persist the choice", roles: ["backend", "frontend"], blockedBy: [t1], state: "Blocked" },
        { id: t3, title: "Header toggle", roles: ["frontend"], blockedBy: [t1], state: "Blocked" },
      ],
    });
    expect(order().conversation.at(-1)).toMatchObject({ author: "Factory", text: "Cut 3 Tickets from the spec." });
    expect(events.map((event) => event.type)).toContain("OrderPhaseChanged");
  });
});
