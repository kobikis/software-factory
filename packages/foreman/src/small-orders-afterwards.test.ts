import { describe, expect, it } from "vitest";
import { cannedVerdict, FakeClock, InMemoryEventLog } from "./fakes/index.ts";
import type { ForemanEvent } from "./index.ts";
import { factory, follow, grilling, HOLDOUTS, json, REPO, SMALL, SPEC, TICKET, type Followed } from "./testing/small-orders.ts";

// What happens to a small Order after its first plan (spec #301, ticket #305):
// a rejected spec, a restart at any point, a tracker that refuses, and growth.

/** What the owner sees of the published Ticket, whichever way it reached the Order. */
const PUBLISHED = { title: "Header toggle", roles: ["frontend", "backend"], risk: "medium", areas: ["ui"], touches: ["src/header/**"], targetRepo: REPO };

/** A small Order whose plan waits at the spec Gate. */
async function atGate(): Promise<Followed> {
  const context = await grilling();
  await context.finish(SMALL);
  expect(context.gate()!.plannedTicket).toBeDefined();
  return context;
}

/**
 * Kills the factory, wherever it is, and starts it again on the last
 * checkpoint and the same tracker, Brain and repo. Working Runs are lost.
 */
async function restart({ ports, orderId }: Followed): Promise<Followed> {
  ports.agentRunner.restart();
  const after = factory({ ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() });
  await after.foreman.ready();
  return follow(after, orderId);
}

/** Lets everything that can go on without the outside world do so. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const never = () => new Promise<never>(() => {});

/** The Order is building its one Ticket as the owner approved it, planned by its one grilling Run, and holds no plan any more. */
async function expectBuildingOnce(context: Followed): Promise<void> {
  expect(context.order()).toMatchObject({ phase: "Building", planning: "small", tickets: [{ ...PUBLISHED, state: "Running" }] });
  expect(context.order()).not.toHaveProperty("smallOrderPlan");
  expect(await context.published()).toHaveLength(1);
  expect(context.pmPrompts()).toHaveLength(1);
  expect(context.ports.agentRunner.runs.at(-1)!.request).toMatchObject({ ticketId: context.order().tickets[0]!.id });
}

