import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

const SCENARIOS = [
  "A visitor who switches to dark mode on the settings page still sees dark mode after reloading the browser tab.",
  "A visitor whose operating system prefers dark colours sees the dark theme on their very first visit.",
  "Switching themes never moves the page content around or loses text typed into an open form.",
];

/** How the grilling PM ends: its last words, then the Holdout Scenarios in their own block. */
function grillingEnd(scenarios: readonly string[] = SCENARIOS): string {
  return ["That's everything I need to write the spec.", "", "<holdout-scenarios>", JSON.stringify(scenarios), "</holdout-scenarios>"].join("\n");
}

const TWO_TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: ["T1"] },
];

async function grilledOrder(scenarios: readonly string[] = SCENARIOS) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1", grillingEnd(scenarios));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  return { ports, foreman, events, orderId, order };
}

describe("Holdout Scenarios", () => {
  it("are written by the grilling PM and kept in the Brain under the Order, out of the conversation and the spec", async () => {
    const { ports, order, orderId } = await grilledOrder();

    const path = `holdout/orders/2026-12-04-add-a-dark-mode-toggle-${orderId.slice(0, 8)}.md`;
    expect(order().holdout).toEqual({ path, scenarioCount: 3, rounds: [] });
    const page = await ports.brainStore.read(path);
    for (const scenario of SCENARIOS) expect(page).toContain(scenario);
    expect(ports.brainStore.commits.at(-1)!.message).toBe('Hold out 3 scenarios for "Add a dark mode toggle"');

    expect(order().conversation.at(-1)).toMatchObject({ author: "PM", text: "That's everything I need to write the spec." });
    const specPrompt = ports.agentRunner.runs[1]!.request.prompt;
    expect(specPrompt).toMatch(/^\/mattpocock-skills:to-spec /);
    for (const scenario of SCENARIOS) expect(specPrompt).not.toContain(scenario);
  });

  it("are asked for when grilling starts", async () => {
    const { ports } = await grilledOrder();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toMatch(/^\/mattpocock-skills:grill-with-docs Add a dark mode toggle\n/);
    expect(prompt).toMatch(/3 to 10 .*Holdout Scenarios/);
    expect(prompt).toContain("<holdout-scenarios>");
  });

  it("are kept, and kept out of the conversation, even when the PM writes them before its last round of questions", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);

    await ports.agentRunner.ask("run-1", [{ question: "Anything else?" }], `One more thing.\n${grillingEnd()}`);

    const order = foreman.orders()[0]!;
    expect(order.holdout?.scenarioCount).toBe(3);
    expect(order.conversation.at(-1)!.text).toBe("One more thing.\nThat's everything I need to write the spec.");
    for (const scenario of SCENARIOS) expect(JSON.stringify(order.conversation)).not.toContain(scenario);
  });

  it("aren't kept unless there are 3 to 10, and still never reach the conversation", async () => {
    const { ports, order } = await grilledOrder(SCENARIOS.slice(0, 2));

    expect(order().holdout).toBeUndefined();
    expect(await ports.brainStore.list("holdout")).toEqual([]);
    const said = order().conversation.map((message) => message.text).join("\n");
    expect(said).toContain("Holdout Scenarios");
    for (const scenario of SCENARIOS) expect(said).not.toContain(scenario);
  });
});

