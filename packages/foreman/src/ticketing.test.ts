import { describe, expect, it } from "vitest";
import { createForeman, DEFAULT_DIFF_CHECK_RULES, type ForemanEvent } from "./index.ts";
import { createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";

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
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], risk: "low", blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember the theme.", roles: ["backend", "frontend"], risk: "low", blockedBy: ["T1"] },
  { key: "T3", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], risk: "low", blockedBy: ["T1"] },
];

describe("the Ticketing Run", () => {
  it("is told, like the grilling and spec Runs, to ask no agent for a GitHub write but new issues, which the factory files", async () => {
    const { ports } = await orderInTicketing();

    const [grilling, spec, tickets] = ports.agentRunner.runs.map((run) => run.request.prompt);
    // The grilling PM plans small Orders, so it writes a spec and a Ticket too.
    for (const prompt of [grilling, spec, tickets]) {
      expect(prompt).toContain("No agent of the factory can write to GitHub");
      expect(prompt).toContain("neither a spec nor a Ticket may ask an agent for any of that");
      expect(prompt).toContain("New issues in a Ticket's own Target Repo are the one exception");
    }
  });

  it("starts when the spec Gate is approved, with to-tickets and the approved spec", async () => {
    const { ports, orderId, order, events, specTicketId } = await orderInTicketing();

    expect(ports.agentRunner.runs[2]).toEqual({
      runId: "run-3",
      request: {
        role: "pm",
        orderId,
        targetRepo: "kobikis/example-app",
        image: FAKE_BASE_IMAGE,
        prompt: expect.stringMatching(/^\/mattpocock-skills:to-tickets /),
        model: "claude-opus-5-5",
        budgetUsd: 5,
      },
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
        url: expect.any(String),
      },
      {
        id: expect.any(String),
        title: "Persist the choice",
        body: "Remember the theme.",
        labels: ["ready-for-agent", orderLabel, "role:backend", "role:frontend"],
        blockedBy: [published[0]!.id],
        state: "open",
        url: expect.any(String),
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

  it("reads Tickets whose text holds code blocks, JSON ones among them, from a block or on their own", async () => {
    const body = ['Accept this:', '```json', '{"theme": "dark"}', '```', 'and call it with:', '```ts', 'setTheme("dark");', '```'].join("\n");
    const tickets = [{ ...THREE_TICKETS[0]!, body }, THREE_TICKETS[1]!];
    for (const message of [ticketsMessage(tickets), "```json\n" + JSON.stringify(tickets) + "```", JSON.stringify(tickets)]) {
      const { ports, orderId, order } = await orderInTicketing();

      await ports.agentRunner.finish("run-3", message);

      expect(order()).toMatchObject({ phase: "Building", tickets: [{ title: "Theme tokens" }, { title: "Persist the choice" }] });
      expect((await ports.tracker.listTickets({ labels: [`order:${orderId}`] }))[0]!.body).toBe(body);
    }
  });

  it("reads the last whole JSON block of the message", async () => {
    const example = '```json\n{"an example": "of the API\'s \\"answer\\""}\n```';
    for (const message of [`${example}\n${ticketsMessage(THREE_TICKETS)}`, `${ticketsMessage(THREE_TICKETS)}\n\`\`\`json\n{"cut":`]) {
      const { ports, order } = await orderInTicketing();

      await ports.agentRunner.finish("run-3", message);

      expect(order().tickets).toHaveLength(3);
    }
  });
});

describe("each Ticket's risk and areas", () => {
  it("are kept on the Ticket as the PM rated them, and default to medium risk and no areas", async () => {
    const { ports, order } = await orderInTicketing();

    await ports.agentRunner.finish(
      "run-3",
      ticketsMessage([
        { key: "T1", title: "Login form", body: "Sign in.", roles: ["frontend"], risk: "high", areas: ["auth", "ui", "auth"] },
        { key: "T2", title: "Theme tokens", body: "Tokens.", roles: ["frontend"], risk: "low", areas: [] },
        { key: "T3", title: "Header toggle", body: "A toggle.", roles: ["frontend"] },
      ]),
    );

    expect(order().tickets).toMatchObject([
      { title: "Login form", risk: "high", areas: ["auth", "ui"] },
      { title: "Theme tokens", risk: "low", areas: [] },
      { title: "Header toggle", risk: "medium", areas: [] },
    ]);
  });

  it("are asked for in the to-tickets prompt", async () => {
    const { ports } = await orderInTicketing();

    const prompt = ports.agentRunner.runs[2]!.request.prompt;
    expect(prompt).toContain('"risk": "low|medium|high"');
    expect(prompt).toContain("auth, data, api, infra, deps, ui");
  });

  it("are asked for with what high risk decides, and the work that is high risk", async () => {
    const { ports } = await orderInTicketing();

    const prompt = ports.agentRunner.runs[2]!.request.prompt;
    expect(prompt).toContain("High risk brings the security and doubt Lenses, and the privacy Lens when the Ticket touches data");
    expect(prompt).toContain("work on sign-in, permissions, secrets, personal data, payments or irreversible data changes is high");
  });

  it.each([
    ["an unknown risk", { risk: "extreme" }, "a risk from low, medium, high"],
    ["an unknown area", { areas: ["auth", "billing"] }, "areas from auth, data, api, infra, deps, ui"],
    ["areas that aren't a list", { areas: "auth" }, "areas from auth, data, api, infra, deps, ui"],
  ])("refuse %s, like an unknown Role", async (_, rating, error) => {
    const { ports, order } = await orderInTicketing();

    await ports.agentRunner.finish("run-3", ticketsMessage([{ key: "T1", title: "A", body: "a", roles: ["backend"], ...rating }]));

    expect(order()).toMatchObject({ phase: "Ticketing", tickets: [] });
    expect(order().conversation.at(-1)?.text).toContain(error);
  });
});

/** An Order whose Tickets were just cut from `tickets`. */
async function orderBuilding(tickets: unknown[] = THREE_TICKETS, options: { maxConcurrentRuns?: number } = {}) {
  const context = await orderInTicketing(options);
  await context.ports.agentRunner.finish("run-3", ticketsMessage(tickets));
  const ticketId = (title: string) => context.order().tickets.find((ticket) => ticket.title === title)!.id;
  const runOf = (title: string) => context.order().tickets.find((ticket) => ticket.title === title)!.runId!;
  return { ...context, ticketId, runOf };
}

function independent(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    key: `T${index + 1}`,
    title: `Ticket ${index + 1}`,
    body: `Slice ${index + 1}.`,
    roles: ["backend"],
    risk: "low",
    blockedBy: [],
  }));
}

describe("dispatching the Frontier", () => {
  it("starts one Implementer Run per Frontier Ticket, with the Ticket's Role and text", async () => {
    const { ports, orderId, ticketId, events } = await orderBuilding();

    expect(ports.agentRunner.runs.slice(3)).toEqual([
      {
        runId: "run-4",
        request: {
          role: "frontend",
          orderId,
          targetRepo: "kobikis/example-app",
          image: FAKE_BASE_IMAGE,
          ticketId: ticketId("Theme tokens"),
          baseBranch: `factory/order-${orderId.slice(0, 8)}/integration`,
          prompt: expect.stringContaining("Add light and dark tokens."),
          model: "claude-sonnet-5-5",
          budgetUsd: 5,
          // The fake repo host's Run Recipe has a Test section.
          finishCheck: { command: "npm ci && npm test", timeoutSeconds: 600 },
          // Its changes are scanned before any Reviewer.
          diffCheck: DEFAULT_DIFF_CHECK_RULES,
          // Its acceptance criteria, which the finish-check hook checks the evidence map against: none.
          criteriaCount: 0,
        },
      },
    ]);
    expect(events.slice(-2)).toMatchObject([
      { type: "RunStarted", runId: "run-4" },
      { type: "TicketStateChanged", ticketId: ticketId("Theme tokens") },
    ]);
  });

  it("closes a Ticket whose Run finishes and dispatches the Tickets it was blocking", async () => {
    const { ports, order, ticketId } = await orderBuilding();

    await ports.agentRunner.finishReviewed("run-4", "Added the tokens.");

    expect(await ports.tracker.getTicket(ticketId("Theme tokens"))).toMatchObject({ state: "closed" });
    expect(await ports.tracker.listComments(ticketId("Theme tokens"))).toEqual([
      { author: "factory", body: "Diff check: clean (no files changed)." },
      { author: "factory", body: expect.stringMatching(/^The frontend Reviewer passed this Ticket/) },
      { author: "factory", body: "Added the tokens." },
    ]);
    // run-5 is the Ticket's frontend Reviewer.
    expect(order().tickets.map(({ title, state, runId }) => ({ title, state, runId }))).toEqual([
      { title: "Theme tokens", state: "Done", runId: "run-4" },
      { title: "Persist the choice", state: "Running", runId: "run-6" },
      { title: "Header toggle", state: "Running", runId: "run-7" },
    ]);
    expect(order()).toMatchObject({ phase: "Building" });
  });

  it("dispatches only Tickets whose blockers are all done", async () => {
    const { ports, order } = await orderBuilding([
      { key: "A", title: "A", body: "a", roles: ["backend"], blockedBy: [] },
      { key: "B", title: "B", body: "b", roles: ["backend"], blockedBy: [] },
      { key: "C", title: "C", body: "c", roles: ["backend"], blockedBy: ["A", "B"] },
    ]);
    const state = (title: string) => order().tickets.find((ticket) => ticket.title === title)!.state;

    await ports.agentRunner.finishReviewed("run-4");
    expect(state("C")).toBe("Blocked");

    await ports.agentRunner.finishReviewed("run-5");
    expect(state("C")).toBe("Running");
  });

  it("runs at most 3 Ticket Runs at once, starting the next when one ends", async () => {
    const { ports, order } = await orderBuilding(independent(5));
    const states = () => order().tickets.map((ticket) => ticket.state);

    expect(states()).toEqual(["Running", "Running", "Running", "Ready", "Ready"]);

    await ports.agentRunner.finishReviewed("run-5");
    expect(states()).toEqual(["Running", "Done", "Running", "Running", "Ready"]);

    await ports.agentRunner.fail("run-4", "Out of ideas.");
    expect(states()).toEqual(["Retrying", "Done", "Running", "Running", "Running"]);
  });

  it("takes the limit from the Foreman's options", async () => {
    const { order } = await orderBuilding(independent(3), { maxConcurrentRuns: 1 });

    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Running", "Ready", "Ready"]);
  });

  it("doesn't count a Run waiting on the owner's answer, since it isn't working, so the next Ready Ticket starts", async () => {
    const { ports, order } = await orderBuilding(independent(4));

    await ports.agentRunner.ask("run-4", [{ question: "Which database?" }]);

    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["NeedsInfo", "Running", "Running", "Running"]);
  });

  it("shares the limit across Orders, oldest Order first", async () => {
    const first = await orderBuilding(independent(2));
    const { foreman, ports } = first;
    const started = await foreman.execute({ type: "StartOrder", request: "Second", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    const second = () => foreman.orders().find((order) => order.id === started.orderId)!;
    const lastRun = () => ports.agentRunner.runs.at(-1)!.runId;
    await ports.agentRunner.finish(lastRun());
    await ports.agentRunner.finish(lastRun(), SPEC);
    const item = foreman.inbox().find((candidate) => candidate.orderId === started.orderId)!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(lastRun(), ticketsMessage(independent(2)));

    expect(second().tickets.map((ticket) => ticket.state)).toEqual(["Running", "Ready"]);

    await ports.agentRunner.finishReviewed(first.runOf("Ticket 1"));
    expect(second().tickets.map((ticket) => ticket.state)).toEqual(["Running", "Running"]);
  });
});

describe("one Implementer per Ticket", () => {
  it("never starts a second Run for a Ticket while its Run is working or done, nor a failed one's retry before its backoff", async () => {
    const { ports, order } = await orderBuilding(independent(3));

    await ports.agentRunner.fail("run-4", "Broke the build.");
    await ports.agentRunner.finishReviewed("run-5");

    const ticketRuns = ports.agentRunner.runs.filter((run) => run.request.ticketId !== undefined && !run.request.readOnly);
    expect(ticketRuns.map((run) => run.request.ticketId)).toEqual(order().tickets.map((ticket) => ticket.id));
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Retrying", "Done", "Running"]);
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: `The BACKEND Run failed: Broke the build. Retrying Ticket #${order().tickets[0]!.id} in 1 minute (attempt 2 of 3).`,
    });
  });

  it("leaves a Ticket Ready when its Run can't start, and dispatches it on the next reconcile", async () => {
    const { ports, order } = await orderInTicketing();
    const startRun = ports.agentRunner.startRun.bind(ports.agentRunner);
    let refusals = 1;
    ports.agentRunner.startRun = async (request, onEvent) => {
      if (request.ticketId !== undefined && refusals-- > 0) throw new Error("No sandbox");
      return startRun(request, onEvent);
    };

    await ports.agentRunner.finish("run-3", ticketsMessage(independent(2)));
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Ready", "Running"]);

    await ports.agentRunner.finishReviewed(order().tickets[1]!.runId!);
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Running", "Done"]);
  });
});

