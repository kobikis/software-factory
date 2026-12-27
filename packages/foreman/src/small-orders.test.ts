import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { cannedCost, cannedVerdict } from "./fakes/index.ts";
import { ending, factory, grilling, HOLDOUTS, holdouts, json, plan, REPO, SCENARIOS, SMALL, SPEC, TICKET, type Followed } from "./testing/small-orders.ts";

// A small Order is planned in one PM Run (spec #301, ADR-0026): the grilling
// ends with a short spec and its one Ticket, and approving them starts Building.

/** Takes a building Order of one Ticket to Closed, its Implementer Run having spent `usd`. */
async function closeOrder({ ports, foreman, order, orderId }: Followed, usd: number) {
  const lastRunId = () => ports.agentRunner.runs.at(-1)!.runId;
  const ticket = order().tickets[0]!;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
  const sha = await ports.repo.commit(REPO, branch, "Add the toggle", { "src/header/toggle.ts": "done\n" }, order().integrationBranch);
  await ports.agentRunner.reportCost(ticket.runId!, cannedCost(usd));
  await ports.agentRunner.finishReviewed(ticket.runId!, "Added the toggle.", { branch, commits: [sha] });
  await ports.agentRunner.finish(lastRunId(), cannedVerdict(ports.agentRunner.runs.at(-1)!.request.prompt));
  const mergeGate = foreman.inbox().find((item) => item.kind === "MergeGate" && item.orderId === orderId)!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: mergeGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(lastRunId(), "## Retro\n\nIt went smoothly.");
  if (order().phase !== "Closed") throw new Error(`The Order is ${order().phase}, not Closed`);
}