describe("restarting the factory with a small Order", () => {
  it("at the spec Gate keeps the plan, which approving then publishes", async () => {
    const after = await restart(await atGate());

    expect(after.gate()!.plannedTicket).toMatchObject({ title: TICKET.title, risk: "medium" });
    await after.approve();

    await expectBuildingOnce(after);
  });

  it("while its approval writes the Dossier opens the Gate again, with the plan", async () => {
    const before = await atGate();
    const { commit } = before.ports.brainStore;
    before.ports.brainStore.commit = never;
    void before.approve();
    await settle();
    expect(before.gate()).toBeUndefined();

    before.ports.brainStore.commit = commit;
    const after = await restart(before);
    expect(after.order().phase).toBe("SpecGate");
    await after.approve();

    await expectBuildingOnce(after);
  });

  it("just before its Ticket reaches the tracker publishes the approved plan, with the owner's cap, and starts no PM Run", async () => {
    const before = await atGate();
    const { createTicket } = before.ports.tracker;
    before.ports.tracker.createTicket = never;
    void before.approve(45);
    await settle();

    before.ports.tracker.createTicket = createTicket;
    const after = await restart(before);

    expect(after.gate()).toBeUndefined();
    expect(after.order().costCapUsd).toBe(45);
    await expectBuildingOnce(after);
  });

  it("just after its Ticket reached the tracker takes that one up, as the owner approved it", async () => {
    const before = await atGate();
    const { tracker } = before.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = async (ticket) => {
      await createTicket(ticket);
      return never();
    };
    void before.approve();
    await settle();
    expect(await before.published()).toHaveLength(1);

    tracker.createTicket = createTicket;
    const after = await restart(before);

    expect(after.gate()).toBeUndefined();
    await expectBuildingOnce(after);
    expect(after.said().at(-1)).toBe("Factory: Published the small Order's one Ticket.");
  });

  it("just after its Ticket reached the tracker takes it up by its text when it was retitled meanwhile", async () => {
    const before = await atGate();
    const { tracker } = before.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = async (ticket) => {
      await createTicket({ ...ticket, title: "The header's toggle" });
      return never();
    };
    void before.approve();
    await settle();
    tracker.createTicket = createTicket;

    await expectBuildingOnce(await restart(before));
  });

  it("just before its Ticket reaches the tracker publishes it, whatever other issue carries the Order's label", async () => {
    const before = await atGate();
    const { tracker } = before.ports;
    await tracker.createTicket({ title: "Dark mode ideas", body: "Some notes.", labels: [`order:${before.orderId}`] });
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = never;
    void before.approve();
    await settle();
    tracker.createTicket = createTicket;

    const after = await restart(before);

    expect((await after.published()).map((ticket) => ticket.title)).toEqual(["Dark mode ideas", TICKET.title]);
    expect(after.order()).toMatchObject({ phase: "Building", tickets: [{ ...PUBLISHED, state: "Running" }] });
    expect(after.order().tickets).toHaveLength(1);
  });

  it("goes on to Verifying when the owner closed that Ticket by hand meanwhile", async () => {
    const before = await atGate();
    const { tracker } = before.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = async (ticket) => {
      await createTicket(ticket);
      return never();
    };
    void before.approve();
    await settle();
    tracker.createTicket = createTicket;
    await tracker.closeTicket((await before.published())[0]!.id);

    const after = await restart(before);

    expect(after.order()).toMatchObject({ phase: "Verifying", tickets: [{ ...PUBLISHED, state: "Done" }] });
  });

  it("once its Ticket is being built never publishes it again", async () => {
    const before = await atGate();
    await before.approve();

    const after = await restart(before);
    await after.ports.clock.advance(60_000);

    await expectBuildingOnce(after);
  });
});