describe("finishing the Tickets", () => {
  it("moves the Order to Verifying when every Ticket is done", async () => {
    const { ports, order, runOf, events } = await orderBuilding();
    await ports.agentRunner.finishReviewed(runOf("Theme tokens"));
    await ports.agentRunner.finishReviewed(runOf("Persist the choice"));
    expect(order().phase).toBe("Building");

    await ports.agentRunner.finishReviewed(runOf("Header toggle"));

    expect(order().phase).toBe("Verifying");
    expect(order().tickets.every((ticket) => ticket.state === "Done")).toBe(true);
    expect(order().conversation).toContainEqual(expect.objectContaining({ author: "Factory", text: "All 3 Tickets are done." }));
    expect(events.filter((event) => event.type === "OrderPhaseChanged").at(-1)!.order.phase).toBe("Verifying");
    expect(await ports.tracker.listTickets({ labels: [`order:${order().id}`], state: "open" })).toEqual([]);
  });

  it("doesn't move to Verifying while a Ticket has failed", async () => {
    const { ports, order, runOf } = await orderBuilding();
    await ports.agentRunner.finishReviewed(runOf("Theme tokens"));
    await ports.agentRunner.fail(runOf("Persist the choice"), "Tests fail.");
    await ports.agentRunner.finishReviewed(runOf("Header toggle"));

    expect(order().phase).toBe("Building");
  });
});