describe("a block of Holdout Scenarios with stray or odd tags", () => {
  const block = `<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`;
  const LEFTOVER = "Pressing the toggle twice brings back the first theme.";

  /** What the conversation holds after a grilling that ended with `message`, and how many scenarios were kept. */
  async function endedWith(message: string) {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports);
    await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    await ports.agentRunner.finish("run-1", message);
    const order = foreman.orders()[0]!;
    for (const scenario of [...SCENARIOS, LEFTOVER]) expect(JSON.stringify(order.conversation)).not.toContain(scenario);
    return { said: order.conversation.filter((message) => message.author === "PM").map((message) => message.text), kept: order.holdout?.scenarioCount };
  }

  it.each([
    ["a second closing tag right after the block", `Before.\n${block}</holdout-scenarios>`, ["Before."]],
    ["a stray closing tag further on, with what it closes", `Before.\n${block}\n${LEFTOVER}\n</holdout-scenarios>\nAfter.`, ["Before.\n\nAfter."]],
    ["two blocks, with the words between them", `Before.\n${block}\nBetween.\n${block}\nAfter.`, ["Before.\n\nBetween.\n\nAfter."]],
    ["a stray closing tag before the block", `${LEFTOVER}\n</holdout-scenarios>Before.\n${block}`, ["Before."]],
    ["tags in another letter case", `Before.\n<Holdout-Scenarios>${JSON.stringify(SCENARIOS)}</HOLDOUT-SCENARIOS>\nAfter.`, ["Before.\n\nAfter."]],
  ])("reads %s", async (_, message, said) => {
    expect(await endedWith(message)).toEqual({ said, kept: 3 });
  });

  it("drops everything before a closing tag when no opening tag says where the block began", async () => {
    expect(await endedWith(`Before.\n${JSON.stringify(SCENARIOS)}</holdout-scenarios>\nAfter.`)).toEqual({ said: ["After."], kept: undefined });
  });
});

/** An Order whose two Tickets are both built, so it has just moved to Verifying. */
async function builtOrder(scenarios: readonly string[] = SCENARIOS) {
  const context = await grilledOrder(scenarios);
  const { ports, foreman, order } = context;
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TWO_TICKETS) + "\n```");
  await ports.agentRunner.finishReviewed(order().tickets[0]!.runId!, "Added the tokens.");
  await ports.agentRunner.finishReviewed(order().tickets[1]!.runId!, "Added the toggle.");
  const verifierRun = () => order().holdout!.rounds.at(-1)!.runId!;
  return { ...context, verifierRun };
}

describe("Verifying", () => {
  it("starts a Verifier Run on the Integration Branch that gets every Holdout Scenario", async () => {
    const { ports, order, orderId, events } = await builtOrder();

    expect(order().phase).toBe("Verifying");
    const run = ports.agentRunner.runs.at(-1)!;
    expect(run.request).toEqual({
      role: "verifier",
      orderId,
      targetRepo: "kobikis/example-app",
      image: FAKE_BASE_IMAGE,
      baseBranch: `factory/order-${orderId.slice(0, 8)}/integration`,
      prompt: expect.any(String),
      model: "claude-opus-5-5",
      budgetUsd: 5,
      collectsEvidence: true,
    });
    SCENARIOS.forEach((scenario, index) => expect(run.request.prompt).toContain(`H${index + 1}: ${scenario}`));
    expect(order().holdout!.rounds).toEqual([{ number: 1, runId: run.runId }]);
    expect(order().runs.at(-1)).toMatchObject({ id: run.runId, role: "verifier", status: "Running" });
    expect(events.at(-1)).toMatchObject({
      type: "MessagePosted",
      message: { text: "Verifying round 1: the Verifier checks 3 Holdout Scenarios." },
    });
    expect(events.some((event) => event.type === "RunStarted" && event.runId === run.runId)).toBe(true);
  });

  it("starts only once every Ticket's work has passed review and landed", async () => {
    const { ports, foreman, order } = await grilledOrder(SCENARIOS);
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TWO_TICKETS) + "\n```");
    await ports.agentRunner.finishReviewed(order().tickets[0]!.runId!, "Added the tokens.");

    // The last Implementer finished, but its Reviewers haven't passed it yet.
    const last = order().tickets[1]!;
    await ports.agentRunner.finish(last.runId!, "Added the toggle.");
    expect(order().tickets[1]!.state).toBe("InReview");
    expect(order().phase).toBe("Building");
    expect(ports.agentRunner.runs.some((run) => run.request.role === "verifier")).toBe(false);

    await ports.agentRunner.passReviews(last.id);

    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Done", "Done"]);
    expect(order().phase).toBe("Verifying");
    expect(ports.agentRunner.runs.at(-1)!.request.role).toBe("verifier");
  });

  it("doesn't start without Holdout Scenarios, and says so", async () => {
    const { ports, order } = await builtOrder([]);

    expect(order().phase).toBe("Verifying");
    expect(ports.agentRunner.runs.some((run) => run.request.role === "verifier")).toBe(false);
    expect(order().conversation.at(-1)!.text).toMatch(/no Holdout Scenarios/);
  });
});

