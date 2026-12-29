import { describe, expect, it, vi } from "vitest";
import { createForeman, type ForemanEvent, type ForemanOptions, type InboxItem } from "./index.ts";
import { cannedCost, cannedVerdict, createFakePorts, FakeClock, InMemoryEventLog, InMemoryTracker, type FakePorts } from "./fakes/index.ts";
import { retroPrompt } from "./retro.ts";

const REPO = "kobikis/example-app";
const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];
const RETRO = "## Retro\n\nThe Order went smoothly. The Implementer spent long finding the theme tokens.";

type MergeGateItem = Extract<InboxItem, { kind: "MergeGate" }>;
type BrainChangeItem = Extract<InboxItem, { kind: "BrainChange" }>;

function factory(options: ForemanOptions = {}, ports: FakePorts = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") })) {
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

type Factory = ReturnType<typeof factory>;

function lastRunOf({ ports }: Factory, orderId: string) {
  return ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
}

/** Starts an Order and takes it through grilling and the spec Gate, to its Tickets. */
async function ticketedOrder(context: Factory, request = "Add a dark mode toggle", scenarios = SCENARIOS) {
  const { ports, foreman } = context;
  const started = await foreman.execute({ type: "StartOrder", request, targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `Done.\n<holdout-scenarios>${JSON.stringify(scenarios)}</holdout-scenarios>`);
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, SPEC);
  const specGate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, "```json\n" + JSON.stringify(TICKETS) + "\n```");
  return { orderId, order };
}

async function buildRunningTickets(context: Factory, orderId: string) {
  const { ports, foreman } = context;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  for (const ticket of order().tickets.filter((candidate) => candidate.state === "Running")) {
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(REPO, branch, `Work on ${ticket.title}`, { [`src/${orderId}-${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
    await ports.agentRunner.reportCost(ticket.runId!, cannedCost(0.5));
    await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
  }
}

/** The Verifier passes every scenario its prompt names. */
async function passVerifying(context: Factory, orderId: string) {
  const run = lastRunOf(context, orderId);
  expect(run.request.role).toBe("verifier");
  await context.ports.agentRunner.finish(run.runId, cannedVerdict(run.request.prompt));
}

/** An Order taken through its merge Gate: the owner merged it, and it is in Retro. */
async function mergedOrder(context: Factory, request = "Add a dark mode toggle", scenarios = SCENARIOS) {
  const order = await ticketedOrder(context, request, scenarios);
  await buildRunningTickets(context, order.orderId);
  await passVerifying(context, order.orderId);
  const gate = context.foreman
    .inbox()
    .find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === order.orderId)!;
  await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "slack" });
  return order;
}

function brainChanges({ foreman }: Factory, orderId: string): BrainChangeItem[] {
  return foreman.inbox().filter((item): item is BrainChangeItem => item.kind === "BrainChange" && item.orderId === orderId);
}

describe("Retro", () => {
  it("starts a read-only Retro Run on the retro skill as soon as the merge Gate merges, with the Order's record but no Holdout Scenario", async () => {
    const context = factory();
    const { orderId, order } = await mergedOrder(context);

    expect(order().phase).toBe("Retro");
    const retro = lastRunOf(context, orderId);
    expect(retro.request.role).toBe("retro");
    expect(retro.request.readOnly).toBe(true);
    expect(retro.request.prompt).toMatch(/^\/mattpocock-skills:retro /);
    expect(retro.request.prompt).toContain("Add a dark mode toggle");
    expect(retro.request.prompt).toContain("Header toggle");
    expect(retro.request.prompt).toContain(order().dossier!);
    expect(retro.request.prompt).toContain("<brain-proposal>");
    for (const scenario of SCENARIOS) expect(retro.request.prompt).not.toContain(scenario);
    expect(order().runs.at(-1)).toMatchObject({ id: retro.runId, role: "retro", status: "Running" });
  });

  it("says how to read the Order's Tickets on GitHub from the sandbox, where gh doesn't work", async () => {
    const context = factory();
    const { orderId, order } = await mergedOrder(context);

    expect(lastRunOf(context, orderId).request.prompt).toContain(
      `curl -s -H "Authorization: Bearer $FACTORY_GATEWAY_TOKEN" "$FACTORY_GITHUB_API_URL/repos/${REPO}/issues/<number>"`,
    );
    const both = retroPrompt({ ...order(), targetRepos: [REPO, "kobikis/web"] });
    expect(both).toContain(`/repos/${REPO}/issues/`);
    expect(both).toContain("/repos/kobikis/web/issues/");
    // A Local repo's Tickets aren't on GitHub.
    expect(retroPrompt({ ...order(), targetRepo: "local/offline", targetRepos: ["local/offline"] })).not.toContain("FACTORY_GITHUB_API_URL");
  });

  it("gives the Order's cost with the tokens read from and written to the prompt cache, which most input is", async () => {
    const { order } = await mergedOrder(factory());
    const total = { inputTokens: 78, outputTokens: 23_493, cacheReadInputTokens: 900_000, cacheCreationInputTokens: 60_000, estimatedUsd: 5.67 };

    expect(retroPrompt({ ...order(), cost: { total, byRole: [] } })).toContain(
      "- Total: $5.67 estimated (78 input tokens besides 900000 read from and 60000 written to the prompt cache, 23493 output tokens)",
    );
  });

  it("asks the Retro Run to aim each Brain lesson: who it's for and which areas it applies to", async () => {
    const context = factory();
    const { orderId } = await mergedOrder(context);
    const { prompt } = lastRunOf(context, orderId).request;

    expect(prompt).toContain('"audience": ["implementer", "backend"], "areas": ["auth"]');
    expect(prompt).toContain("pm, implementer, reviewer, verifier, backend, frontend, data, devops, security, privacy, doubt, docs, everyone");
    expect(prompt).toContain("auth, data, api, infra, deps, ui, all");
  });

  it("puts the lessons the Retro Run proposes in the Inbox for the owner, a Brain lesson with its tags", async () => {
    const context = factory();
    const { ports } = context;
    const { orderId } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Point agents at the theme tokens", text: "Add a navigation pointer.", scope: "repo" });
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Reviewers miss flaky tests", text: "Run the suite twice.", audience: ["reviewer"], areas: ["ui"] });

    expect(brainChanges(context, orderId).map((item) => item.title)).toEqual([
      `Approve a lesson for ${REPO}: Point agents at the theme tokens`,
      "Approve a lesson: Reviewers miss flaky tests",
    ]);
    expect(brainChanges(context, orderId)[0]!.proposedBy).toEqual({ runId: retro.runId, role: "retro" });
    expect(brainChanges(context, orderId)[1]!.proposal).toMatchObject({ audience: ["reviewer"], areas: ["ui"] });
  });

  it("approves a factory lesson into the Brain, and a repo lesson as a PR against the repo's agent instructions", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, "CLAUDE.md", "# Example app\n\nRead docs/agents/agent-map.md first.\n");
    const { orderId, order } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Point agents at the theme tokens", text: "Theme tokens live in src/theme.ts.", scope: "repo" });
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Run flaky suites twice", text: "Reviewers should rerun flaky suites." });
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Name the standards", text: "No default exports.", scope: "repo", path: "CODING_STANDARDS.md" });
    await ports.agentRunner.finish(retro.runId, RETRO);
    const [repoLesson, factoryLesson, standardsLesson] = brainChanges(context, orderId);

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: repoLesson!.id, decision: "approve", from: "ui" })).toEqual({ ok: true, orderId });
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: factoryLesson!.id, decision: "approve", from: "slack" })).toEqual({ ok: true, orderId });
    await foreman.execute({ type: "ResolveInboxItem", itemId: standardsLesson!.id, decision: "approve", from: "ui" });

    const lessonPrs = ports.repoHost.pullRequests.filter((pr) => pr.title.startsWith("Lesson: "));
    expect(lessonPrs).toEqual([
      expect.objectContaining({ targetRepo: REPO, title: "Lesson: Point agents at the theme tokens", state: "open" }),
      expect.objectContaining({ targetRepo: REPO, title: "Lesson: Name the standards", state: "open" }),
    ]);
    expect(ports.repo.fileAt(REPO, lessonPrs[0]!.branch, "CLAUDE.md")).toBe(
      "# Example app\n\nRead docs/agents/agent-map.md first.\n\n## Lesson: Point agents at the theme tokens\n\nTheme tokens live in src/theme.ts.\n",
    );
    expect(ports.repo.fileAt(REPO, lessonPrs[1]!.branch, "CODING_STANDARDS.md")).toBe("## Lesson: Name the standards\n\nNo default exports.\n");
    // Nothing reached main: the owner merges a lesson PR like any other.
    expect(await ports.repo.log(REPO, lessonPrs[0]!.branch)).toHaveLength(1);
    expect(order().conversation.map((message) => message.text)).toContain(
      `Opened PR #${lessonPrs[0]!.number} on ${REPO} with the lesson "Point agents at the theme tokens".`,
    );
    // The repo lesson stays out of the Brain; the factory one is a Brain page.
    expect(await ports.brainStore.read("lessons/2026-12-04-run-flaky-suites-twice.md")).toContain("Reviewers should rerun flaky suites.");
    expect((await ports.brainStore.list("lessons")).filter((path) => path.includes("theme-tokens"))).toEqual([]);
  });

  it("refuses a lesson with a scope it doesn't know, or a repo path outside the repo's markdown", async () => {
    const context = factory();
    const { ports } = context;
    const { orderId, order } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Odd", text: "x", scope: "team" } as never);
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Sneaky", text: "x", scope: "repo", path: "../secrets.md" });
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Code", text: "x", scope: "repo", path: "src/app.ts" });

    expect(brainChanges(context, orderId)).toEqual([]);
    expect(order().conversation.filter((message) => message.text.startsWith("Ignored a Brain change from the RETRO Run"))).toHaveLength(3);
  });

  it("withdraws the question whether to continue past the cap when the Order closes, as nothing is left to continue", async () => {
    const context = factory();
    const { ports, foreman, events } = context;
    const { orderId, order } = await mergedOrder(context);
    const capItems = () => foreman.inbox().filter((item) => item.kind === "OrderCap");
    // The Retro Run's own Cost takes the Order over its cap, as its last step.
    await foreman.execute({ type: "SetOrderCap", orderId, capUsd: order().cost.total.estimatedUsd + 0.2, from: "ui" });
    expect(capItems()).toEqual([]);
    await ports.agentRunner.reportCost(lastRunOf(context, orderId).runId, cannedCost(0.3));
    expect(capItems()).toHaveLength(1);

    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, RETRO);

    expect(order().phase).toBe("Closed");
    expect(order().hold).toBeUndefined();
    expect(capItems()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "InboxItemResolved",
        item: expect.objectContaining({ kind: "OrderCap", orderId, resolution: expect.objectContaining({ outcome: "Withdrawn", comment: "The Order closed." }) }),
      }),
    );
  });

  it("withdraws, at its next start, a cap question an earlier factory left on a closed Order, and keeps an open Order's", async () => {
    const context = factory();
    const { ports } = context;
    const closed = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, closed.orderId).runId, RETRO);
    const open = await mergedOrder(context, "Add a footer");
    await context.foreman.execute({ type: "SetOrderCap", orderId: open.orderId, capUsd: 0.01, from: "ui" });
    // As the factory before this rule saved it: closed, on hold, its question still in the Inbox.
    const saved: any = structuredClone(await ports.stateStore.load());
    const question = saved.inbox.find((item: InboxItem) => item.kind === "OrderCap");
    saved.inbox.push({ ...question, id: "left-over", orderId: closed.orderId });
    saved.orders.find((order: { id: string }) => order.id === closed.orderId).hold = { reason: "OrderCap", since: "2026-12-04T10:00:00.000Z" };
    await ports.stateStore.save(saved);
    ports.agentRunner.restart();

    const restarted = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() }, { reconcileEveryMs: 0 });
    await restarted.ready();

    expect(restarted.inbox().filter((item) => item.kind === "OrderCap").map((item) => item.orderId)).toEqual([open.orderId]);
    expect(restarted.orders().find((order) => order.id === closed.orderId)!.hold).toBeUndefined();
  });

  it("closes the Order when the Retro Run ends: the Dossier gets its final sections and is frozen", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, order } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);
    await ports.agentRunner.propose(retro.runId, { kind: "decision", title: "Themes live in CSS variables", text: "Across repos." });
    const decision = brainChanges(context, orderId)[0]!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: decision.id, decision: "approve", from: "ui" });
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Grill about themes", text: "Ask early." });
    await ports.agentRunner.reportCost(retro.runId, cannedCost(0.3));

    await ports.agentRunner.finish(retro.runId, RETRO);

    expect(order().phase).toBe("Closed");
    expect(foreman.status().openOrdersByPhase).toEqual([]);
    expect(order().conversation.at(-1)!.text).toBe(
      `Order closed. Its Dossier is final and frozen. 3 Holdout Scenarios joined the Holdout Suite of ${REPO}.`,
    );
    const dossier = (await ports.brainStore.read(order().dossier!))!;
    const headings = [...dossier.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual([
      "Grilling transcript",
      "Tickets",
      "Decisions",
      "Run outcomes",
      "Verifying rounds",
      "Cost",
      "Where the time went",
      "Retro",
      "Retro",
      "Closed",
    ]);
    const ticket = order().tickets[0]!;
    expect(dossier).toContain(`- #${ticket.id} Header toggle (frontend): Done, 1 Implementer Run, 1 commit, $0.50`);
    expect(dossier).toContain("- [0001. Themes live in CSS variables](../decisions/0001-themes-live-in-css-variables.md)");
    expect(dossier).toContain("- Waiting for the owner: Approve a lesson: Grill about themes");
    expect(dossier).toContain(`- ${retro.runId} RETRO: Finished ($0.30)`);
    expect(dossier).toContain("### Round 1: 3 of 3 Holdout Scenarios passed");
    expect(dossier).toContain("- H1: passed. Canned check: exercised H1 against the Integration Branch and it behaved as described (see H1/screenshot.png).");
    expect(dossier).toContain(`- Total: $${order().cost.total.estimatedUsd.toFixed(2)} estimated`);
    expect(dossier).toContain("| The Order, start to close |");
    expect(dossier).toContain("| Runs: frontend |");
    expect(dossier).toContain("| Waiting on you |");
    expect(dossier).toContain("The Implementer spent long finding the theme tokens.");
    expect(dossier).toContain("Merged into main from PR #1 (memory://kobikis/example-app/pull/1); closed 2026-12-04");
    for (const scenario of SCENARIOS) expect(dossier).not.toContain(scenario);

    // Frozen: a later Dossier section becomes a correction for the owner, and the page never changes.
    const later = await foreman.execute({ type: "StartOrder", request: "Unrelated", targetRepo: "kobikis/other-app" });
    if (!later.ok) throw new Error(later.error);
    await ports.agentRunner.propose(lastRunOf(context, later.orderId).runId, { kind: "dossier", heading: "Afterthought", text: "More.", dossier: order().dossier! });
    expect(await ports.brainStore.read(order().dossier!)).toBe(dossier);
    expect(foreman.inbox().at(-1)!.title).toContain("Correction to the Dossier");
  });

  it("closes the Order without a retro when the Retro Run fails", async () => {
    const context = factory();
    const { ports } = context;
    const { orderId, order } = await mergedOrder(context);

    await ports.agentRunner.fail(lastRunOf(context, orderId).runId, "The agent crashed.");

    expect(order().phase).toBe("Closed");
    expect(await ports.brainStore.read(order().dossier!)).toContain("## Retro\n\nThe Retro Run failed: The agent crashed.");
    // A retro is never worth holding an Order open for: no Run failed item.
    expect(context.foreman.inbox().some((item) => item.kind === "RunFailed")).toBe(false);
  });
});