describe("a small Order", () => {
  it("goes from its request to Building in one PM Run, stopping at the spec Gate", async () => {
    const { ports, finish, gate, order, orderId, approve, pmPrompts } = await grilling();

    await finish(SMALL);

    expect(order()).toMatchObject({ phase: "SpecGate", planning: "small", spec: { title: "Dark mode toggle", body: SPEC }, holdout: { scenarioCount: 3 } });
    expect(await ports.tracker.listTickets()).toEqual([expect.objectContaining({ title: "Dark mode toggle", body: SPEC, labels: ["ready-for-agent"] })]);
    expect(gate()).toMatchObject({
      title: "Approve the spec: Dark mode toggle",
      plannedTicket: { title: TICKET.title, body: TICKET.body, roles: ["frontend", "backend"], risk: "medium", areas: ["ui"], touches: ["src/header/**"] },
    });

    expect(await approve()).toEqual({ ok: true, orderId });

    expect(order()).toMatchObject({ phase: "Building", planning: "small", dossier: expect.any(String) });
    expect(pmPrompts()).toHaveLength(1);
    expect(ports.agentRunner.runs.at(-1)!.request).toMatchObject({ ticketId: order().tickets[0]!.id });
  });

  it("publishes its Ticket just as a Ticketing Run's would be", async () => {
    const small = await grilling();
    await small.finish(SMALL);
    await small.approve();
    const full = await grilling();
    await full.finish(ending(HOLDOUTS));
    await full.finish(SPEC);
    await full.approve();
    await full.finish(json([TICKET]));

    const published = async ({ ports, orderId }: Followed) =>
      (await ports.tracker.listTickets({ labels: [`order:${orderId}`] })).map((ticket) => ({ ...ticket, labels: ticket.labels.map((label) => label.replace(orderId, "id")) }));
    expect(await published(small)).toEqual(await published(full));
    expect(await published(small)).toEqual([
      expect.objectContaining({ title: TICKET.title, body: TICKET.body, labels: ["ready-for-agent", "order:id", "role:frontend", "role:backend"] }),
    ]);
    const ticket = ({ order }: Followed) => {
      const { title, roles, risk, areas, touches, blockedBy, targetRepo, state } = order().tickets[0]!;
      return { title, roles, risk, areas, touches, blockedBy, targetRepo, state };
    };
    expect(ticket(small)).toEqual(ticket(full));
    expect(ticket(small)).toMatchObject({ risk: "medium", areas: ["ui"], touches: ["src/header/**"], state: "Running" });
    expect([small.order().planning, full.order().planning]).toEqual(["small", "full"]);
  });

  it("is read whatever the letter case of its block's tags, and a stray closing tag doesn't lose the PM's words", async () => {
    const { finish, gate, said } = await grilling();

    await finish(ending(plan().replace("<small-order>", "<Small-Order>").replace("</small-order>", "</SMALL-ORDER>"), "</small-order>", HOLDOUTS));

    expect(gate()!.plannedTicket).toMatchObject({ title: TICKET.title });
    expect(said()).toEqual(["PM: That's everything I need."]);
  });

  it("may have code blocks in its spec and its Ticket, JSON ones among them", async () => {
    const code = '```json\n{"theme": "dark"}\n```\n\nThen:\n\n```ts\nsetTheme("dark");\n```';
    const { finish, gate, order } = await grilling();

    await finish(ending(plan(`${SPEC}\n\n${code}`, [{ ...TICKET, body: `Accept this:\n${code}` }]), HOLDOUTS));

    expect(order().spec!.body).toBe(`${SPEC}\n\n${code}`);
    expect(gate()!.plannedTicket!.body).toBe(`Accept this:\n${code}`);
  });

  it("starts its Dossier when approved, and takes a cap from the owner", async () => {
    const { ports, finish, approve, order } = await grilling();
    await finish(SMALL);

    await approve(45);

    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 45 });
    const dossier = await ports.brainStore.read(order().dossier!);
    expect(dossier).toContain("- Spec: [Dark mode toggle]");
    expect(dossier).toContain("That's everything I need.");
  });

  it("is said to be one in its Dossier; an Order planned in full isn't", async () => {
    const small = await grilling();
    await small.finish(SMALL);
    await small.approve();
    const full = await grilling();
    await full.finish(ending(HOLDOUTS));
    await full.finish(SPEC);
    await full.approve();

    const dossier = async ({ ports, order }: Followed) => (await ports.brainStore.read(order().dossier!))!;
    expect(await dossier(small)).toContain("\n- Planned as a small Order: its first spec and Ticket came from one PM Run.\n\n## Grilling transcript\n");
    expect(await dossier(full)).not.toMatch(/small Order/i);
    expect(await dossier(full)).toMatch(/approved .* via UI\n\n## Grilling transcript\n/);
  });

  it("approved without a cap gets one from the repo's history, for its one Ticket", async () => {
    const context = factory();
    const first = await grilling([REPO], context);
    await first.finish(SMALL);
    await first.approve(100);
    await closeOrder(first, 4);

    const second = await grilling([REPO], context);
    await second.finish(SMALL);
    expect(second.gate()!.estimate).toMatchObject({ perLandedTicketUsd: 4, orders: 1 });
    await second.approve();

    expect(second.order()).toMatchObject({ phase: "Building", costCapUsd: 6 });
  });

  it("keeps its plan in the checkpoint while it waits at the Gate", async () => {
    const { ports, finish, orderId } = await grilling();
    await finish(SMALL);

    const foreman = createForeman({ ...ports });
    await foreman.ready();

    expect(foreman.orders()[0]).toMatchObject({ id: orderId, phase: "SpecGate", planning: "small" });
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "SpecGate", plannedTicket: expect.objectContaining({ title: TICKET.title, risk: "medium" }) })]);
  });

  it("isn't left at the Gate without its plan when the owner rejects it: the plan is dropped and the Order planned in full", async () => {
    const { finish, gate, approve, reject, order, pmPrompts } = await grilling();
    await finish(SMALL);
    await reject();

    await finish(ending(HOLDOUTS));
    await finish("# Dark mode, again\n\nFollows the system.");
    expect(gate()!.plannedTicket).toBeUndefined();
    await approve();

    expect(order()).toMatchObject({ phase: "Ticketing", planning: "full", tickets: [] });
    expect(pmPrompts().at(-1)).toMatch(/^\/mattpocock-skills:to-tickets /);
  });
});