describe("a tracker that refuses a small Order's Ticket", () => {
  const REFUSED = "Factory: Couldn't publish the Tickets to the tracker: GitHub is down";

  /** An approved small Order whose Ticket the tracker refused. `back` is the tracker working again. */
  async function refused() {
    const context = await atGate();
    const { tracker } = context.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = async () => {
      throw new Error("GitHub is down");
    };
    expect(await context.approve()).toMatchObject({ ok: true });
    return { context, back: () => void (tracker.createTicket = createTicket) };
  }

  it("leaves it in Ticketing, telling the owner as for a Ticketing Run", async () => {
    const { context } = await refused();

    expect(context.order()).toMatchObject({ phase: "Ticketing", tickets: [], smallOrderPlan: { ticket: { title: TICKET.title } } });
    expect(context.said().at(-1)).toBe(REFUSED);
    expect(context.pmPrompts()).toHaveLength(1);
  });

  it("publishes the plan after a restart, instead of starting a Ticketing Run", async () => {
    const { context, back } = await refused();
    back();

    await expectBuildingOnce(await restart(context));
  });

  it("is asked again on the Foreman's timer, and the owner isn't told of the same trouble twice", async () => {
    const { context, back } = await refused();

    await context.ports.clock.advance(3 * 60_000);
    expect(context.order().phase).toBe("Ticketing");
    expect(context.said().filter((line) => line === REFUSED)).toHaveLength(1);

    back();
    await context.ports.clock.advance(60_000);
    await expectBuildingOnce(context);
  });

  it("has the owner told once, whatever is said in the conversation after that and however often the factory restarts", async () => {
    let { context } = await refused();
    for (const text of ["A notice about something else.", "And another."]) {
      const { stateStore } = context.ports;
      const saved = JSON.parse(JSON.stringify(await stateStore.load())) as { orders: { conversation: unknown[] }[] };
      saved.orders[0]!.conversation.push({ id: text, at: "2026-12-04T10:00:00.000Z", author: "Factory", text });
      await stateStore.save(saved);
      context = await restart(context);
      await context.ports.clock.advance(60_000);
      expect(context.said().at(-1)).toBe(`Factory: ${text}`);
    }

    expect(context.order().phase).toBe("Ticketing");
    expect(context.said().filter((line) => line === REFUSED)).toHaveLength(1);
  });

  it("isn't asked for a second Ticket when it did publish the first but the call failed", async () => {
    const context = await atGate();
    const { tracker } = context.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = async (ticket) => {
      await createTicket(ticket);
      throw new Error("The connection was reset");
    };
    await context.approve();
    expect(context.order().phase).toBe("Ticketing");

    await context.ports.clock.advance(60_000);

    await expectBuildingOnce(context);
  });

  it("isn't asked for the Ticket while it can't say whether it has it", async () => {
    const before = await atGate();
    const { tracker } = before.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = async (ticket) => {
      await createTicket(ticket);
      return never();
    };
    void before.approve();
    await settle();
    tracker.createTicket = createTicket;
    const listTickets = tracker.listTickets.bind(tracker);
    tracker.listTickets = async () => {
      throw new Error("GitHub is down");
    };

    const after = await restart(before);
    expect(after.order().phase).toBe("Ticketing");
    expect(after.said().at(-1)).toBe(REFUSED);

    tracker.listTickets = listTickets;
    await after.ports.clock.advance(60_000);
    await expectBuildingOnce(after);
  });

  it("gets the Ticket once when several things would publish it at the same time", async () => {
    const { context, back } = await refused();
    back();
    const { tracker, clock } = context.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    let asked = 0;
    tracker.createTicket = async (ticket) => {
      asked += 1;
      await settle();
      return createTicket(ticket);
    };

    await Promise.all([
      clock.advance(3 * 60_000),
      context.foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: true }, from: "ui" }),
      context.foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: false }, from: "ui" }),
    ]);

    expect(asked).toBe(1);
    await expectBuildingOnce(context);
  });

  it("never gets it once the owner abandoned the Order", async () => {
    const { context, back } = await refused();
    back();
    await context.foreman.execute({ type: "AbandonOrder", orderId: context.order().id, from: "ui" });

    await context.ports.clock.advance(60_000);
    const after = await restart(context);

    expect(after.order().phase).toBe("Abandoned");
    expect(await after.published()).toEqual([]);
  });
});

describe("an approval the factory couldn't finish", () => {
  it("still has the plan, and goes on to Building", async () => {
    const context = await atGate();
    const { eventLog } = context.ports;
    const append = eventLog.append.bind(eventLog);
    // The Gate's item closes, and the step breaks off there.
    eventLog.append = async (event) => {
      if (event.type === "InboxItemResolved") throw new Error("The disk is full");
      await append(event);
    };
    await expect(context.approve()).rejects.toThrow("The disk is full");
    expect(context.gate()).toBeUndefined();
    eventLog.append = append;

    await expectBuildingOnce(await restart(context));
  });
});