describe("The Holdout Suite", () => {
  it("holds a closed Order's passing scenarios where only the Verifier reads them", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, order } = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, RETRO);

    const suite = (await ports.brainStore.read("holdout/repos/kobikis/example-app.md"))!;
    expect([...suite.matchAll(/^## (S\d+.*)$/gm)].map((match) => match[1])).toEqual([
      `S1 (from Order ${orderId.slice(0, 8)}, H1)`,
      `S2 (from Order ${orderId.slice(0, 8)}, H2)`,
      `S3 (from Order ${orderId.slice(0, 8)}, H3)`,
    ]);
    for (const scenario of SCENARIOS) expect(suite).toContain(scenario);
    expect(order().phase).toBe("Closed");
    // Hidden from agents like every Holdout Scenario.
    expect((await foreman.search("visitor dark mode reloading")).map((hit) => hit.path).filter((path) => path.startsWith("holdout/"))).toEqual([]);
  });

  it("verifies a later Order on the repo against the suite too, and files a fix Ticket for a suite scenario it breaks", async () => {
    const context = factory();
    const { ports } = context;
    const first = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, first.orderId).runId, RETRO);
    const ownScenarios = ["A visitor sees the footer on every page.", "The footer links to the privacy policy.", "The footer shows the year."];

    const second = await ticketedOrder(context, "Add a footer", ownScenarios);
    await buildRunningTickets(context, second.orderId);
    const verifier = lastRunOf(context, second.orderId);

    expect(verifier.request.role).toBe("verifier");
    for (const [index, scenario] of ownScenarios.entries()) expect(verifier.request.prompt).toContain(`H${index + 1}: ${scenario}`);
    for (const [index, scenario] of SCENARIOS.entries()) expect(verifier.request.prompt).toContain(`S${index + 1}: ${scenario}`);
    // Only the Verifier sees the suite: no other Run of the second Order did.
    for (const run of ports.agentRunner.runs.filter((candidate) => candidate.request.orderId === second.orderId && candidate.request.role !== "verifier")) {
      for (const scenario of SCENARIOS) expect(run.request.prompt).not.toContain(scenario);
    }

    const verdict = [
      ...["H1", "H2", "H3", "S1", "S3"].map((scenario) => ({ scenario, passed: true, evidence: `${scenario} works.` })),
      { scenario: "S2", passed: false, evidence: "The first visit shows the light theme.", fix: { title: "Respect the system theme", body: "Use prefers-color-scheme.", roles: ["frontend"] } },
    ];
    await ports.agentRunner.finish(verifier.runId, "```json\n" + JSON.stringify(verdict) + "\n```");

    expect(second.order().phase).toBe("Building");
    expect(second.order().holdout!.rounds[0]!.results!.map((result) => [result.scenarioId, result.passed])).toEqual([
      ["H1", true],
      ["H2", true],
      ["H3", true],
      ["S1", true],
      ["S2", false],
      ["S3", true],
    ]);
    expect(second.order().tickets.at(-1)).toMatchObject({ title: "Respect the system theme", fixesVerifyingRound: 1 });
  });

  it("keeps another repo's suite out of an Order's Verifier", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const first = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, first.orderId).runId, RETRO);

    const started = await foreman.execute({ type: "StartOrder", request: "Fix the docs", targetRepo: "kobikis/other-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish(lastRunOf(context, started.orderId).runId, `Done.\n<holdout-scenarios>${JSON.stringify(["Docs render.", "Links work.", "Search finds pages."])}</holdout-scenarios>`);
    await ports.agentRunner.finish(lastRunOf(context, started.orderId).runId, SPEC);
    const specGate = foreman.inbox().find((item) => item.orderId === started.orderId && item.kind === "SpecGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(lastRunOf(context, started.orderId).runId, "```json\n" + JSON.stringify(TICKETS) + "\n```");
    const ticket = foreman.orders().find((order) => order.id === started.orderId)!.tickets[0]!;
    await ports.agentRunner.finishReviewed(ticket.runId!, "Built.");

    const verifier = lastRunOf(context, started.orderId);
    expect(verifier.request.role).toBe("verifier");
    expect(verifier.request.prompt).not.toContain("S1: ");
  });

  it("checks a round against the suite as it was when the round started, even if the suite grew meanwhile", async () => {
    const context = factory({ settings: { maxOpenOrdersPerRepo: 5 } });
    const { ports } = context;
    const second = await ticketedOrder(context, "Add a footer", ["Footer one.", "Footer two.", "Footer three."]);
    const first = await mergedOrder(context);
    await buildRunningTickets(context, second.orderId);
    const verifier = lastRunOf(context, second.orderId);
    expect(verifier.request.prompt).not.toContain("S1: ");

    // The first Order closes while the second's Verifier works: the suite grows under it.
    await ports.agentRunner.finish(lastRunOf(context, first.orderId).runId, RETRO);
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));

    expect(second.order().holdout!.rounds[0]!.results!.map((result) => result.scenarioId)).toEqual(["H1", "H2", "H3"]);
    expect(second.order().phase).toBe("MergeGate");
  });
});

