import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

async function grillingOrder() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({
    type: "StartOrder",
    request: "Add a dark mode toggle",
    targetRepo: "kobikis/example-app",
  });
  if (!started.ok) throw new Error(started.error);
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  return { foreman, ports, events, orderId: started.orderId, order };
}

/** An Order whose grilling is over and whose spec waits at the spec Gate. */
async function orderAtSpecGate() {
  const context = await grillingOrder();
  const { ports, foreman } = context;
  await ports.agentRunner.ask("run-1", [{ question: "Who is this for?", recommendedAnswer: "Everyone." }]);
  await foreman.execute({ type: "Answer", orderId: context.orderId, text: "1 yes", from: "ui" });
  await ports.agentRunner.finish("run-1", "That's everything I need.");
  await ports.agentRunner.finish("run-2", SPEC);
  const item = foreman.inbox()[0]!;
  if (item.kind !== "SpecGate") throw new Error(`Expected the spec Gate, got ${item.kind}`);
  return { ...context, item };
}

describe("writing the spec", () => {
  it("starts a PM Run with to-spec and the grilling transcript once grilling ends", async () => {
    const { foreman, ports, orderId, order, events } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?", recommendedAnswer: "Everyone." }]);
    await foreman.execute({ type: "Answer", orderId, text: "Just admins", from: "slack" });

    await ports.agentRunner.finish("run-1", "That's everything I need.");

    expect(ports.agentRunner.runs[1]).toEqual({
      runId: "run-2",
      request: {
        role: "pm",
        orderId,
        targetRepo: "kobikis/example-app",
        image: FAKE_BASE_IMAGE,
        prompt: expect.stringMatching(/^\/mattpocock-skills:to-spec /),
        model: "claude-opus-5-5",
        budgetUsd: 5,
      },
    });
    const prompt = ports.agentRunner.runs[1]!.request.prompt;
    expect(prompt).toContain("Add a dark mode toggle");
    expect(prompt).toContain("Who is this for?");
    expect(prompt).toContain("Just admins");
    expect(order()).toMatchObject({
      phase: "Grilling",
      runs: [
        { id: "run-1", status: "Finished" },
        { id: "run-2", role: "pm", status: "Running" },
      ],
    });
    expect(events.at(-1)).toMatchObject({ type: "RunStarted", runId: "run-2" });
  });

  it("publishes the spec to the tracker labelled ready-for-agent and stops the Order at the spec Gate", async () => {
    const { ports, order, events, foreman } = await orderAtSpecGate();

    const published = await ports.tracker.listTickets();
    expect(published).toEqual([
      expect.objectContaining({ title: "Dark mode toggle", body: SPEC, labels: ["ready-for-agent"], state: "open" }),
    ]);
    expect(order()).toMatchObject({
      phase: "SpecGate",
      spec: { ticketId: published[0]!.id, title: "Dark mode toggle", body: SPEC },
      runs: [{ status: "Finished" }, { status: "Finished" }],
    });
    expect(foreman.status().inboxCount).toBe(1);
    expect(events.slice(-3).map((event) => event.type)).toEqual(["RunFinished", "OrderPhaseChanged", "InboxItemOpened"]);
  });

  it("titles a spec without a heading after the Order's request", async () => {
    const { foreman, ports, orderId } = await grillingOrder();
    await ports.agentRunner.finish("run-1");

    await ports.agentRunner.finish("run-2", "Just a toggle.");

    expect(foreman.orders().find((o) => o.id === orderId)?.spec?.title).toBe("Spec: Add a dark mode toggle");
  });

  it("tells the owner when the spec can't be published, and leaves the Order in Grilling", async () => {
    const { ports, order, foreman } = await grillingOrder();
    ports.tracker.createTicket = async () => {
      throw new Error("tracker is down");
    };
    await ports.agentRunner.finish("run-1");

    await ports.agentRunner.finish("run-2", SPEC);

    expect(order().phase).toBe("Grilling");
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: expect.stringContaining("tracker is down"),
    });
    expect(foreman.inbox()).toEqual([]);
  });
});

describe("the Inbox", () => {
  it("lists the spec Gate as an open item for the Order", async () => {
    const { foreman, orderId, order, events } = await orderAtSpecGate();

    const item = {
      id: expect.any(String),
      kind: "SpecGate",
      orderId,
      openedAt: "2026-12-04T10:00:00.000Z",
      title: "Approve the spec: Dark mode toggle",
      spec: order().spec,
      estimate: { targetRepo: "kobikis/example-app", orders: 0, defaultCapUsd: 20 },
    };
    expect(foreman.inbox()).toEqual([item]);
    expect(events.at(-1)).toEqual({ type: "InboxItemOpened", at: "2026-12-04T10:00:00.000Z", item, order: order() });
  });

  it("starts empty", async () => {
    const { foreman } = await grillingOrder();

    expect(foreman.inbox()).toEqual([]);
    expect(foreman.status().inboxCount).toBe(0);
  });
});