describe("rejecting a spec at the Gate", () => {
  const SHORT_PATH = /small-order/;

  it("of a small Order: the prompt no longer offers the short path, a short plan is refused, and the rejected Ticket is never published", async () => {
    const context = await atGate();

    await context.reject();

    expect(context.order()).toMatchObject({ phase: "Grilling", planning: "full" });
    expect(context.pmPrompts().at(-1)).toContain("Follow the system too.");
    expect(context.pmPrompts().at(-1)).not.toMatch(SHORT_PATH);
    await context.finish(SMALL);
    expect(context.gate()).toBeUndefined();
    expect(context.said().at(-1)).toContain("its plan can't be used: only an Order's first plan can be a small one.");
    expect(context.pmPrompts().at(-1)).toMatch(/^\/mattpocock-skills:to-spec /);

    await context.finish("# Dark mode, again\n\nFollows the system.");
    await context.approve();
    expect(context.order().phase).toBe("Ticketing");
    expect(await context.published()).toEqual([]);
    const after = await restart(context);
    await after.finish(json([{ ...TICKET, title: "Follow the system" }]));

    expect(after.order()).toMatchObject({ phase: "Building", planning: "full", tickets: [{ title: "Follow the system" }] });
    expect((await after.published()).map((ticket) => ticket.title)).toEqual(["Follow the system"]);
  });

  it("of an Order planned in full: the same", async () => {
    const context = await grilling();
    await context.finish(`Done.\n${HOLDOUTS}`);
    await context.finish(SPEC);

    await context.reject();

    expect(context.pmPrompts().at(-1)).not.toMatch(SHORT_PATH);
    await context.finish(SMALL);
    expect(context.gate()).toBeUndefined();
    expect(context.pmPrompts().at(-1)).toMatch(/^\/mattpocock-skills:to-spec /);
  });

  it("holds across a restart, also of the grilling that follows", async () => {
    const context = await atGate();
    await context.reject();

    const after = await restart(context);

    expect(after.pmPrompts()).toHaveLength(3);
    expect(after.pmPrompts().at(-1)).not.toMatch(SHORT_PATH);
    await after.finish(SMALL);
    expect(after.gate()).toBeUndefined();
    expect(await after.published()).toEqual([]);
  });

  it("while new Runs are paused grills again after a restart, with the owner's comment", async () => {
    const context = await atGate();
    await context.foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: true }, from: "ui" });
    await context.reject();
    expect(context.pmPrompts()).toHaveLength(1);

    const after = await restart(context);
    await after.foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: false }, from: "ui" });

    expect(after.order()).toMatchObject({ phase: "Grilling", planning: "full" });
    expect(after.pmPrompts()).toHaveLength(2);
    expect(after.pmPrompts().at(-1)).toContain("The owner rejected the spec written after the last grilling, saying:\nFollow the system too.");
  });
});