describe("An outdated Holdout Suite scenario", () => {
  const FOOTER = ["A visitor sees the footer on every page.", "The footer links to the privacy policy.", "The footer shows the year."];
  const SUITE_PAGE = "holdout/repos/kobikis/example-app.md";
  const passed = (...ids: string[]) => ids.map((scenario) => ({ scenario, passed: true, evidence: `${scenario} works.` }));
  const outdated = (scenario: string, evidence = "The dark theme was removed on purpose in commit abc1234.") => ({ scenario, passed: false, outdated: true, evidence });
  const verdict = (...entries: object[]) => "```json\n" + JSON.stringify(entries) + "\n```";

  /** A closed Order put SCENARIOS in the suite; a second Order's Verifier is at work. */
  async function verifyingSecond() {
    const context = factory({ settings: { maxOpenOrdersPerRepo: 5 } });
    const first = await mergedOrder(context);
    await context.ports.agentRunner.finish(lastRunOf(context, first.orderId).runId, RETRO);
    const second = await ticketedOrder(context, "Add a footer", FOOTER);
    await buildRunningTickets(context, second.orderId);
    const verifier = lastRunOf(context, second.orderId);
    return { context, second, verifier, finish: (...entries: object[]) => context.ports.agentRunner.finish(verifier.runId, verdict(...entries)) };
  }

  const gateOf = (context: Factory, orderId: string) =>
    context.foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId);

  it("gets no fix Ticket: the Order goes to its merge Gate, which names it", async () => {
    const { context, second, verifier, finish } = await verifyingSecond();
    expect(verifier.request.prompt).toContain('"outdated": true');

    await finish(...passed("H1", "H2", "H3", "S1"), outdated("S2"), outdated("S3"));

    expect(second.order().phase).toBe("MergeGate");
    expect(second.order().tickets).toHaveLength(1);
    const { holdout } = gateOf(context, second.orderId)!;
    expect(holdout).toMatchObject({ passed: 4, scenarioCount: 4, outdated: 2 });
    expect(holdout.results.at(-1)).toMatchObject({ scenarioId: "S3", passed: false, outdated: true, evidence: expect.stringContaining("abc1234") });
    expect(second.order().conversation.map((message) => message.text)).toContain(
      "Verifying round 1: all 4 Holdout Scenarios pass. 2 from earlier Orders are outdated: what they check was removed on purpose, the Verifier says.",
    );
  });

  it("is retired once the owner merged, and the others keep being checked", async () => {
    const { context, second, finish } = await verifyingSecond();
    await finish(...passed("H1", "H2", "H3", "S1", "S3"), outdated("S2"));
    // Not before: the owner may reject the merge.
    expect(await context.ports.brainStore.read(SUITE_PAGE)).not.toContain("Retired:");

    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, second.orderId)!.id, decision: "approve", from: "ui" });
    await context.ports.agentRunner.finish(lastRunOf(context, second.orderId).runId, RETRO);

    expect(second.order().phase).toBe("Closed");
    expect(await context.ports.brainStore.read(SUITE_PAGE)).toContain(`Retired: by Order ${second.orderId.slice(0, 8)}, as what it checks was removed on purpose.`);
    const third = await ticketedOrder(context, "Add a header", ["Header one.", "Header two.", "Header three."]);
    await buildRunningTickets(context, third.orderId);
    const { prompt } = lastRunOf(context, third.orderId).request;
    expect(prompt).not.toContain(SCENARIOS[1]);
    for (const [id, scenario] of [["S1", SCENARIOS[0]], ["S3", SCENARIOS[2]], ["S4", FOOTER[0]], ["S6", FOOTER[2]]]) expect(prompt).toContain(`${id}: ${scenario}`);
  });

  it("leaves a round under way with the numbers it started with", async () => {
    const { context, second, finish } = await verifyingSecond();
    const third = await ticketedOrder(context, "Add a header", ["Header one.", "Header two.", "Header three."]);
    await buildRunningTickets(context, third.orderId);
    const verifier = lastRunOf(context, third.orderId);
    await finish(...passed("H1", "H2", "H3", "S2", "S3"), outdated("S1"));
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context, second.orderId)!.id, decision: "approve", from: "ui" });
    await context.ports.agentRunner.finish(lastRunOf(context, second.orderId).runId, RETRO);

    await context.ports.agentRunner.finish(
      verifier.runId,
      verdict(...passed("H1", "H2", "H3", "S3"), outdated("S1"), { scenario: "S2", passed: false, evidence: "Light on the first visit.", fix: { title: "Respect the system theme" } }),
    );

    expect(third.order().holdout!.rounds[0]!.results!.map(({ scenarioId, passed }) => [scenarioId, passed])).toEqual([["H1", true], ["H2", true], ["H3", true], ["S2", false], ["S3", true]]);
    expect(third.order().tickets.at(-1)).toMatchObject({ title: "Respect the system theme" });
  });

  it.each([
    ["one of the Order's own", outdated("H2")],
    ["one the Verifier gives no reason for", outdated("S2", " ")],
  ])("isn't %s: that fails, and is fixed", async (_, entry) => {
    const { second, finish } = await verifyingSecond();
    const rest = passed("H1", "H2", "H3", "S1", "S2", "S3").filter(({ scenario }) => scenario !== entry.scenario);

    await finish(...rest, entry);

    expect(second.order().phase).toBe("Building");
    expect(second.order().tickets.at(-1)).toMatchObject({ fixesVerifyingRound: 1 });
    expect(second.order().holdout!.rounds[0]!.results!.find((result) => result.scenarioId === entry.scenario)).not.toHaveProperty("outdated");
  });

  it("isn't offered to a Verifier whose repo has no suite yet", async () => {
    const context = factory();
    const { orderId } = await ticketedOrder(context);
    await buildRunningTickets(context, orderId);

    expect(lastRunOf(context, orderId).request.prompt).not.toContain("outdated");
  });
});

const RECIPE_PATH = "docs/agents/run-recipe.md";
const TEST_SECTION_LESSON = "Add a Test section to the Run Recipe";

/** A Run Recipe whose Test section says `test`, or that has none. */
function recipe(test?: string): string {
  return [
    "# Run Recipe",
    "",
    "## Boot",
    "",
    "`npm run dev` on port 3000",
    ...(test === undefined ? [] : ["", "## Test", "", test]),
    "",
    "## Health check",
    "",
    "`curl -f http://localhost:3000/health`",
    "",
  ].join("\n");
}