/** What a Verifier Run ends with: its verdict on each scenario, as a JSON block. */
function verdict(entries: unknown[]): string {
  return ["I checked every scenario.", "", "```json", JSON.stringify(entries, null, 2), "```"].join("\n");
}

const PASSED = (scenario: string) => ({ scenario, passed: true, evidence: `Tried ${scenario} in a browser; it behaved.` });

/** The Verifier fails H1, quoting the scenario in its evidence and, despite being told not to, in its fix. */
const H1_FAILED = {
  scenario: "H1",
  passed: false,
  evidence: `I tried "${SCENARIOS[0]}" and after reloading the page was light again.`,
  fix: {
    title: "The theme choice is forgotten on reload",
    body: `Reloading resets the theme to light. Expected: ${SCENARIOS[0]}`,
    roles: ["frontend"],
  },
};

describe("the Verifier's verdict", () => {
  it("records each scenario's pass and evidence, and a clean pass moves the Order to the merge Gate", async () => {
    const { ports, order, verifierRun, events } = await builtOrder();
    const runId = verifierRun();

    await ports.agentRunner.finish(runId, verdict([PASSED("H1"), PASSED("H2"), PASSED("H3")]));

    expect(order().holdout!.rounds).toEqual([
      {
        number: 1,
        runId,
        results: [
          { scenarioId: "H1", passed: true, evidence: "Tried H1 in a browser; it behaved." },
          { scenarioId: "H2", passed: true, evidence: "Tried H2 in a browser; it behaved." },
          { scenarioId: "H3", passed: true, evidence: "Tried H3 in a browser; it behaved." },
        ],
      },
    ]);
    expect(order().runs.at(-1)).toMatchObject({ id: runId, status: "Finished" });
    expect(order().phase).toBe("MergeGate");
    expect(events.filter((event) => event.type === "OrderPhaseChanged").at(-1)!.order.phase).toBe("MergeGate");
    expect(order().conversation.map((message) => message.text)).toContain("Verifying round 1: all 3 Holdout Scenarios pass.");
  });

  it("fails a scenario the Verifier gave no verdict on", async () => {
    const { ports, order, verifierRun } = await builtOrder();

    await ports.agentRunner.finish(verifierRun(), verdict([PASSED("H1"), PASSED("H3")]));

    expect(order().holdout!.rounds[0]!.results![1]).toMatchObject({
      scenarioId: "H2",
      passed: false,
      evidence: "The Verifier gave no verdict on this scenario.",
    });
    expect(order().phase).toBe("Building");
  });

  it("files a fix Ticket for each failure, never quoting a scenario, and sends the Order back to Building", async () => {
    const { ports, order, orderId, verifierRun } = await builtOrder();

    await ports.agentRunner.finish(verifierRun(), verdict([H1_FAILED, PASSED("H2"), PASSED("H3")]));

    const fixes = (await ports.tracker.listTickets({ labels: [`order:${orderId}`] })).filter((ticket) =>
      ticket.labels.includes("holdout-fix"),
    );
    expect(fixes).toEqual([
      expect.objectContaining({
        title: "The theme choice is forgotten on reload",
        labels: ["ready-for-agent", `order:${orderId}`, "role:frontend", "holdout-fix"],
        state: "open",
      }),
    ]);
    const [fix] = fixes;
    expect(fix!.body).toContain("Reloading resets the theme to light.");
    expect(fix!.body).not.toContain(SCENARIOS[0]);
    expect(fix!.body).not.toMatch(/switches to dark mode on the settings page/i);
    expect(order().holdout!.rounds[0]!.results![0]).toEqual({
      scenarioId: "H1",
      passed: false,
      evidence: H1_FAILED.evidence,
      fixTicketId: fix!.id,
    });
    expect(order().phase).toBe("Building");
    expect(order().tickets.at(-1)).toMatchObject({
      id: fix!.id,
      title: "The theme choice is forgotten on reload",
      roles: ["frontend"],
      fixesVerifyingRound: 1,
      state: "Running",
    });
    expect(order().conversation.map((message) => message.text)).toContain(
      "Verifying round 1: 2 of 3 Holdout Scenarios pass. Filed 1 fix Ticket and went back to Building.",
    );
  });

  it("verifies again once the fix Tickets are done", async () => {
    const { ports, order, verifierRun } = await builtOrder();
    await ports.agentRunner.finish(verifierRun(), verdict([H1_FAILED, PASSED("H2"), PASSED("H3")]));

    await ports.agentRunner.finishReviewed(order().tickets.at(-1)!.runId!, "Saved the theme.");

    expect(order().phase).toBe("Verifying");
    expect(order().holdout!.rounds).toHaveLength(2);
    expect(ports.agentRunner.runs.at(-1)!.request.role).toBe("verifier");
    await ports.agentRunner.finish(verifierRun(), verdict([PASSED("H1"), PASSED("H2"), PASSED("H3")]));
    expect(order().phase).toBe("MergeGate");
  });
});