describe("an Order at the spec Gate whose item is missing", () => {
  const REJECTED = "The owner rejected the spec";

  /** The factory breaks off at the first event `at` matches: nothing after it in that step happens. */
  async function breakOff(context: Followed, at: (event: ForemanEvent) => boolean, step: () => Promise<unknown>) {
    const { eventLog } = context.ports;
    const append = eventLog.append.bind(eventLog);
    eventLog.append = async (event) => {
      if (at(event)) throw new Error("The disk is full");
      await append(event);
    };
    await step().catch(() => {});
    eventLog.append = append;
    expect(context.gate()).toBeUndefined();
  }
  const reachesGate = (event: ForemanEvent) => event.type === "OrderPhaseChanged" && event.order.phase === "SpecGate";
  const closesItem = (event: ForemanEvent) => event.type === "InboxItemResolved";

  /** An Order planned in full, its owner having answered a question on the way, just before its spec is published. */
  async function writingSpec() {
    const context = await grilling();
    await context.ports.agentRunner.ask("run-1", [{ question: "Every page?" }]);
    await context.foreman.execute({ type: "Answer", orderId: context.orderId, text: "Yes, every page.", from: "ui" });
    await context.finish(`Done.\n${HOLDOUTS}`);
    return context;
  }

  it("gets it back with a small Order's plan when publishing the spec broke off", async () => {
    const context = await grilling();
    await breakOff(context, reachesGate, () => context.finish(SMALL));

    const after = await restart(context);

    expect(after.gate()).toMatchObject({ title: "Approve the spec: Dark mode toggle", spec: { body: SPEC }, plannedTicket: { title: TICKET.title, risk: "medium" }, estimate: { orders: 0 } });
    expect(after.order()).toMatchObject({ phase: "SpecGate", planning: "small" });
    await after.approve();
    await expectBuildingOnce(after);
  });

  it("gets it back for an Order planned in full, whose PM is never told of a rejection", async () => {
    const context = await writingSpec();
    await breakOff(context, reachesGate, () => context.finish(SPEC));

    const after = await restart(context);

    expect(after.gate()).toMatchObject({ spec: { body: SPEC } });
    expect(after.gate()!.plannedTicket).toBeUndefined();
    expect(after.pmPrompts()).toHaveLength(2);
    expect(after.pmPrompts().join("\n")).not.toContain(REJECTED);
    await after.approve();
    expect(after.pmPrompts().at(-1)).toMatch(/^\/mattpocock-skills:to-tickets /);
  });

  it("is grilled again when the owner's rejection broke off just after it closed the item, with their comment", async () => {
    const context = await atGate();
    await breakOff(context, closesItem, () => context.reject());

    const after = await restart(context);

    expect(after.gate()).toBeUndefined();
    expect(after.order()).toMatchObject({ phase: "Grilling", planning: "full" });
    expect(after.pmPrompts().at(-1)).toContain(`${REJECTED} written after the last grilling, saying:\nFollow the system too.`);
  });

  it("isn't taken for rejected because an earlier spec was", async () => {
    const context = await writingSpec();
    await context.finish(SPEC);
    await context.reject();
    await context.finish("Nothing more to ask.");
    await breakOff(context, reachesGate, () => context.finish("# Dark mode, again\n\nFollows the system."));

    const after = await restart(context);

    expect(after.gate()).toMatchObject({ title: "Approve the spec: Dark mode, again" });
    expect(after.pmPrompts()).toHaveLength(4);
  });

  it("gets it back in a checkpoint an older factory saved after an approval or a rejection broke off", async () => {
    const context = await writingSpec();
    await context.finish(SPEC);
    // As it was saved: the item closed, and nothing says how. The Order had no `planning` yet.
    const saved = JSON.parse(JSON.stringify(await context.ports.stateStore.load())) as { orders: { planning?: string }[]; inbox: unknown[] };
    for (const order of saved.orders) delete order.planning;
    saved.inbox = [];
    await context.ports.stateStore.save(saved);

    const after = await restart(context);

    expect(after.gate()).toMatchObject({ spec: { body: SPEC } });
    expect(after.pmPrompts()).toHaveLength(2);
    await after.approve();
    expect(after.order().phase).toBe("Ticketing");
  });
});

describe("a small Order's plan whose spec the tracker refused", () => {
  it("goes to the Gate after a restart, without a to-spec Run", async () => {
    const context = await grilling();
    const { tracker } = context.ports;
    const createTicket = tracker.createTicket.bind(tracker);
    tracker.createTicket = async () => {
      throw new Error("GitHub is down");
    };
    await context.finish(SMALL);
    expect(context.order().phase).toBe("Grilling");
    expect(context.said().at(-1)).toBe("Factory: Couldn't publish the spec to the tracker: GitHub is down");
    tracker.createTicket = createTicket;

    const after = await restart(context);

    expect(after.order()).toMatchObject({ phase: "SpecGate", planning: "small", spec: { body: SPEC } });
    await after.approve();
    await expectBuildingOnce(after);
  });
});

describe("a grilling that was cut off", () => {
  const cutOff = {
    "the plan's usage limit": async (context: Followed) => {
      const resetsAt = "2026-12-04T12:00:00.000Z";
      await context.ports.agentRunner.fail("run-1", "You've hit your limit", { message: "You've hit your limit", resetsAt });
      await context.ports.clock.advance(2 * 60 * 60_000);
      return context;
    },
    "a restart": restart,
  };

  it.each(Object.entries(cutOff))("by %s can still end with a short plan", async (_, cut) => {
    const context = await cut(await grilling());

    expect(context.pmPrompts()).toHaveLength(2);
    expect(context.pmPrompts().at(-1)).toContain("<small-order>");
    await context.finish(SMALL);
    await context.approve();

    expect(context.order()).toMatchObject({ phase: "Building", planning: "small", tickets: [PUBLISHED] });
    expect(context.pmPrompts()).toHaveLength(2);
  });
});