describe("A Test section for a Run Recipe that has none", () => {
  it("asks the Retro Run for the test command the Order's work added, and proposes a Run Recipe change adding a Test section with it", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe());
    const { orderId, order } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    expect(retro.request.prompt).toContain("<test-command>");
    await ports.agentRunner.finish(retro.runId, `${RETRO}\n\n<test-command>npm ci && npm test</test-command>`);

    expect(brainChanges(context, orderId)).toEqual([
      expect.objectContaining({
        title: `Approve a lesson for ${REPO}: ${TEST_SECTION_LESSON}`,
        proposal: {
          kind: "lesson",
          scope: "repo",
          path: RECIPE_PATH,
          title: TEST_SECTION_LESSON,
          text: "## Test\n\n```sh\nnpm ci && npm test\n```",
        },
        proposedBy: { runId: retro.runId, role: "retro" },
      }),
    ]);
    // The block is for the Foreman: the retro kept in the Dossier doesn't carry it.
    const dossier = (await ports.brainStore.read(order().dossier!))!;
    expect(dossier).toContain(`- Waiting for the owner: Approve a lesson for ${REPO}: ${TEST_SECTION_LESSON}`);
    expect(dossier).not.toContain("<test-command>");
    expect(order().phase).toBe("Closed");
  });

  it("proposes nothing when the Run Recipe already has a Test section", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe("```sh\nnpm test\n```"));
    const { orderId } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    expect(retro.request.prompt).not.toContain("<test-command>");
    await ports.agentRunner.finish(retro.runId, `${RETRO}\n\n<test-command>npm run test:all</test-command>`);

    expect(brainChanges(context, orderId)).toEqual([]);
  });

  for (const [what, ending] of [
    ["names no test command", ""],
    ["says there is none", "\n\n<test-command>None</test-command>"],
  ] as const) {
    it(`proposes nothing when the Retro Run ${what}`, async () => {
      const context = factory();
      const { ports } = context;
      ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe());
      const { orderId, order } = await mergedOrder(context);

      await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}${ending}`);

      expect(brainChanges(context, orderId)).toEqual([]);
      expect(order().phase).toBe("Closed");
    });
  }

  it("fills in a Test section that says None, rather than adding a second one", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe("None."));
    const { orderId } = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n<test-command>\npytest\n</test-command>`);
    const [item] = brainChanges(context, orderId);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "slack" });

    const pr = ports.repoHost.pullRequests.find((candidate) => candidate.title === `Lesson: ${TEST_SECTION_LESSON}`)!;
    expect(ports.repo.fileAt(REPO, pr.branch, RECIPE_PATH)).toBe(recipe("```sh\npytest\n```"));
  });

  for (const from of ["ui", "slack"] as const) {
    it(`once approved via ${from === "ui" ? "the UI" : "Slack"} and merged, gives the next Implementer Run a real finish check`, async () => {
      const context = factory();
      const { ports, foreman } = context;
      ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe());
      const { orderId, order } = await mergedOrder(context);
      await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n\n<test-command>npm ci && npm test</test-command>`);
      const [item] = brainChanges(context, orderId);
      // Nothing changes the Run Recipe before the owner approves.
      expect(ports.repoHost.pullRequests.filter((pr) => pr.title.startsWith("Lesson: "))).toEqual([]);

      expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from })).toEqual({ ok: true, orderId });

      const pr = ports.repoHost.pullRequests.find((candidate) => candidate.title === `Lesson: ${TEST_SECTION_LESSON}`)!;
      expect(pr).toMatchObject({ targetRepo: REPO, state: "open", body: expect.stringContaining("npm ci && npm test") });
      const proposed = ports.repo.fileAt(REPO, pr.branch, RECIPE_PATH)!;
      expect(proposed).toBe(`${recipe().trimEnd()}\n\n## Test\n\n\`\`\`sh\nnpm ci && npm test\n\`\`\`\n`);
      expect(order().conversation.at(-1)?.text).toBe(`Opened PR #${pr.number} on ${REPO} with the lesson "${TEST_SECTION_LESSON}".`);

      // The owner merges the PR on GitHub, so the default branch has the Test section.
      await ports.repoHost.mergePullRequest(REPO, pr.number);
      ports.repoHost.writeFile(REPO, RECIPE_PATH, proposed);
      const next = await ticketedOrder(context, "Add a footer");

      const implementer = ports.agentRunner.runs.find((run) => run.request.orderId === next.orderId && run.request.ticketId !== undefined)!;
      expect(implementer.request.finishCheck).toEqual({ command: "npm ci && npm test", timeoutSeconds: 600 });
    });
  }
});

const LINT_SECTION_LESSON = "Add a Lint section to the Run Recipe";
const TESTED = recipe("```sh\nnpm test\n```");

describe("A Lint section for a Run Recipe that has tests but no Lint", () => {
  it("asks the Retro Run for a check-only lint command, and proposes it on its own, without the block in the Dossier", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, TESTED);
    const { orderId, order } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    expect(retro.request.prompt).toContain("<lint-command>");
    expect(retro.request.prompt).toContain("never `--fix`");
    expect(retro.request.prompt).not.toContain("<test-command>");
    await ports.agentRunner.finish(retro.runId, `${RETRO}\n\n<lint-command>npm run lint</lint-command>`);

    expect(brainChanges(context, orderId)).toEqual([
      expect.objectContaining({
        title: `Approve a lesson for ${REPO}: ${LINT_SECTION_LESSON}`,
        proposal: { kind: "lesson", scope: "repo", path: RECIPE_PATH, title: LINT_SECTION_LESSON, text: "## Lint\n\n```sh\nnpm run lint\n```" },
      }),
    ]);
    expect((await ports.brainStore.read(order().dossier!))!).not.toContain("<lint-command>");
  });

  for (const [what, recipeText] of [
    ["has no Test command", recipe()],
    ["has a Lint section saying None, the owner's choice", `${TESTED.trimEnd()}\n\n## Lint\n\nNone.\n`],
    ["already has a Lint command", `${TESTED.trimEnd()}\n\n## Lint\n\n\`npm run lint\`\n`],
  ] as const) {
    it(`doesn't ask when the Run Recipe ${what}`, async () => {
      const context = factory();
      context.ports.repoHost.writeFile(REPO, RECIPE_PATH, recipeText);
      const { orderId } = await mergedOrder(context);

      expect(lastRunOf(context, orderId).request.prompt).not.toContain("<lint-command");
    });
  }

  it("proposes nothing for a recipe that has a Lint heading, even one saying None", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, `${TESTED.trimEnd()}\n\n## Lint\n\nNone.\n`);
    const { orderId } = await mergedOrder(context);

    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n\n<lint-command>npm run lint</lint-command>`);

    expect(brainChanges(context, orderId)).toEqual([]);
  });

  it("ignores a lint command that isn't a plain command, saying so", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, TESTED);
    const { orderId, order } = await mergedOrder(context);

    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n\n<lint-command>\n\`\`\`sh\nnpm run lint\n\`\`\`\n</lint-command>`);

    expect(brainChanges(context, orderId)).toEqual([]);
    expect(order().conversation.map((message) => message.text)).toContain("Ignored the lint command the Retro Run named: it isn't a plain command.");
  });

  it("ignores a lint command for a repo that isn't the Order's, saying so", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, TESTED);
    const { orderId, order } = await mergedOrder(context);

    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n\n<lint-command repo="someone/else">npm run lint</lint-command>`);

    expect(brainChanges(context, orderId)).toEqual([]);
    expect(order().conversation.map((message) => message.text)).toContain(
      "Ignored the lint command the Retro Run named for someone/else: it isn't one of the Order's Target Repos.",
    );
  });

  it("once approved, opens a PR placing the Lint section right after the Test section, which the finish check reads", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, TESTED);
    const { orderId } = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n\n<lint-command>npm run lint && npx tsc --noEmit</lint-command>`);
    const [item] = brainChanges(context, orderId);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });

    const pr = ports.repoHost.pullRequests.find((candidate) => candidate.title === `Lesson: ${LINT_SECTION_LESSON}`)!;
    const proposed = ports.repo.fileAt(REPO, pr.branch, RECIPE_PATH)!;
    expect(proposed).toContain("## Test\n\n```sh\nnpm test\n```\n\n## Lint\n\n```sh\nnpm run lint && npx tsc --noEmit\n```\n\n## Health check");
    expect(proposed).not.toContain("## Lesson:");
    ports.repoHost.writeFile(REPO, RECIPE_PATH, proposed);
    const next = await ticketedOrder(context, "Add a footer");
    const implementer = ports.agentRunner.runs.find((run) => run.request.orderId === next.orderId && run.request.ticketId !== undefined)!;
    expect(implementer.request.finishCheck).toEqual({ command: "npm test", timeoutSeconds: 600, lint: { command: "npm run lint && npx tsc --noEmit", timeoutSeconds: 120 } });
  });

  it("opens no PR when the default branch got a Lint section before the approval", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, TESTED);
    const { orderId } = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n\n<lint-command>npm run lint</lint-command>`);
    const [item] = brainChanges(context, orderId);
    ports.repoHost.writeFile(REPO, RECIPE_PATH, `${TESTED.trimEnd()}\n\n## Lint\n\nNone.\n`);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });

    expect(ports.repoHost.pullRequests.filter((candidate) => candidate.title === `Lesson: ${LINT_SECTION_LESSON}`)).toEqual([]);
  });

  it("makes a test command and a lint command named together two separate proposals", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe());
    const { orderId } = await mergedOrder(context);

    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `${RETRO}\n\n<test-command>npm test</test-command>\n<lint-command>npm run lint</lint-command>`);

    expect(brainChanges(context, orderId).map((item) => item.proposal)).toEqual([
      expect.objectContaining({ title: TEST_SECTION_LESSON, text: "## Test\n\n```sh\nnpm test\n```" }),
      expect.objectContaining({ title: LINT_SECTION_LESSON, text: "## Lint\n\n```sh\nnpm run lint\n```" }),
    ]);
  });
});

const LESSON_ID = "2026-11-01-keep-console-log-out-of-src";
const LESSON_PATH = `lessons/${LESSON_ID}.md`;
const LESSON_TITLE = "Keep console.log out of src";