/** Every six-word stretch of every scenario, lowercased: any of them in a text means it quotes a scenario. */
const SCENARIO_QUOTES = SCENARIOS.flatMap((scenario) => {
  const words = scenario.toLowerCase().replace(/[^a-z0-9' ]/g, "").split(" ");
  return words.slice(0, -5).map((_, index) => words.slice(index, index + 6).join(" "));
});

function quotesAScenario(text: string): boolean {
  const plain = text.toLowerCase().replace(/[^a-z0-9' ]/g, " ").replace(/\s+/g, " ");
  return SCENARIO_QUOTES.some((quote) => plain.includes(quote));
}

describe("keeping Holdout Scenarios hidden", () => {
  it("never puts them, or where they are, in any Implementer's or Reviewer's Run or anywhere on the tracker", async () => {
    const context = await builtOrder();
    const { ports, order } = context;
    const buildFixes = async () => {
      for (const ticket of order().tickets.filter((candidate) => candidate.state === "Running")) {
        await ports.agentRunner.finishReviewed(ticket.runId!, "Fixed it.");
      }
    };
    // Two failed rounds, each quoting scenarios in its evidence and fixes, then a clean pass.
    const h2Failed = { ...H1_FAILED, scenario: "H2", fix: { body: SCENARIOS[1] } };
    await ports.agentRunner.finish(context.verifierRun(), verdict([H1_FAILED, h2Failed, PASSED("H3")]));
    await buildFixes();
    await ports.agentRunner.finish(context.verifierRun(), verdict([H1_FAILED, h2Failed, PASSED("H3")]));
    await buildFixes();
    await ports.agentRunner.finish(context.verifierRun(), verdict([PASSED("H1"), PASSED("H2"), PASSED("H3")]));
    expect(order().phase).toBe("MergeGate");

    const verifierRuns = order().holdout!.rounds.map((round) => round.runId);
    expect(verifierRuns).toHaveLength(3);
    const others = ports.agentRunner.runs.filter((run) => !verifierRuns.includes(run.runId));
    expect(others.filter((run) => run.request.ticketId !== undefined).length).toBeGreaterThan(2);
    // Every Ticket's work was reviewed, so Reviewer Runs are among them.
    expect(others.filter((run) => run.request.readOnly === true).length).toBeGreaterThan(2);
    for (const { request } of others) {
      expect(quotesAScenario(JSON.stringify(request))).toBe(false);
      expect(JSON.stringify(request)).not.toContain(order().holdout!.path);
      // Only the PM, who writes them, is even told they exist.
      if (request.role !== "pm") expect(JSON.stringify(request)).not.toMatch(/holdout/i);
    }
    expect(quotesAScenario(ports.agentRunner.runs.find((run) => run.runId === verifierRuns[0])!.request.prompt)).toBe(true);

    // Agents search the Brain through the Foreman, and the scenarios are never among the hits.
    const hits = await context.foreman.search("visitor dark mode");
    expect(hits.some((hit) => hit.path === order().holdout!.path)).toBe(false);
    expect(await ports.brainStore.read(order().holdout!.path)).toContain(SCENARIOS[0]);

    const tickets = await ports.tracker.listTickets();
    expect(tickets.filter((ticket) => ticket.labels.includes("holdout-fix"))).toHaveLength(4);
    for (const ticket of tickets) {
      expect(quotesAScenario(`${ticket.title}\n${ticket.body}`)).toBe(false);
      for (const comment of await ports.tracker.listComments(ticket.id)) expect(quotesAScenario(comment.body)).toBe(false);
    }
  });
});

describe("escalating Verifying", () => {
  /** Fails H1 in `rounds` Verifying rounds, building each round's fix Ticket in between. */
  async function failRounds(context: Awaited<ReturnType<typeof builtOrder>>, rounds: number) {
    for (let round = 1; round <= rounds; round++) {
      if (round > 1) await context.ports.agentRunner.finishReviewed(context.order().tickets.at(-1)!.runId!, "Fixed it.");
      await context.ports.agentRunner.finish(context.verifierRun(), verdict([H1_FAILED, PASSED("H2"), PASSED("H3")]));
    }
  }

  it("goes back to Building after each of the first two failed rounds", async () => {
    const context = await builtOrder();

    await failRounds(context, 2);

    expect(context.order().phase).toBe("Building");
    expect(context.foreman.inbox()).toEqual([]);
  });

  it("opens an Inbox item after the third failed round instead of building again", async () => {
    const context = await builtOrder();
    const { foreman, order, orderId, events } = context;

    await failRounds(context, 3);

    expect(order().phase).toBe("Verifying");
    const fix = order().tickets.at(-1)!;
    expect(fix).toMatchObject({ fixesVerifyingRound: 3, state: "Blocked" });
    expect(fix.runId).toBeUndefined();
    expect(foreman.inbox()).toEqual([
      {
        id: expect.any(String),
        openedAt: expect.any(String),
        kind: "VerifyingEscalation",
        orderId,
        title: "Verifying failed 3 rounds in a row: Add a dark mode toggle",
        failedRounds: 3,
        passed: 2,
        scenarioCount: 3,
      },
    ]);
    expect(events.filter((event) => event.type === "InboxItemOpened").at(-1)).toMatchObject({ item: { kind: "VerifyingEscalation" } });
    expect(order().conversation.at(-1)!.text).toBe(
      "Verifying round 3: 2 of 3 Holdout Scenarios pass. Filed 1 fix Ticket. After 3 failed rounds in a row, the Order waits for you in the Inbox.",
    );
  });

  it("builds the fix Tickets and verifies again when the owner approves, escalating again only after three more failures", async () => {
    const context = await builtOrder();
    const { foreman, order, ports } = context;
    await failRounds(context, 3);
    const [item] = foreman.inbox();

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId: order().id });
    expect(foreman.inbox()).toEqual([]);
    expect(order().phase).toBe("Building");
    expect(order().tickets.at(-1)).toMatchObject({ fixesVerifyingRound: 3, state: "Running" });

    await ports.agentRunner.finishReviewed(order().tickets.at(-1)!.runId!, "Fixed it.");
    await ports.agentRunner.finish(context.verifierRun(), verdict([H1_FAILED, PASSED("H2"), PASSED("H3")]));
    expect(order().phase).toBe("Building");
    expect(foreman.inbox()).toEqual([]);
  });

  it("abandons the Order when the owner chooses Stop, which needs no comment", async () => {
    const context = await builtOrder();
    await failRounds(context, 3);
    const [item] = context.foreman.inbox();

    const result = await context.foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "reject", from: "ui" });

    expect(result).toEqual({ ok: true, orderId: context.orderId });
    expect(context.foreman.inbox()).toEqual([]);
    expect(context.order().phase).toBe("Abandoned");
    expect(context.events.filter((event) => event.type === "InboxItemResolved").at(-1)).toMatchObject({
      item: { kind: "VerifyingEscalation", resolution: { outcome: "Rejected", from: "ui" } },
    });
  });
});
