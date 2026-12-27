import { describe, expect, it } from "vitest";
import { cannedVerdict, createFakePorts, FakeClock, InMemoryEventLog, type FakePorts } from "./fakes/index.ts";
import { createForeman, type Foreman, type ForemanEvent, type SpecGateItem } from "./index.ts";

// What happens to a small Order after its first plan (spec #301, ticket #305):
// a rejected spec, a restart at any point, a tracker that refuses, and growth.

const REPO = "kobikis/example-app";
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKET = {
  key: "T1",
  title: "Header toggle",
  body: "A toggle in the header.\n\n- [ ] Every page turns dark.",
  roles: ["frontend"],
  risk: "medium",
  areas: ["ui"],
  touches: ["src/header/**"],
};
const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the light theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];
const HOLDOUTS = `<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`;
const json = (value: unknown) => ["```json", JSON.stringify(value, null, 2), "```"].join("\n");
const SMALL = ["That's everything I need.", "<small-order>", SPEC, json([TICKET]), "</small-order>", HOLDOUTS].join("\n");
/** What the owner sees of the published Ticket, whichever way it reached the Order. */
const PUBLISHED = { title: TICKET.title, roles: ["frontend"], risk: "medium", areas: ["ui"], touches: ["src/header/**"], targetRepo: REPO };

/** A Foreman on these ports, and what a test asks of its one Order. */
function factory(ports: FakePorts, foreman: Foreman) {
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const order = () => foreman.orders()[0]!;
  const gate = () => foreman.inbox().find((item): item is SpecGateItem => item.kind === "SpecGate");
  const pmPrompts = () => ports.agentRunner.runs.filter((run) => run.request.role === "pm").map((run) => run.request.prompt);
  const finish = (message: string) => ports.agentRunner.finish(ports.agentRunner.runs.at(-1)!.runId, message);
  const approve = (capUsd?: number) =>
    foreman.execute({ type: "ResolveInboxItem", itemId: gate()!.id, decision: "approve", from: "ui", ...(capUsd !== undefined && { capUsd }) });
  const reject = (comment = "Follow the system too.") => foreman.execute({ type: "ResolveInboxItem", itemId: gate()!.id, decision: "reject", comment, from: "ui" });
  const said = () => order().conversation.map((message) => `${message.author}: ${message.text}`);
  /** The Order's Tickets on the tracker, its spec apart. */
  const published = () => ports.tracker.listTickets({ labels: [`order:${order().id}`] });
  return { ports, foreman, events, order, gate, pmPrompts, finish, approve, reject, said, published };
}

type Factory = ReturnType<typeof factory>;

/** A factory with one Order, whose grilling PM is at work. */
async function grilling(): Promise<Factory> {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  return factory(ports, foreman);
}

/** A small Order whose plan waits at the spec Gate. */
async function atGate(): Promise<Factory> {
  const context = await grilling();
  await context.finish(SMALL);
  expect(context.gate()!.plannedTicket).toBeDefined();
  return context;
}

/**
 * Kills the factory, wherever it is, and starts it again on the last
 * checkpoint and the same tracker, Brain and repo. Working Runs are lost.
 */
async function restart({ ports }: Factory): Promise<Factory> {
  ports.agentRunner.restart();
  const after: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() };
  const foreman = createForeman(after);
  await foreman.ready();
  return factory(after, foreman);
}

/** Lets everything that can go on without the outside world do so. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const never = () => new Promise<never>(() => {});

/** The Order is building its one Ticket as the owner approved it, planned by its one grilling Run, and holds no plan any more. */
async function expectBuildingOnce(context: Factory): Promise<void> {
  expect(context.order()).toMatchObject({ phase: "Building", planning: "small", tickets: [{ ...PUBLISHED, state: "Running" }] });
  expect(context.order()).not.toHaveProperty("plannedTicket");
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

    expect(context.order()).toMatchObject({ phase: "Ticketing", tickets: [], plannedTicket: { title: TICKET.title } });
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
    expect(after.order()).not.toHaveProperty("plannedTicket");
    expect(after.order()).not.toHaveProperty("plannedSpec");
    await after.approve();
    await expectBuildingOnce(after);
  });
});

describe("a grilling that was cut off", () => {
  const cutOff = {
    "the plan's usage limit": async (context: Factory) => {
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
  async function buildTicket({ ports, order }: Factory) {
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

  const pass = (context: Factory) => context.finish(cannedVerdict(context.ports.agentRunner.runs.at(-1)!.request.prompt));

  async function atMergeGate() {
    const context = await verifying();
    await pass(context);
    expect(context.order().phase).toBe("MergeGate");
    return context;
  }

  const rejectMerge = ({ foreman }: Factory, backTo: "Building" | "Grilling") =>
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