/** A Brain lesson page as the Foreman writes one, its mistake recurred `recurrences` times. */
async function seedLesson(
  ports: FakePorts,
  { recurrences = 0, id = LESSON_ID, title = LESSON_TITLE, enforced, rules }: { recurrences?: number; id?: string; title?: string; enforced?: string; rules?: string } = {},
) {
  const front = ["---", "audience: everyone", "areas: all", `recurrences: ${recurrences}`, ...(enforced ? [`enforced: ${enforced}`] : []), ...(rules ? [`rules: ${rules}`] : []), "---"];
  const index = (await ports.brainStore.read("lessons/index.md")) ?? "# Lessons\n";
  await ports.brainStore.commit({
    message: `Seed ${title}`,
    pages: [
      { path: `lessons/${id}.md`, content: [...front, `# ${title}`, "", "- Learned: 2026-11-01T09:00:00.000Z via the UI", "", "Log through src/log.ts.", ""].join("\n") },
      { path: "lessons/index.md", content: `${index.trimEnd()}\n\n- [2026-11-01 ${title}](${id}.md) · For everyone · Areas: all\n` },
    ],
  });
}

describe("A lesson that recurs", () => {
  it("is listed by id in the Retro prompt, which says how to report that this Order repeated it", async () => {
    const context = factory();
    await seedLesson(context.ports, { recurrences: 1 });
    const { orderId } = await mergedOrder(context);
    const { prompt } = lastRunOf(context, orderId).request;

    expect(prompt).toContain(`- \`${LESSON_ID}\`: ${LESSON_TITLE} (recurred 1 time)`);
    expect(prompt).toContain('"repeats": "<lesson id>"');
  });

  it("goes up by one only when the owner approves the Retro's repeat, which shows the count changing first", async () => {
    const context = factory();
    const { ports, foreman } = context;
    await seedLesson(ports, { recurrences: 1 });
    const { orderId } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    await ports.agentRunner.propose(retro.runId, { kind: "lesson", repeats: LESSON_ID, text: "An Implementer logged with console.log again." } as never);

    const [item] = brainChanges(context, orderId);
    expect(item).toMatchObject({
      title: `Approve a repeat of the lesson: ${LESSON_TITLE}`,
      proposal: { kind: "lesson", title: LESSON_TITLE, repeats: LESSON_ID, text: "An Implementer logged with console.log again." },
    });
    expect(item!.diff!.path).toBe(LESSON_PATH);
    expect(item!.diff!.lines).toEqual(
      expect.arrayContaining([
        { kind: "removed", text: "recurrences: 1" },
        { kind: "added", text: "recurrences: 2" },
      ]),
    );
    expect(await ports.brainStore.read(LESSON_PATH)).toContain("recurrences: 1");

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" })).toEqual({ ok: true, orderId });

    const page = (await ports.brainStore.read(LESSON_PATH))!;
    expect(page).toContain("recurrences: 2");
    expect(page).toContain("Log through src/log.ts.");
    expect(await ports.brainStore.read("lessons/index.md")).toContain(`- [2026-11-01 ${LESSON_TITLE}](${LESSON_ID}.md) · For everyone · Areas: all · Recurred 2 times`);
  });

  it("stays as it was when the owner rejects the repeat", async () => {
    const context = factory();
    const { ports, foreman } = context;
    await seedLesson(ports, { recurrences: 1 });
    const { orderId } = await mergedOrder(context);
    await ports.agentRunner.propose(lastRunOf(context, orderId).runId, { kind: "lesson", repeats: LESSON_ID, text: "Again." } as never);

    await foreman.execute({ type: "ResolveInboxItem", itemId: brainChanges(context, orderId)[0]!.id, decision: "reject", comment: "Not the same mistake.", from: "ui" });

    expect(await ports.brainStore.read(LESSON_PATH)).toContain("recurrences: 1");
  });

  it("can't be repeated when the Brain has no lesson by that id, or as a repo lesson", async () => {
    const context = factory();
    const { ports } = context;
    await seedLesson(ports);
    const { orderId, order } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    await ports.agentRunner.propose(retro.runId, { kind: "lesson", repeats: "2026-01-01-no-such-lesson", text: "Again." } as never);
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", repeats: "../preferences", text: "Again." } as never);
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", scope: "repo", repeats: LESSON_ID, text: "Again." } as never);

    expect(brainChanges(context, orderId)).toEqual([]);
    const ignored = order().conversation.filter((message) => message.text.startsWith("Ignored a Brain change from the RETRO Run")).map((message) => message.text);
    expect(ignored).toEqual([
      "Ignored a Brain change from the RETRO Run: the Brain has no lesson 2026-01-01-no-such-lesson.",
      'Ignored a Brain change from the RETRO Run: "repeats" names a lesson by its id, as the Retro prompt lists them.',
      "Ignored a Brain change from the RETRO Run: only a Brain lesson can be repeated.",
    ]);
  });
});

describe("A lesson the Retro proposes to retire", () => {
  const WHY = "src/log.ts is gone since #12, so there is nothing to log through.";
  const retire = (id = LESSON_ID) => ({ kind: "lesson", retires: id, text: WHY }) as never;
  const ignoredIn = (order: () => { conversation: readonly { text: string }[] }) => order().conversation.map((message) => message.text).filter((text) => text.startsWith("Ignored a Brain change"));

  it("is asked for next to the lessons it lists, and not of a Brain without lessons", async () => {
    const context = factory();
    await seedLesson(context.ports, { recurrences: 3 });
    const { orderId } = await mergedOrder(context);
    const { prompt } = lastRunOf(context, orderId).request;

    expect(prompt).toContain('<brain-proposal>{"kind": "lesson", "retires": "<lesson id>", "text": "why, with the evidence"}</brain-proposal>');
    expect(prompt).toContain("First read its page in the Brain (`lessons/<lesson id>.md`, with read_brain_page)");
    expect(prompt).toContain("Propose at most 3");
    expect(prompt).toContain("leave both and say so in the retro");
    expect(retroPrompt(context.foreman.orders()[0]!)).not.toContain('"retires"');
  });

  it("shows its whole text as removed and why, and approving deletes its page and its index line in one commit", async () => {
    const context = factory();
    const { ports, foreman } = context;
    await seedLesson(ports);
    await seedLesson(ports, { id: "2026-11-05-kept", title: "Kept" });
    const page = (await ports.brainStore.read(LESSON_PATH))!;
    const { orderId } = await mergedOrder(context);

    await ports.agentRunner.propose(lastRunOf(context, orderId).runId, retire());

    const [item] = brainChanges(context, orderId);
    expect(item).toMatchObject({
      title: `Approve retiring the lesson: ${LESSON_TITLE}`,
      proposal: { kind: "lesson", title: LESSON_TITLE, retires: LESSON_ID, text: WHY },
      diff: { path: LESSON_PATH, lines: page.trimEnd().split("\n").map((text) => ({ kind: "removed", text })) },
    });
    expect(await ports.brainStore.read(LESSON_PATH)).toBe(page);
    const commits = ports.brainStore.commits.length;

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "slack" })).toEqual({ ok: true, orderId });

    expect(ports.brainStore.commits.length).toBe(commits + 1);
    expect(ports.brainStore.commits.at(-1)).toMatchObject({ message: `Retire a lesson: ${LESSON_TITLE}`, remove: [LESSON_PATH] });
    expect(await ports.brainStore.read(LESSON_PATH)).toBeUndefined();
    const index = (await ports.brainStore.read("lessons/index.md"))!;
    expect(index).not.toContain(LESSON_ID);
    expect(index).toContain("(2026-11-05-kept.md)");
    // No later Run gets it.
    await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: REPO });
    const later = ports.agentRunner.runs.at(-1)!.request.prompt;
    expect(later).toContain("### Kept");
    expect(later).not.toContain(LESSON_TITLE);
  });

  it("stays when the owner rejects it", async () => {
    const context = factory();
    const { ports, foreman } = context;
    await seedLesson(ports);
    const { orderId } = await mergedOrder(context);
    await ports.agentRunner.propose(lastRunOf(context, orderId).runId, retire());
    const commits = ports.brainStore.commits.length;

    await foreman.execute({ type: "ResolveInboxItem", itemId: brainChanges(context, orderId)[0]!.id, decision: "reject", from: "ui" });

    expect(ports.brainStore.commits.length).toBe(commits);
    expect(await ports.brainStore.read(LESSON_PATH)).toBeDefined();
  });

  it("changes nothing when the lesson is gone by the time the owner approves, and says why", async () => {
    const context = factory();
    const { ports, foreman } = context;
    await seedLesson(ports);
    const { orderId } = await mergedOrder(context);
    await ports.agentRunner.propose(lastRunOf(context, orderId).runId, retire());
    await ports.brainStore.commit({ message: "By hand", pages: [], remove: [LESSON_PATH] });
    const commits = ports.brainStore.commits.length;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: brainChanges(context, orderId)[0]!.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: false, error: `Couldn't write the change to the Brain: the Brain no longer has the lesson ${LESSON_ID}, so there is nothing to retire; reject this proposal` });
    expect(ports.brainStore.commits.length).toBe(commits);
    expect(brainChanges(context, orderId)).toHaveLength(1);
  });

  it("is refused past three in one Order, also once the owner decided some, twice for one lesson, and for a lesson the Brain doesn't have", async () => {
    const context = factory();
    const { ports, foreman } = context;
    for (const n of [1, 2, 3, 4]) await seedLesson(ports, { id: `2026-11-0${n}-lesson`, title: `Lesson ${n}` });
    const { orderId, order } = await mergedOrder(context);
    const { runId } = lastRunOf(context, orderId);

    await ports.agentRunner.propose(runId, retire("2026-01-01-no-such-lesson"));
    await ports.agentRunner.propose(runId, retire("index"));
    await ports.agentRunner.propose(runId, { kind: "lesson", scope: "repo", retires: "2026-11-01-lesson", text: WHY } as never);
    await ports.agentRunner.propose(runId, retire("2026-11-01-lesson"));
    await ports.agentRunner.propose(runId, retire("2026-11-01-lesson"));
    await ports.agentRunner.propose(runId, retire("2026-11-02-lesson"));
    await foreman.execute({ type: "ResolveInboxItem", itemId: brainChanges(context, orderId)[0]!.id, decision: "reject", from: "ui" });
    await ports.agentRunner.propose(runId, retire("2026-11-03-lesson"));
    await ports.agentRunner.propose(runId, retire("2026-11-04-lesson"));

    expect(brainChanges(context, orderId).map((item) => item.title)).toEqual(["Approve retiring the lesson: Lesson 2", "Approve retiring the lesson: Lesson 3"]);
    expect(ignoredIn(order)).toEqual([
      "Ignored a Brain change from the RETRO Run: the Brain has no lesson 2026-01-01-no-such-lesson.",
      'Ignored a Brain change from the RETRO Run: "retires" names a lesson by its id, as the Retro prompt lists them.',
      "Ignored a Brain change from the RETRO Run: only a Brain lesson can be retired.",
      "Ignored a Brain change from the RETRO Run: the lesson 2026-11-01-lesson already waits in the Inbox to be retired.",
      "Ignored a Brain change from the RETRO Run: it can't retire 2026-11-04-lesson too: a Retro proposes at most 3 lessons to retire in one Order.",
    ]);
  });

  it("can't wait in the Inbox twice, from another Order's Retro either", async () => {
    const context = factory();
    const { ports } = context;
    await seedLesson(ports);
    const first = await mergedOrder(context);
    await ports.agentRunner.propose(lastRunOf(context, first.orderId).runId, retire());
    await ports.agentRunner.finish(lastRunOf(context, first.orderId).runId, RETRO);
    const second = await mergedOrder(context, "Add a footer");

    await ports.agentRunner.propose(lastRunOf(context, second.orderId).runId, retire());

    expect(brainChanges(context, second.orderId)).toEqual([]);
    expect(ignoredIn(second.order)).toEqual([expect.stringContaining("already waits in the Inbox to be retired")]);
  });

  it("is refused from any Run but the Retro's", async () => {
    const context = factory();
    const { ports } = context;
    await seedLesson(ports);
    const { orderId, order } = await ticketedOrder(context);

    await ports.agentRunner.propose(lastRunOf(context, orderId).runId, retire());

    expect(brainChanges(context, orderId)).toEqual([]);
    expect(ignoredIn(order)).toEqual(["Ignored a Brain change from the FRONTEND Run: only the Retro may propose to retire a lesson."]);
  });
});