describe("a small Order that grows", () => {
  /** Builds the Order's Running Ticket and gets it through its Reviewers. */
  async function buildTicket({ ports, order }: Followed) {
    const ticket = order().tickets.find((candidate) => candidate.state === "Running")!;
    const branch = `factory/order-${order().id.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(REPO, branch, ticket.title, { [`src/ticket-${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
    await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
  }

  async function verifying() {
    const context = await atGate();
    await context.approve();
    await buildTicket(context);
    expect(context.order().phase).toBe("Verifying");
    return context;
  }

  const pass = (context: Followed) => context.finish(cannedVerdict(context.ports.agentRunner.runs.at(-1)!.request.prompt));

  async function atMergeGate() {
    const context = await verifying();
    await pass(context);
    expect(context.order().phase).toBe("MergeGate");
    return context;
  }

  const rejectMerge = ({ foreman }: Followed, backTo: "Building" | "Grilling") =>
    foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox().find((item) => item.kind === "MergeGate")!.id, decision: "reject", comment: "Remember the choice.", backTo, from: "ui" });

  it("from feedback at its merge Gate gets a Ticketing Run, and the first plan is never published again", async () => {
    let context = await atMergeGate();

    await rejectMerge(context, "Building");

    expect(context.order().phase).toBe("Ticketing");
    expect(context.pmPrompts()).toHaveLength(2);
    expect(context.pmPrompts().at(-1)).toMatch(/^\/mattpocock-skills:to-tickets /);
    expect(context.pmPrompts().at(-1)).toContain("Remember the choice.");
    // Neither the timer nor a restart takes the first plan up again: the feedback is cut afresh.
    await context.ports.clock.advance(60_000);
    context = await restart(context);
    expect(context.order().phase).toBe("Ticketing");
    expect(await context.published()).toHaveLength(1);
    expect(context.pmPrompts().at(-1)).toContain("Remember the choice.");
    await context.finish(json([{ ...TICKET, title: "Remember the choice" }]));

    expect(context.order()).toMatchObject({ phase: "Building", planning: "small" });
    expect((await context.published()).map((ticket) => ticket.title)).toEqual([TICKET.title, "Remember the choice"]);
    expect(context.said()).toContain("Factory: Cut 1 more Tickets from your comment.");
    await buildTicket(context);
    await pass(context);
    expect(context.order().phase).toBe("MergeGate");
  });

  it("sent back to Grilling from its merge Gate is planned in full", async () => {
    const context = await atMergeGate();

    await rejectMerge(context, "Grilling");
    expect(context.pmPrompts().at(-1)).not.toContain("small-order");
    await context.finish(SMALL);
    await context.finish("# Dark mode, again\n\nRemembers the choice.");
    await context.approve();

    expect(context.pmPrompts().at(-1)).toMatch(/^\/mattpocock-skills:to-tickets /);
    expect(await context.published()).toHaveLength(1);
  });

  it("from a failed Holdout Scenario gets the Verifier's fix Ticket, and reaches its merge Gate once that is built", async () => {
    const context = await verifying();
    const verdict = cannedVerdict(context.ports.agentRunner.runs.at(-1)!.request.prompt);
    const [before, , after] = verdict.split(/(```json\n)/);
    const verdicts = JSON.parse(after!.replace(/\n```$/, "")) as { scenario: string; passed: boolean; evidence: string }[];
    verdicts.at(-1)!.passed = false;
    await context.finish(`${before}${json(verdicts)}`);

    expect(context.order()).toMatchObject({ phase: "Building", planning: "small", tickets: [{ state: "Done" }, { state: "Running" }] });
    expect(context.pmPrompts()).toHaveLength(1);
    await buildTicket(context);
    await pass(context);

    expect(context.order().phase).toBe("MergeGate");
    expect(await context.published()).toHaveLength(2);
  });
});