describe("a small Order's plan that can't be used", () => {
  const CASES: readonly (readonly [string, string, string])[] = [
    ["has two Tickets", plan(SPEC, [TICKET, { ...TICKET, key: "T2" }]), "it has 2 Tickets, and a small Order has one."],
    ["has no Ticket", plan(SPEC, []), "it proposed no Tickets."],
    ["has a high-risk Ticket", plan(SPEC, [{ ...TICKET, risk: "high" }]), "its Ticket is high risk."],
    ["has a Ticket a Ticketing Run couldn't give either", plan(SPEC, [{ ...TICKET, roles: ["wizard"] }]), "Ticket 1 needs one or more Roles from"],
    ["has no spec", plan(""), "it has no spec."],
    ["has no JSON", `<small-order>\n${SPEC}\n</small-order>`, "it didn't end with a JSON array of Tickets."],
    ["is empty", "<small-order></small-order>", "it has no spec."],
    ["has no end", `<small-order>\n${SPEC}\n${json([TICKET])}`, "its block has no end."],
    ["has no beginning", `${SPEC}\n${json([TICKET])}\n</small-order>`, "its block has no beginning."],
    ["comes with a proposed Target Repo", `${plan()}\n<proposed-repo>kobikis/api: the setting lives there</proposed-repo>`, "the PM also proposed another Target Repo"],
    ["repeats a Holdout Scenario in its spec", plan(`${SPEC}\n\n- ${SCENARIOS[1]!.replace("dark colours", "dark\ncolours")}`), "it repeats a Holdout Scenario"],
    ["repeats a Holdout Scenario in its Ticket", plan(SPEC, [{ ...TICKET, body: `Check: ${SCENARIOS[0]}` }]), "it repeats a Holdout Scenario"],
  ];

  it.each(CASES)("because it %s sends the Order to the to-spec Run, saying why", async (_, block, why) => {
    const { finish, order, gate, pmPrompts, said } = await grilling();

    await finish(ending(HOLDOUTS, block));

    expect(order()).toMatchObject({ phase: "Grilling", planning: "undecided", holdout: { scenarioCount: 3 } });
    expect(gate()).toBeUndefined();
    expect(pmPrompts()).toHaveLength(2);
    expect(pmPrompts()[1]).toMatch(/^\/mattpocock-skills:to-spec /);
    const lines = said().filter((line) => line.startsWith("Factory: "));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("The PM planned this as a small Order, but its plan can't be used: ");
    expect(lines[0]).toContain(why);
    // Neither the owner nor the to-spec Run is shown the plan.
    for (const seen of [said().join("\n"), pmPrompts()[1]!]) {
      expect(seen).not.toContain("Following the system's setting");
      expect(seen).not.toContain("Every page turns dark");
      expect(seen).not.toContain("small-order>");
    }
  });

  it("because the Order has two Target Repos sends it to the to-spec Run", async () => {
    const { finish, pmPrompts, said, gate } = await grilling([REPO, "kobikis/api"]);

    await finish(ending(plan(SPEC, [{ ...TICKET, repo: REPO }]), HOLDOUTS));

    expect(gate()).toBeUndefined();
    expect(pmPrompts()[1]).toMatch(/^\/mattpocock-skills:to-spec /);
    expect(said().join("\n")).toContain("the Order changes several Target Repos.");
  });

  it("because the owner never answered a proposed Target Repo, its grilling having been cut off, is refused too", async () => {
    const { ports, orderId } = await grilling();
    await ports.agentRunner.ask("run-1", [{ question: "Every page?" }], "<proposed-repo>kobikis/api: the setting lives there</proposed-repo>");
    // The factory restarts, and the waiting Run's saved session is lost.
    const { agentRunner } = ports;
    agentRunner.reattach = async () => "lost";
    const foreman = createForeman({ ...ports });
    await foreman.ready();

    await agentRunner.finish(agentRunner.runs[1]!.runId, SMALL);

    const order = foreman.orders().find((candidate) => candidate.id === orderId)!;
    expect(order).toMatchObject({ phase: "Grilling", targetRepos: [REPO] });
    expect(order.conversation.at(-1)!.text).toContain("the PM also proposed another Target Repo, which you haven't answered.");
    expect(agentRunner.runs.at(-1)!.request.prompt).toMatch(/^\/mattpocock-skills:to-spec /);
  });

  it("is planned in full from then on: the to-spec Run, the Gate and the Ticketing Run, as today", async () => {
    const { finish, approve, order, pmPrompts, gate } = await grilling();
    await finish(ending(plan(""), HOLDOUTS));

    await finish(SPEC);
    expect(gate()!.plannedTicket).toBeUndefined();
    await approve();
    await finish(json([TICKET]));

    expect(order()).toMatchObject({ phase: "Building", planning: "full" });
    expect(pmPrompts()).toHaveLength(3);
  });

  it("isn't shown, or used, when the PM writes it beside its questions", async () => {
    const { ports, foreman, finish, said, orderId, gate } = await grilling();

    await ports.agentRunner.ask("run-1", [{ question: "Every page?" }], `One question.\n${plan()}`);
    expect(said()).toEqual(["PM: One question."]);
    await foreman.execute({ type: "Answer", orderId, text: "Yes", from: "ui" });
    await finish(ending(HOLDOUTS));

    expect(gate()).toBeUndefined();
  });
});