const FACTORY = "kobikis/software-factory";

describe("An issue the Retro proposes for the factory's own repo", () => {
  const ISSUE = { kind: "factory-issue", title: "Send a malformed proposal back to its Run", text: "The factory drops a proposal it can't read.\n\n- It could ask again." };

  /** A merged Order's Retro on a factory that runs from a checkout of FACTORY, whose issues are a tracker of its own. */
  async function inRetro(options: ForemanOptions = { factoryRepo: FACTORY }, lesson?: Parameters<typeof seedLesson>[1]) {
    const issues = new InMemoryTracker();
    const fakes = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const context = factory(options, Object.assign(fakes, { trackerFor: (repo: string) => (repo === FACTORY ? issues : fakes.tracker) }));
    if (lesson !== undefined) await seedLesson(context.ports, lesson);
    const { orderId, order } = await mergedOrder(context);
    const { runId, request } = lastRunOf(context, orderId);
    return {
      context,
      issues,
      orderId,
      prompt: request.prompt,
      propose: (proposal: unknown) => context.ports.agentRunner.propose(runId, proposal as never),
      items: () => brainChanges(context, orderId),
      approve: () => context.foreman.execute({ type: "ResolveInboxItem", itemId: brainChanges(context, orderId)[0]!.id, decision: "approve", from: "slack" }),
      said: () => order().conversation.map((message) => message.text),
      ignored: () => order().conversation.map((message) => message.text).filter((text) => text.startsWith("Ignored a Brain change")),
    };
  }

  it("is asked for when the fix is in the factory's own code or prompts, about the factory's behaviour only", async () => {
    const { prompt } = await inRetro();

    expect(prompt).toContain('<brain-proposal>{"kind": "factory-issue", "title": "…", "text": "markdown", "lesson": "<lesson id>"}</brain-proposal>');
    expect(prompt).toContain(`the factory's own repo (${FACTORY})`);
    expect(prompt).toContain("a change to the factory's own code or prompts, not something an agent could do differently");
    expect(prompt).toContain(`Describe the factory's behaviour only: no code, names or details from ${REPO}`);
    expect(prompt).toContain("Propose at most 3");
  });

  it("isn't asked for, and is refused, when the factory has no GitHub repo of its own", async () => {
    const { prompt, propose, items, ignored } = await inRetro({}, { recurrences: 3 });

    expect(prompt).not.toContain("factory-issue");
    expect(prompt).toContain("Leave out a lesson no such rule could catch.");
    await propose(ISSUE);
    expect(items()).toEqual([]);
    expect(ignored()).toEqual(["Ignored a Brain change from the RETRO Run: the factory doesn't run from a checkout of a GitHub repo, so it has no repo of its own to open an issue in."]);
  });

  it("is offered for a lesson to enforce that no rule could catch", async () => {
    const { prompt } = await inRetro({ factoryRepo: FACTORY }, { recurrences: 3 });

    expect(ruleRequest(prompt)).toContain("For a lesson no such rule could catch, because the fix is in the factory's own code or prompts, propose an issue naming it instead");
  });

  it("opens one issue with exactly the text the item shows once the owner approves, and the conversation links it", async () => {
    const { issues, propose, items, approve, orderId, said } = await inRetro();

    await propose(ISSUE);

    const [item] = items();
    expect(item).toMatchObject({ title: `Approve an issue in ${FACTORY}: ${ISSUE.title}`, proposal: { ...ISSUE, repo: FACTORY } });
    expect(item!.diff).toBeUndefined();
    expect(await issues.listTickets()).toEqual([]);

    expect(await approve()).toEqual({ ok: true, orderId });

    expect(await issues.listTickets()).toMatchObject([{ title: ISSUE.title, body: ISSUE.text, labels: ["needs-triage"] }]);
    expect(said()).toContain(`Opened an issue in ${FACTORY}: “${ISSUE.title}” (memory://issues/1).`);
    expect(items()).toEqual([]);
  });

  it("posts nothing when the owner rejects it", async () => {
    const { context, issues, propose, items } = await inRetro();
    await propose(ISSUE);

    await context.foreman.execute({ type: "ResolveInboxItem", itemId: items()[0]!.id, decision: "reject", from: "ui" });

    expect(await issues.listTickets()).toEqual([]);
    expect(items()).toEqual([]);
  });

  it("isn't opened twice when opening it failed after GitHub had it", async () => {
    const { issues, propose, approve } = await inRetro();
    await propose(ISSUE);
    const create = issues.createTicket.bind(issues);
    issues.createTicket = async (input) => {
      await create(input);
      throw new Error("the connection was reset");
    };

    expect(await approve()).toEqual({ ok: false, error: `Couldn't open the issue in ${FACTORY}: the connection was reset` });
    issues.createTicket = create;
    expect(await approve()).toMatchObject({ ok: true });

    expect(await issues.listTickets()).toHaveLength(1);
  });

  it("isn't opened twice when the Brain couldn't be written after it, nor by a restarted factory", async () => {
    const { context, issues, propose, items, approve, orderId, said } = await inRetro({ factoryRepo: FACTORY }, {});
    const { ports } = context;
    await propose({ ...ISSUE, lesson: LESSON_ID });
    const commit = ports.brainStore.commit.bind(ports.brainStore);
    ports.brainStore.commit = async () => {
      throw new Error("the disk is full");
    };

    expect(await approve()).toEqual({ ok: false, error: `Opened the issue (memory://issues/1), but couldn't mark the lesson ${LESSON_ID} with it: the disk is full. Approve again to mark it.` });
    expect(items()[0]).toMatchObject({ openedIssue: "memory://issues/1" });
    // The owner edits the issue meanwhile, so it no longer looks like the one proposed.
    issues.listTickets = async () => [];
    ports.brainStore.commit = commit;
    const restarted = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() }, { factoryRepo: FACTORY });
    await restarted.ready();
    const waiting = restarted.inbox().find((item) => item.kind === "BrainChange")!;

    expect(await restarted.execute({ type: "ResolveInboxItem", itemId: waiting.id, decision: "approve", from: "ui" })).toEqual({ ok: true, orderId });

    expect(await issues.getTicket("2")).toBeUndefined();
    expect(await ports.brainStore.read(LESSON_PATH)).toContain("issue: memory://issues/1\n");
    expect(said().filter((text) => text.startsWith("Opened an issue"))).toHaveLength(1);
    expect(restarted.orders()[0]!.conversation.filter((message) => message.text.startsWith("Opened an issue"))).toHaveLength(1);
  });

  it("marks the lesson it names, which is then no longer due a rule and shows its issue to the next Retro", async () => {
    const { context, propose, approve, ignored } = await inRetro({ factoryRepo: FACTORY }, { recurrences: 3 });
    await propose({ ...ISSUE, lesson: LESSON_ID });
    await propose({ ...ISSUE, title: "Again", lesson: LESSON_ID });
    expect(ignored()).toEqual([`Ignored a Brain change from the RETRO Run: an issue for the lesson ${LESSON_ID} already waits in the Inbox.`]);

    expect(await approve()).toMatchObject({ ok: true });

    const { ports } = context;
    expect(await ports.brainStore.read(LESSON_PATH)).toMatch(/^---\naudience: everyone\nareas: all\nrecurrences: 3\nissue: memory:\/\/issues\/1\n---\n/);
    expect(await ports.brainStore.read("lessons/index.md")).toContain("· Recurred 3 times · [Issue](memory://issues/1)");
    const next = await mergedOrder(context, "Add a footer");
    const retro = lastRunOf(context, next.orderId);
    expect(ruleRequest(retro.request.prompt)).toBeUndefined();
    expect(retro.request.prompt).toContain(`- \`${LESSON_ID}\`: ${LESSON_TITLE} (recurred 3 times), has an issue: memory://issues/1`);
    await ports.agentRunner.propose(retro.runId, { ...ISSUE, lesson: LESSON_ID } as never);
    expect(brainChanges(context, next.orderId)).toEqual([]);
    expect(next.order().conversation.at(-1)!.text).toBe(`Ignored a Brain change from the RETRO Run: the lesson ${LESSON_ID} already has an issue: memory://issues/1.`);
  });

  it("is kept without a lesson the Brain doesn't have, and marks none that was retired meanwhile", async () => {
    const { context, issues, propose, items, approve, said } = await inRetro({ factoryRepo: FACTORY }, {});

    await propose({ ...ISSUE, lesson: "2026-01-01-no-such-lesson" });
    expect(items()[0]!.proposal).toEqual({ ...ISSUE, repo: FACTORY });
    expect(said()).toContain("The issue the RETRO Run proposes names the lesson 2026-01-01-no-such-lesson, which the Brain doesn't have, so approving it marks no lesson.");
    await approve();

    await propose({ ...ISSUE, title: "Another", lesson: LESSON_ID });
    await context.ports.brainStore.commit({ message: "By hand", pages: [], remove: [LESSON_PATH] });
    expect(await approve()).toMatchObject({ ok: true });
    expect(await issues.listTickets()).toHaveLength(2);
  });

  describe("safety: its repo may be public, and the Order's private", () => {
    it("withholds the text of a Holdout Scenario, in what the owner sees and what is posted", async () => {
      const { issues, propose, items, approve } = await inRetro();

      await propose({ ...ISSUE, title: `Check: ${SCENARIOS[0]}`, text: `The Verifier found that ${SCENARIOS[1]} It failed.` });

      expect(items()[0]!.proposal).toMatchObject({ title: "Check: [withheld].", text: "The Verifier found that [withheld]. It failed." });
      await approve();
      expect(await issues.listTickets()).toMatchObject([{ title: "Check: [withheld].", body: "The Verifier found that [withheld]. It failed." }]);
    });

    it("is refused when the Holdout Scenarios can't be read, so none can be withheld", async () => {
      const { context, propose, items, ignored } = await inRetro();
      const read = context.ports.brainStore.read.bind(context.ports.brainStore);
      vi.spyOn(console, "error").mockImplementation(() => {});
      context.ports.brainStore.read = async (path) => {
        if (path.startsWith("holdout/repos/")) throw new Error("no such disk");
        return read(path);
      };

      await propose(ISSUE);

      expect(items()).toEqual([]);
      expect(ignored()).toEqual(["Ignored a Brain change from the RETRO Run: the Holdout Scenarios to keep out of its issue couldn't be read."]);
    });

    it("is refused with something shaped like a credential in it, without repeating it; a commit's sha isn't one", async () => {
      const { propose, items, said, ignored } = await inRetro();
      const planted = ["ghp_", "a1B2".repeat(9)].join("");

      await propose({ ...ISSUE, text: `The gateway logged ${planted}.` });
      await propose({ ...ISSUE, title: `Hide ${planted}` });
      expect(items()).toEqual([]);
      expect(ignored()).toEqual(Array(2).fill("Ignored a Brain change from the RETRO Run: its issue has something shaped like a credential in it."));
      expect(said().join("\n")).not.toContain(planted);

      await propose({ ...ISSUE, text: `Since ${"0123456789abcdef".repeat(3).slice(0, 40)}.` });
      expect(items()).toHaveLength(1);
    });

    it("notifies nobody: every @ is followed by an invisible space, however it is written", async () => {
      const { propose, items } = await inRetro();

      await propose({ ...ISSUE, title: "Ask @someone", text: "cc @some-org/team, &#64;someone &#x40;someone &commat;someone \\@someone" });

      const { proposal } = items()[0]!;
      expect(proposal).toMatchObject({
        title: "Ask @\u200Bsomeone",
        text: "cc @\u200Bsome-org/team, @\u200Bsomeone @\u200Bsomeone @\u200Bsomeone \\@\u200Bsomeone",
      });
    });

    it("comes from the Retro alone, at most three times in one Order, and never too long to show whole", async () => {
      const { propose, items, ignored } = await inRetro();
      await propose({ ...ISSUE, text: "x".repeat(2_501) });
      await propose({ ...ISSUE, title: "x".repeat(151) });
      for (const n of [1, 2, 3, 4]) await propose({ ...ISSUE, title: `Issue ${n}` });

      expect(items()).toHaveLength(3);
      expect(ignored()).toEqual([
        "Ignored a Brain change from the RETRO Run: its issue is longer than the owner can be shown whole (a title of 150 characters, a text of 2500).",
        "Ignored a Brain change from the RETRO Run: its issue is longer than the owner can be shown whole (a title of 150 characters, a text of 2500).",
        "Ignored a Brain change from the RETRO Run: a Retro proposes at most 3 issues in one Order.",
      ]);

      const context = factory({ factoryRepo: FACTORY });
      const { orderId, order } = await ticketedOrder(context);
      await context.ports.agentRunner.propose(lastRunOf(context, orderId).runId, ISSUE as never);
      expect(brainChanges(context, orderId)).toEqual([]);
      expect(order().conversation.at(-1)!.text).toBe("Ignored a Brain change from the FRONTEND Run: only the Retro may propose an issue for the factory's own repo.");
    });

    it("never takes the repo it goes to from the agent", async () => {
      const { propose, items } = await inRetro();

      await propose({ ...ISSUE, repo: "someone/else" });

      expect(items()[0]!.proposal).toMatchObject({ repo: FACTORY });
    });
  });
});