describe("approving the spec Gate", () => {
  it.each(["slack", "ui"] as const)("from %s resolves the item and moves the Order to Ticketing", async (from) => {
    const { foreman, item, order, events, orderId } = await orderAtSpecGate();

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from });

    expect(result).toEqual({ ok: true, orderId });
    expect(foreman.inbox()).toEqual([]);
    expect(foreman.status().inboxCount).toBe(0);
    expect(order().phase).toBe("Ticketing");
    // Then the Ticketing Run starts (see ticketing.test.ts).
    expect(events.slice(-3, -1)).toEqual([
      {
        type: "InboxItemResolved",
        at: "2026-12-04T10:00:00.000Z",
        item: { ...item, resolution: { outcome: "Approved", at: "2026-12-04T10:00:00.000Z", from } },
        order: expect.objectContaining({ id: orderId }),
      },
      expect.objectContaining({ type: "OrderPhaseChanged", order: expect.objectContaining({ phase: "Ticketing" }) }),
    ]);
  });

  it("refuses to resolve the same item twice, so a second Surface can't act on it again", async () => {
    const { foreman, item, events } = await orderAtSpecGate();
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    const before = events.length;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("already") });
    expect(events).toHaveLength(before);
  });

  it.each([
    ["an unknown item", { itemId: "no-such-item", decision: "approve", from: "ui" }],
    ["an unknown decision", { decision: "maybe", from: "ui" }],
    ["a decision without a Surface", { decision: "approve" }],
    ["a rejection without a comment", { decision: "reject", from: "ui", comment: "   " }],
  ])("refuses %s", async (_, fields) => {
    const { foreman, item, events } = await orderAtSpecGate();
    const before = events.length;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, ...fields } as never);

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toHaveLength(before);
    expect(foreman.inbox()).toHaveLength(1);
  });
});

describe("rejecting the spec Gate", () => {
  it.each(["slack", "ui"] as const)("from %s with a comment resumes grilling with it", async (from) => {
    const { foreman, ports, item, order, events, orderId } = await orderAtSpecGate();

    const result = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "reject",
      comment: "  It must follow the OS setting too.  ",
      from,
    });

    expect(result).toEqual({ ok: true, orderId });
    expect(foreman.inbox()).toEqual([]);
    expect(order()).toMatchObject({ phase: "Grilling", awaitingAnswer: false });
    expect(order().runs.at(-1)).toMatchObject({ id: "run-3", role: "pm", status: "Running" });
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Owner",
      text: "It must follow the OS setting too.",
      from,
    });
    const prompt = ports.agentRunner.runs[2]!.request.prompt;
    expect(prompt).toMatch(/^\/mattpocock-skills:grill-with-docs /);
    expect(prompt).toContain("It must follow the OS setting too.");
    expect(prompt).toContain(SPEC);
    expect(events.find((event) => event.type === "InboxItemResolved")).toMatchObject({
      item: { resolution: { outcome: "Rejected", from, comment: "It must follow the OS setting too." } },
    });
  });

  it("takes the spec off ready-for-agent and records why on the tracker", async () => {
    const { foreman, ports, item, order } = await orderAtSpecGate();
    const specId = order().spec!.ticketId;

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", comment: "Too vague", from: "ui" });

    expect((await ports.tracker.getTicket(specId))?.labels).toEqual([]);
    expect(await ports.tracker.listComments(specId)).toEqual([
      expect.objectContaining({ body: expect.stringContaining("Too vague") }),
    ]);
  });

  it("opens a new spec Gate for the rewritten spec and closes the rejected one as superseded", async () => {
    const { foreman, ports, item, order } = await orderAtSpecGate();
    const firstId = order().spec!.ticketId;
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", comment: "Too vague", from: "ui" });

    await ports.agentRunner.finish("run-3");
    await ports.agentRunner.finish("run-4", "# Dark mode toggle v2\n\nFollows the OS.");

    const second = foreman.inbox();
    expect(second).toEqual([expect.objectContaining({ kind: "SpecGate", title: "Approve the spec: Dark mode toggle v2" })]);
    expect(second[0]!.id).not.toBe(item.id);
    expect(order()).toMatchObject({ phase: "SpecGate", spec: { title: "Dark mode toggle v2" } });
    expect(order().spec!.ticketId).not.toBe(firstId);
    expect((await ports.tracker.getTicket(firstId))?.state).toBe("closed");
    expect((await ports.tracker.listComments(firstId)).at(-1)?.body).toContain(`#${order().spec!.ticketId}`);
  });
});

describe("abandoning an Order at the spec Gate", () => {
  it("withdraws its Inbox item", async () => {
    const { foreman, item, events } = await orderAtSpecGate();

    await foreman.execute({ type: "AbandonOrder", orderId: item.orderId, from: "slack" });

    expect(foreman.inbox()).toEqual([]);
    expect(events.find((event) => event.type === "InboxItemResolved")).toMatchObject({
      item: { id: item.id, resolution: { outcome: "Withdrawn", from: "slack" } },
    });
  });
});