describe("a small Order's Holdout Scenarios", () => {
  /** Everything an Implementer, the tracker or the conversation gets. */
  async function everythingSeen({ ports, order, foreman }: Followed): Promise<string> {
    const { holdout: _, ...shown } = order();
    return JSON.stringify([shown, foreman.inbox(), await ports.tracker.listTickets(), ports.agentRunner.runs.map((run) => run.request.prompt)]);
  }

  it.each([
    ["before the plan", `${HOLDOUTS}\n${plan()}`, "SpecGate"],
    ["after the plan", `${plan()}\n${HOLDOUTS}`, "SpecGate"],
    ["inside the plan's spec", plan(`${SPEC}\n\n${HOLDOUTS}`), "SpecGate"],
    ["around the plan", `<holdout-scenarios>${JSON.stringify(SCENARIOS)}\n${plan()}</holdout-scenarios>`, "Grilling"],
    ["crossing the plan's beginning", `<holdout-scenarios>${JSON.stringify(SCENARIOS)}\n<small-order>\n</holdout-scenarios>\n${SPEC}\n</small-order>`, "Grilling"],
    ["as text that isn't JSON", `${plan()}\n<holdout-scenarios>\n- ${SCENARIOS.join("\n- ")}\n</holdout-scenarios>`, "Grilling"],
    ["without an end, after the plan", `${plan()}\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}`, "SpecGate"],
    ["without an end, inside the plan", plan(`${SPEC}\n\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}`), "Grilling"],
    ["without a beginning, after the plan", `${plan()}\n${JSON.stringify(SCENARIOS)}</holdout-scenarios>`, "Grilling"],
    ["without a beginning, inside the plan", plan(`${SPEC}\n\n${JSON.stringify(SCENARIOS)}</holdout-scenarios>`), "Grilling"],
    ["in a plan without an end", `<small-order>\n${SPEC}\n${HOLDOUTS}\n${json([TICKET])}`, "Grilling"],
  ])("written %s never reach the spec, the Ticket or the conversation", async (_, block, phase) => {
    const context = await grilling();

    await context.finish(ending(block));
    expect(context.order().phase).toBe(phase);
    if (phase === "SpecGate") {
      await context.approve();
      expect(context.order().tickets).toHaveLength(1);
    }

    const seen = await everythingSeen(context);
    for (const scenario of SCENARIOS) expect(seen).not.toContain(scenario);
    expect(context.said().join("\n")).not.toContain("Every page turns dark");
  });
});