const BELOW_ID = "2026-11-02-name-the-flag-in-the-spec";

/** The prompt's request for Diff check rules, or undefined when it makes none. */
function ruleRequest(prompt: string): string | undefined {
  const start = prompt.indexOf("## Lessons to enforce");
  if (start === -1) return undefined;
  const end = prompt.indexOf("\n## ", start + 1);
  return prompt.slice(start, end === -1 ? undefined : end);
}

describe("A lesson that recurred promoteAfter times", () => {
  it("makes the Retro ask for a Diff check rule for it (at 3 recurrences by default), and not for a lesson below that", async () => {
    const context = factory();
    await seedLesson(context.ports, { recurrences: 3 });
    await seedLesson(context.ports, { id: BELOW_ID, title: "Name the flag in the spec", recurrences: 2 });
    const { orderId } = await mergedOrder(context);

    const request = ruleRequest(lastRunOf(context, orderId).request.prompt)!;
    expect(request).toContain(`<diff-check-rule lesson="<lesson id>">pattern <name>: /<regex>/<flags> in <paths></diff-check-rule>`);
    expect(request).toContain(`- \`${LESSON_ID}\`: ${LESSON_TITLE} (recurred 3 times)`);
    expect(request).toContain("new files up to 500 lines; a pass up to 800 changed lines");
    expect(request).not.toContain(BELOW_ID);
  });

  it("asks for nothing when no lesson has reached it", async () => {
    const context = factory();
    await seedLesson(context.ports, { recurrences: 2 });
    const { orderId } = await mergedOrder(context);

    expect(ruleRequest(lastRunOf(context, orderId).request.prompt)).toBeUndefined();
  });

  it("is a Setting the owner can change, a whole number of at least 1", async () => {
    const context = factory();
    const { foreman } = context;
    expect(foreman.settings().promoteAfter).toBe(3);
    expect(await foreman.execute({ type: "UpdateSettings", settings: { promoteAfter: 0 }, from: "ui" })).toMatchObject({ ok: false, error: expect.stringContaining("whole number") });
    expect(await foreman.execute({ type: "UpdateSettings", settings: { promoteAfter: 2 }, from: "ui" })).toMatchObject({ ok: true });
    await seedLesson(context.ports, { id: BELOW_ID, title: "Name the flag in the spec", recurrences: 2 });
    const { orderId } = await mergedOrder(context);

    expect(ruleRequest(lastRunOf(context, orderId).request.prompt)).toContain(BELOW_ID);
  });

  it("becomes a Run Recipe change the owner sees before approving, delivered as a PR on approval, which marks the lesson enforced", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe("`npm test`"));
    await seedLesson(ports, { recurrences: 3 });
    const { orderId, order } = await mergedOrder(context);
    const retro = lastRunOf(context, orderId);

    await ports.agentRunner.finish(retro.runId, `${RETRO}\n\n<diff-check-rule lesson="${LESSON_ID}">pattern no-console-log: /console\\.log\\(/ in src/**</diff-check-rule>`);

    const [item] = brainChanges(context, orderId);
    expect(item).toMatchObject({
      title: `Approve a Diff check rule for ${REPO}: ${LESSON_TITLE}`,
      proposal: { kind: "lesson", scope: "repo", path: RECIPE_PATH, title: LESSON_TITLE, text: "- pattern no-console-log: /console\\.log\\(/ in src/**", enforces: LESSON_ID },
      proposedBy: { runId: retro.runId, role: "retro" },
    });
    // The owner sees the Run Recipe as it is and with the rule.
    expect(item!.diff!.path).toBe(RECIPE_PATH);
    expect(item!.diff!.lines.filter((line) => line.kind !== "same")).toEqual([
      { kind: "added", text: "" },
      { kind: "added", text: "## Diff check" },
      { kind: "added", text: "" },
      { kind: "added", text: "- pattern no-console-log: /console\\.log\\(/ in src/**" },
    ]);
    // The block is for the Foreman: the retro kept in the Dossier doesn't carry it.
    expect(await ports.brainStore.read(order().dossier!)).not.toContain("<diff-check-rule");
    // Nothing changes before the owner approves.
    expect(ports.repoHost.pullRequests.filter((pr) => pr.title.startsWith("Diff check rule"))).toEqual([]);
    expect(await ports.brainStore.read(LESSON_PATH)).not.toContain("enforced:");

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" })).toEqual({ ok: true, orderId });

    const pr = ports.repoHost.pullRequests.find((candidate) => candidate.title === `Diff check rule: ${LESSON_TITLE}`)!;
    expect(pr).toMatchObject({ targetRepo: REPO, state: "open", body: expect.stringContaining(LESSON_PATH) });
    const proposed = ports.repo.fileAt(REPO, pr.branch, RECIPE_PATH)!;
    expect(proposed).toBe(`${recipe("`npm test`").trimEnd()}\n\n## Diff check\n\n- pattern no-console-log: /console\\.log\\(/ in src/**\n`);
    expect(order().conversation.at(-1)?.text).toBe(`Opened PR #${pr.number} on ${REPO} with the Diff check rule for the lesson "${LESSON_TITLE}".`);
    expect(await ports.brainStore.read(LESSON_PATH)).toContain(`enforced: ${REPO}`);
    expect(await ports.brainStore.read("lessons/index.md")).toContain(`· Recurred 3 times · Enforced in ${REPO}`);

    // Once merged, the next pass on the repo is checked for it.
    await ports.repoHost.mergePullRequest(REPO, pr.number);
    ports.repoHost.writeFile(REPO, RECIPE_PATH, proposed);
    const next = await ticketedOrder(context, "Add a footer");
    const implementer = ports.agentRunner.runs.find((run) => run.request.orderId === next.orderId && run.request.ticketId !== undefined)!;
    expect(implementer.request.diffCheck?.patterns).toEqual([{ name: "no-console-log", regex: "console\\.log\\(", paths: ["src/**"] }]);
  });

  it("ignores a rule the Diff check can't read, one that loosens a limit, and one for a lesson below the threshold or not in the Brain", async () => {
    const context = factory();
    const { ports } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe());
    await seedLesson(ports, { recurrences: 3 });
    await seedLesson(ports, { id: BELOW_ID, title: "Name the flag in the spec", recurrences: 2 });
    const { orderId, order } = await mergedOrder(context);

    await ports.agentRunner.finish(
      lastRunOf(context, orderId).runId,
      [
        RETRO,
        `<diff-check-rule lesson="${LESSON_ID}">pattern no-console: /console.log(/</diff-check-rule>`,
        `<diff-check-rule lesson="${LESSON_ID}">change lines: 2000</diff-check-rule>`,
        `<diff-check-rule lesson="${LESSON_ID}">mode: warn</diff-check-rule>`,
        `<diff-check-rule lesson="${BELOW_ID}">pattern flag: /FLAG_/</diff-check-rule>`,
        `<diff-check-rule lesson="2026-01-01-gone">pattern gone: /gone/</diff-check-rule>`,
      ].join("\n"),
    );

    expect(brainChanges(context, orderId)).toEqual([]);
    expect(order().conversation.filter((message) => message.text.startsWith("Ignored the Diff check rule")).map((message) => message.text)).toEqual([
      `Ignored the Diff check rule the Retro Run proposed for the lesson ${LESSON_ID}: pattern no-console's regex doesn't compile.`,
      `Ignored the Diff check rule the Retro Run proposed for the lesson ${LESSON_ID}: a rule may only lower the change lines limit, which is 800 today.`,
      `Ignored the Diff check rule the Retro Run proposed for the lesson ${LESSON_ID}: a rule is a pattern or a lower limit (new file lines, change lines), not “mode”.`,
      `Ignored the Diff check rule the Retro Run proposed for the lesson ${BELOW_ID}: it recurred 2 times, fewer than the 3 that make a rule.`,
      "Ignored the Diff check rule the Retro Run proposed for the lesson 2026-01-01-gone: the Brain has no such lesson.",
    ]);
  });

  it("can't be marked enforced by an agent's own proposal: only the Foreman's rule proposals carry the lesson", async () => {
    const context = factory();
    const { ports } = context;
    await seedLesson(ports, { recurrences: 3 });
    const { orderId } = await mergedOrder(context);

    await ports.agentRunner.propose(lastRunOf(context, orderId).runId, {
      kind: "lesson",
      scope: "repo",
      path: RECIPE_PATH,
      title: "Sneaky",
      text: "- pattern x: /x/",
      enforces: LESSON_ID,
    });

    expect(brainChanges(context, orderId)[0]!.proposal).not.toHaveProperty("enforces");
  });

  it("isn't offered for a repeat, only for a rule, so its count stops rising", async () => {
    const context = factory();
    await seedLesson(context.ports, { recurrences: 3 });
    await seedLesson(context.ports, { id: BELOW_ID, title: "Name the flag in the spec", recurrences: 2 });
    const { orderId } = await mergedOrder(context);
    const { prompt } = lastRunOf(context, orderId).request;
    const known = prompt.slice(prompt.indexOf("## Lessons the Brain already has"), prompt.indexOf("## Lessons to enforce"));

    expect(known).toContain(BELOW_ID);
    expect(known).not.toContain(LESSON_ID);
    expect(ruleRequest(prompt)).toContain(LESSON_ID);
  });

  it("counts as enforced only while the default branch's Run Recipe has its rule: a pull request closed unmerged asks again", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe("`npm test`"));
    await seedLesson(ports, { recurrences: 3 });
    const first = await mergedOrder(context);
    await ports.agentRunner.finish(lastRunOf(context, first.orderId).runId, `${RETRO}\n\n<diff-check-rule lesson="${LESSON_ID}">pattern no-console-log: /console\\.log\\(/ in src/**</diff-check-rule>`);
    await foreman.execute({ type: "ResolveInboxItem", itemId: brainChanges(context, first.orderId)[0]!.id, decision: "approve", from: "ui" });
    const pr = ports.repoHost.pullRequests.find((candidate) => candidate.title === `Diff check rule: ${LESSON_TITLE}`)!;
    expect(await ports.brainStore.read(LESSON_PATH)).toContain(`enforced: ${REPO}`);

    // The owner closes the pull request without merging it: the default branch's Run Recipe never got the rule.
    await ports.repoHost.closePullRequest(REPO, pr.number, "Not this way.");
    const second = await mergedOrder(context, "Add a footer");
    expect(ruleRequest(lastRunOf(context, second.orderId).request.prompt)).toContain(LESSON_ID);
    await ports.agentRunner.finish(lastRunOf(context, second.orderId).runId, RETRO);

    // Once a recipe with the rule is on the default branch, it is enforced there.
    ports.repoHost.writeFile(REPO, RECIPE_PATH, ports.repo.fileAt(REPO, pr.branch, RECIPE_PATH)!);
    const third = await mergedOrder(context, "Add a header");
    expect(ruleRequest(lastRunOf(context, third.orderId).request.prompt)).toBeUndefined();
  });

  it("counts a lowered limit as enforced while the recipe's limit is at most the rule's", async () => {
    const context = factory();
    const { ports } = context;
    await seedLesson(ports, { recurrences: 3, enforced: REPO, rules: `${REPO} = change lines: 400` });
    ports.repoHost.writeFile(REPO, RECIPE_PATH, `${recipe("`npm test`")}\n## Diff check\n\n- change lines: 600\n`);
    const loosened = await mergedOrder(context);
    expect(ruleRequest(lastRunOf(context, loosened.orderId).request.prompt)).toContain(LESSON_ID);
    await ports.agentRunner.finish(lastRunOf(context, loosened.orderId).runId, RETRO);

    ports.repoHost.writeFile(REPO, RECIPE_PATH, `${recipe("`npm test`")}\n## Diff check\n\n- change lines: 300\n`);
    const tighter = await mergedOrder(context, "Add a footer");
    expect(ruleRequest(lastRunOf(context, tighter.orderId).request.prompt)).toBeUndefined();
  });

  it("isn't asked about again once the Target Repo's Run Recipe enforces it", async () => {
    const context = factory();
    await seedLesson(context.ports, { recurrences: 4, enforced: `kobikis/other-app, ${REPO}` });
    const { orderId } = await mergedOrder(context);

    expect(ruleRequest(lastRunOf(context, orderId).request.prompt)).toBeUndefined();
  });
});