describe("a Ticketing Run that doesn't produce Tickets", () => {
  it.each([
    ["no JSON", "I couldn't split this."],
    ["an empty list", ticketsMessage([])],
    ["a Ticket without a Role", ticketsMessage([{ key: "T1", title: "A", body: "a", roles: [] }])],
    ["an unknown Role", ticketsMessage([{ key: "T1", title: "A", body: "a", roles: ["pm"] }])],
    ["a blocker that comes later", ticketsMessage([{ key: "T1", title: "A", body: "a", roles: ["data"], blockedBy: ["T2"] }])],
  ])("leaves the Order in Ticketing and says why, for %s", async (_, summary) => {
    const { ports, order } = await orderInTicketing();

    await ports.agentRunner.finish("run-3", summary);

    expect(order()).toMatchObject({ phase: "Ticketing", tickets: [] });
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: expect.stringContaining("Couldn't read the Tickets from the Ticketing Run"),
    });
    expect(await ports.tracker.listTickets({ labels: [`order:${order().id}`] })).toEqual([]);
  });
});

describe("abandoning a building Order", () => {
  it("stops its Ticket Runs and dispatches nothing more", async () => {
    const { foreman, ports, order, orderId } = await orderBuilding([
      { key: "A", title: "A", body: "a", roles: ["backend"], blockedBy: [] },
      { key: "B", title: "B", body: "b", roles: ["backend"], blockedBy: [] },
      { key: "C", title: "C", body: "c", roles: ["backend"], blockedBy: ["A"] },
    ]);

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Stopped", "Stopped", "Blocked"]);
    expect(ports.agentRunner.runs).toHaveLength(5);
  });
});