describe("a small Order's plan compared with the Holdout Scenarios", () => {
  const REPEATS = "The PM planned this as a small Order, but its plan can't be used: it repeats a Holdout Scenario, which Implementers must never see.";
  const UNKNOWN = "The PM planned this as a small Order, but its plan can't be used: the Holdout Scenarios couldn't be read, so nothing shows that it doesn't repeat one.";

  async function expectRefused({ order, gate, said, pmPrompts }: Followed, why: string) {
    expect(gate()).toBeUndefined();
    expect(order().phase).toBe("Grilling");
    expect(said().join("\n")).toContain(why);
    expect(pmPrompts().at(-1)).toMatch(/^\/mattpocock-skills:to-spec /);
  }

  it.each([
    ["in other letters, spacing and punctuation", "a visitor, who switches to DARK-MODE, still\n  sees it after re-loading the page"],
    ["with markdown marks in it", "> A **visitor** who switches to `dark mode`\n> *still* sees it after [reloading](https://example.com/reload) the page"],
  ])("is refused when it repeats one %s", async (_, copy) => {
    const inSpec = await grilling();
    await inSpec.finish(ending(plan(`${SPEC}\n\n${copy}`), HOLDOUTS));
    await expectRefused(inSpec, REPEATS);

    const inTicket = await grilling();
    await inTicket.finish(ending(plan(SPEC, [{ ...TICKET, body: `Done when:\n${copy}` }]), HOLDOUTS));
    await expectRefused(inTicket, REPEATS);
  });

  it("is refused when it repeats one the Brain couldn't keep", async () => {
    const context = await grilling();
    context.ports.brainStore.commit = async () => {
      throw new Error("The disk is full");
    };

    await context.finish(ending(plan(`${SPEC}\n\n${SCENARIOS[0]}`), HOLDOUTS));

    await expectRefused(context, REPEATS);
  });

  it("is refused when it repeats one the PM wrote earlier in the grilling, also when its last message brings others", async () => {
    const others = ["The toggle is on every page.", "The toggle can be reached with the keyboard.", "The toggle says which theme is on."];
    for (const last of ["", holdouts(others)]) {
      const context = await grilling();
      await context.ports.agentRunner.ask("run-1", [{ question: "Every page?" }], `One question.\n${HOLDOUTS}`);
      await context.foreman.execute({ type: "Answer", orderId: context.orderId, text: "Yes", from: "ui" });

      await context.finish(ending(plan(`${SPEC}\n\n${SCENARIOS[2]}`), last));

      await expectRefused(context, REPEATS);
    }
  });

  it("is refused when the Brain can't give back the ones the PM wrote earlier, whatever its last message holds", async () => {
    const failures: readonly (() => Promise<string | undefined>)[] = [
      async () => {
        throw new Error("The disk is gone");
      },
      async () => undefined,
    ];
    for (const read of failures) {
      for (const last of ["", HOLDOUTS]) {
        const context = await grilling();
        await context.ports.agentRunner.ask("run-1", [{ question: "Every page?" }], `One question.\n${HOLDOUTS}`);
        await context.foreman.execute({ type: "Answer", orderId: context.orderId, text: "Yes", from: "ui" });
        const { path } = context.order().holdout!;
        const { brainStore } = context.ports;
        const readPage = brainStore.read.bind(brainStore);
        brainStore.read = async (page) => (page === path ? read() : readPage(page));

        await context.finish(ending(plan(), last));

        await expectRefused(context, UNKNOWN);
      }
    }
  });

  it.each([
    ["too few of them", holdouts(SCENARIOS.slice(0, 2))],
    ["no array", holdouts({ first: SCENARIOS[0] })],
    ["no opening tag", `</holdout-scenarios>\n${plan()}`],
  ])("is refused when the PM's block of them was: it has %s", async (_, block) => {
    const context = await grilling();

    await context.finish(ending(plan(), block));

    await expectRefused(context, UNKNOWN);
  });
});

describe("the grilling prompt", () => {
  it("says when an Order is small and what its plan must hold, and offers it only with one Target Repo", async () => {
    const [prompt] = (await grilling()).pmPrompts();
    expect(prompt).toContain("one Implementer can finish as one Ticket in one sitting");
    expect(prompt).toContain("Several files, or a medium risk, don't rule it out.");
    expect(prompt).toMatch(/what changes, the acceptance criteria, what is out of scope, and where the tests go/);
    expect(prompt).toContain("<small-order>");
    // What a Ticketing Run is told of its Tickets, but not that it ends with them.
    expect(prompt).toContain("backend, frontend, data, devops");
    expect(prompt).toContain('"risk": "low|medium|high"');
    expect(prompt).not.toContain("End with the Tickets as your final message");

    const [both] = (await grilling([REPO, "kobikis/api"])).pmPrompts();
    expect(both).not.toContain("small-order");
  });
});

describe("an Order from before small Orders", () => {
  it("is planned in full, whatever its PM ends with", async () => {
    const { ports } = await grilling();
    // As an older factory saved it.
    const saved = JSON.parse(JSON.stringify(await ports.stateStore.load())) as { orders: { planning?: string }[] };
    for (const order of saved.orders) delete order.planning;
    await ports.stateStore.save(saved);
    ports.agentRunner.restart();
    const foreman = createForeman({ ...ports });
    await foreman.ready();
    const resumed = ports.agentRunner.runs.at(-1)!;
    expect(resumed.request.prompt).toMatch(/^\/mattpocock-skills:grill-with-docs /);
    expect(resumed.request.prompt).not.toContain("small-order");

    await ports.agentRunner.finish(resumed.runId, SMALL);

    expect(foreman.orders()[0]).toMatchObject({ phase: "Grilling" });
    expect(ports.agentRunner.runs.at(-1)!.request.prompt).toMatch(/^\/mattpocock-skills:to-spec /);
  });
});
