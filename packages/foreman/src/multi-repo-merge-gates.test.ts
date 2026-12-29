import { describe, expect, it } from "vitest";
import { createForeman, DEFAULT_RECONCILE_EVERY_MS, type InboxItem } from "./index.ts";
import { cannedVerdict, createFakePorts, FakeClock, InMemoryEventLog, InMemoryTracker } from "./fakes/index.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const DOCS = "kobikis/turncall-docs";
/** The owner's repos folder, and two Local repos in it. */
const ROOT = "/Users/owner/repos";
const LOCAL_API = "local/api";
const LOCAL_WEB = "local/web";
const SCENARIOS = [
  "Clicking Export downloads a CSV of every order.",
  "The CSV has one row per order, with its date and total.",
  "With no orders, Export downloads a CSV with only its header row.",
];

type MergeGateItem = Extract<InboxItem, { kind: "MergeGate" }>;

/** What a Ticketing Run ends with: Tickets as a JSON block, blockers first. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

const EXPORT_TICKETS = [
  { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
  { key: "W1", repo: WEB, title: "Export button", body: "A button that calls /export.", roles: ["frontend"], risk: "low", blockedBy: ["A1"] },
];

/**
 * A multi-repo Order (api first, then web, unless `targetRepos` says
 * otherwise) cut into `tickets`, each repo with a tracker of its own.
 */
async function multiRepoOrder(tickets: unknown = EXPORT_TICKETS, targetRepos: readonly string[] = [API, WEB]) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z"), localReposRoot: ROOT });
  ports.localRepos.add(`${ROOT}/api`, LOCAL_API);
  ports.localRepos.add(`${ROOT}/web`, LOCAL_WEB);
  const trackers = new Map<string, InMemoryTracker>();
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor });
  const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  const latestRun = () => ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
  await ports.agentRunner.finish(latestRun().runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish(latestRun().runId, "# Export orders as CSV\n\nAn export endpoint in the api, and a button in web that calls it.");
  const specGate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(latestRun().runId, ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;

  /** Builds every Running Ticket, each landing one file in its own repo, until none is left Running. */
  async function buildAll() {
    for (;;) {
      const running = order().tickets.filter((candidate) => candidate.state === "Running");
      if (running.length === 0) return;
      for (const work of running) {
        const branch = `factory/work-${work.title.replaceAll(" ", "-")}-${order().runs.length}`;
        const sha = await ports.repo.commit(work.targetRepo, branch, work.title, { [`src/${work.title.replaceAll(" ", "-")}.ts`]: "done\n" }, order().integrationBranch);
        await ports.agentRunner.finishReviewed(work.runId!, `Built ${work.title}.`, { branch, commits: [sha] });
      }
    }
  }

  /** The Verifier passes every Holdout Scenario. */
  async function passVerifying() {
    const run = latestRun();
    expect(run.request.role).toBe("verifier");
    await ports.agentRunner.finish(run.runId, cannedVerdict(run.request.prompt));
  }

  /** The open merge Gate of `repo`. */
  const gateOf = (repo: string) =>
    foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId && item.targetRepo === repo);
  const repoGate = (repo: string) => order().mergeGates?.find((gate) => gate.targetRepo === repo);
  const pullRequest = (repo: string) => ports.repoHost.pullRequests.find((pr) => pr.targetRepo === repo);
  const approve = (item: InboxItem | undefined) => foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });
  const texts = () => order().conversation.map((message) => message.text);

  /** Kills the factory and starts it again on the same trackers, repos and checkpoint, with a fresh clock. */
  async function restart() {
    ports.agentRunner.restart();
    const clock = new FakeClock(ports.clock.now());
    const restarted = createForeman({ ...ports, clock, eventLog: new InMemoryEventLog(), trackerFor });
    await restarted.ready();
    return { foreman: restarted, clock };
  }

  return { ports, foreman, orderId, order, ticket, buildAll, passVerifying, gateOf, repoGate, pullRequest, approve, texts, latestRun, restart };
}

/** A multi-repo Order with its Tickets built and Verifying passed: at its merge Gates. */
async function atMergeGates(tickets: unknown = EXPORT_TICKETS, targetRepos: readonly string[] = [API, WEB], setUp?: (ports: ReturnType<typeof createFakePorts>) => void) {
  const context = await multiRepoOrder(tickets, targetRepos);
  setUp?.(context.ports);
  await context.buildAll();
  await context.passVerifying();
  return context;
}

describe("a multi-repo Order's merge Gates", () => {
  it("open the Gate of the repo others depend on first; the dependent's Gate waits and says what for", async () => {
    const { order, gateOf, repoGate, pullRequest, texts } = await atMergeGates();

    expect(order().phase).toBe("MergeGate");
    expect(pullRequest(API)).toMatchObject({ state: "open", branch: order().integrationBranch });
    expect(pullRequest(WEB)).toBeUndefined();
    const api = gateOf(API)!;
    expect(api).toMatchObject({ targetRepo: API, title: `Merge Export orders as CSV into ${API}` });
    expect(gateOf(WEB)).toBeUndefined();
    expect(repoGate(API)).toMatchObject({ state: "open", mergeGate: { checking: false } });
    expect(repoGate(WEB)).toEqual({ targetRepo: WEB, state: "waiting", waitsFor: [API] });
    expect(texts()).toContain(`${WEB}'s merge Gate waits for ${API}'s merge and its Checks.`);
    // A one-repo Order's single Gate field isn't used for a multi-repo Order.
    expect(order().mergeGate).toBeUndefined();
  });
});

describe("a repo's own 'Look here first'", () => {
  it("holds only that repo's Tickets, by their numbers there", async () => {
    const { ports, order, buildAll, passVerifying, gateOf, pullRequest, approve } = await multiRepoOrder();
    const run = ports.agentRunner;
    const finishReviewed = run.finishReviewed.bind(run);
    // Every Implementer names a choice.
    run.finishReviewed = (runId, summary, work) => finishReviewed(runId, `${summary}\n\n\`\`\`choices\nCalled it ${summary}\n\`\`\``, work);
    await buildAll();
    await passVerifying();
    await approve(gateOf(API));

    for (const repo of [API, WEB]) {
      const own = order().tickets.filter((ticket) => ticket.targetRepo === repo);
      const choices = gateOf(repo) === undefined ? undefined : gateOf(repo)!.lookHereFirst!.find(({ kind }) => kind === "choices")!.lines;
      const top = pullRequest(repo)!.body.split("Export orders as CSV\n")[0]!;
      for (const ticket of order().tickets) expect(top.includes(`${ticket.title}: Called it`)).toBe(own.includes(ticket));
      if (choices) expect(choices).toHaveLength(own.length);
      expect(top).not.toContain(`${repo}#`);
    }
  });
});

describe("a repo's merge", () => {
  it("opens the dependent repo's Gate only once the earlier repo merged and its Checks on main passed", async () => {
    const { ports, order, gateOf, repoGate, pullRequest, approve, texts } = await atMergeGates(EXPORT_TICKETS, [API, WEB], (fake) => {
      fake.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "pending" }]);
    });

    await approve(gateOf(API));

    expect(pullRequest(API)?.state).toBe("merged");
    expect(order().phase).toBe("MergeGate");
    expect(repoGate(API)).toMatchObject({ state: "merged", afterMerge: { state: "checking", checks: [{ name: "publish image", state: "pending" }] } });
    expect(texts()).toContain(`${API}: PR #1 is merged into main.`);
    expect(pullRequest(WEB)).toBeUndefined();
    expect(gateOf(WEB)).toBeUndefined();

    await ports.clock.advance(30_000);
    expect(gateOf(WEB)).toBeUndefined();

    ports.repoHost.setPostMergeChecks(API, "1", [{ name: "publish image", state: "passed" }]);
    await ports.clock.advance(30_000);

    expect(repoGate(API)).toMatchObject({ state: "merged", afterMerge: { state: "passed" } });
    expect(texts()).toContain(`${API}'s Checks on main after its merge pass: 1 of 1 Checks pass.`);
    expect(pullRequest(WEB)).toMatchObject({ state: "open" });
    expect(gateOf(WEB)).toMatchObject({ targetRepo: WEB });
    expect(repoGate(WEB)).toMatchObject({ state: "open" });
  });

  it("whose Checks on main fail puts an Inbox item in front of the owner and keeps the dependent's Gate closed", async () => {
    const { foreman, ports, orderId, order, gateOf, repoGate, pullRequest, approve } = await atMergeGates(EXPORT_TICKETS, [API, WEB], (fake) => {
      fake.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "failed", url: "https://ci/publish" }]);
    });

    await approve(gateOf(API));

    const item = foreman.inbox().find((candidate) => candidate.kind === "PostMergeChecks" && candidate.orderId === orderId);
    expect(item).toMatchObject({
      kind: "PostMergeChecks",
      targetRepo: API,
      checks: [{ name: "publish image", state: "failed", url: "https://ci/publish" }],
      waiting: [WEB],
    });
    expect(repoGate(API)).toMatchObject({ state: "merged", afterMerge: { state: "failed" } });
    expect(repoGate(WEB)).toMatchObject({ state: "waiting", waitsFor: [API] });
    await ports.clock.advance(60 * 60_000);
    expect(pullRequest(WEB)).toBeUndefined();

    // The owner fixed it forward and goes on: web's Gate opens.
    await approve(item);
    expect(repoGate(API)?.afterMerge?.state).toBe("overridden");
    expect(gateOf(WEB)).toBeDefined();
    expect(order().phase).toBe("MergeGate");
  });

  it("whose Checks on main fail lets the owner stop the Order, keeping what merged", async () => {
    const { foreman, orderId, order, gateOf, pullRequest } = await atMergeGates(EXPORT_TICKETS, [API, WEB], (fake) => {
      fake.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "failed" }]);
    });
    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(API)!.id, decision: "approve", from: "ui" });
    const item = foreman.inbox().find((candidate) => candidate.kind === "PostMergeChecks" && candidate.orderId === orderId)!;

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "ui" });

    expect(order().phase).toBe("Abandoned");
    expect(pullRequest(API)?.state).toBe("merged");
  });
});

describe("a repo's merge Gate whose PR fell behind main", () => {
  it("names the repo when it brings the PR up to date, and merges it once its Checks pass", async () => {
    const { ports, gateOf, repoGate, pullRequest, approve, texts } = await atMergeGates();
    ports.repoHost.fallBehind(API, "1");

    await approve(gateOf(API));

    expect(texts()).toContain(`${API}: PR #1 was behind main, so the factory brought it up to date with main; it merges once its Checks pass.`);
    expect(pullRequest(API)?.state).toBe("open");
    await ports.clock.advance(30_000);

    expect(pullRequest(API)?.state).toBe("merged");
    expect(repoGate(API)?.state).toBe("merged");
    expect(texts()).toContain(`${API}: PR #1 is merged into main.`);
  });
});

describe("merge Gates of repos with no blocker between them", () => {
  it("open independently, and the Order reaches its Retro only once both merged", async () => {
    const { order, gateOf, repoGate, approve, texts } = await atMergeGates([
      { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
      { key: "W1", repo: WEB, title: "Export button", body: "A button.", roles: ["frontend"], risk: "low", blockedBy: [] },
    ]);

    expect(gateOf(API)).toBeDefined();
    expect(gateOf(WEB)).toBeDefined();
    expect(repoGate(WEB)).toMatchObject({ state: "open" });

    await approve(gateOf(WEB));
    expect(order().phase).toBe("MergeGate");
    expect(repoGate(WEB)?.state).toBe("merged");
    // Nothing waits for web, so its Checks on main aren't read.
    expect(repoGate(WEB)).not.toHaveProperty("afterMerge");

    await approve(gateOf(API));
    expect(order().phase).toBe("Retro");
    expect(texts()).toContain("Every Target Repo is merged into main.");
  });
});

describe("a repo's place in the per-repo queue", () => {
  it("is freed when that repo merges, while the Order's other repo still holds its place", async () => {
    const { foreman, gateOf, approve } = await atMergeGates();
    await foreman.execute({ type: "UpdateSettings", settings: { maxOpenOrdersPerRepo: 1 }, from: "ui" });
    const onApi = await foreman.execute({ type: "StartOrder", request: "Paginate /orders", targetRepo: API });
    const onWeb = await foreman.execute({ type: "StartOrder", request: "Dark mode", targetRepo: WEB });
    if (!onApi.ok || !onWeb.ok) throw new Error("not started");
    const phaseOf = (orderId: string) => foreman.orders().find((candidate) => candidate.id === orderId)!.phase;
    expect(phaseOf(onApi.orderId)).toBe("Intake");
    expect(phaseOf(onWeb.orderId)).toBe("Intake");

    await approve(gateOf(API));

    expect(phaseOf(onApi.orderId)).toBe("Grilling");
    expect(phaseOf(onWeb.orderId)).toBe("Intake");
  });
});

describe("rejecting one repo's merge Gate", () => {
  const INDEPENDENT = [
    { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
    { key: "W1", repo: WEB, title: "Export button", body: "A button.", roles: ["frontend"], risk: "low", blockedBy: [] },
  ];

  it("sends only that repo back to Building; the repo that merged stays merged and isn't merged again", async () => {
    const context = await atMergeGates(INDEPENDENT);
    const { foreman, ports, order, gateOf, repoGate, pullRequest, approve, latestRun, texts } = context;
    await approve(gateOf(API));
    const webPr = pullRequest(WEB)!;

    await foreman.execute({
      type: "ResolveInboxItem",
      itemId: gateOf(WEB)!.id,
      decision: "reject",
      comment: "The button needs a loading state.",
      backTo: "Building",
      from: "ui",
    });

    expect(order().phase).toBe("Ticketing");
    expect(repoGate(API)?.state).toBe("merged");
    expect(repoGate(WEB)).toMatchObject({ state: "waiting" });
    const prompt = latestRun().request.prompt;
    expect(prompt).toContain(`sent ${WEB} back to Building`);
    expect(prompt).toContain(`Cut Tickets in ${WEB} only`);
    expect(prompt).toContain(`Already merged into main, so no Ticket may change them: ${API}.`);

    // A Ticket in the repo that already merged is refused, and the PM re-splits.
    const ticketing = latestRun().runId;
    await ports.agentRunner.finish(ticketing, ticketsMessage([{ key: "A2", repo: API, title: "Api tweak", body: "More.", roles: ["frontend"], risk: "low", blockedBy: [] }]));
    expect(texts().at(-1)).toContain(`a Ticket changes ${API}, which already merged into main; cut Tickets only in ${WEB}.`);
    await ports.agentRunner.finish(ticketing, ticketsMessage([{ key: "W2", repo: WEB, title: "Loading state", body: "Spinner.", roles: ["frontend"], risk: "low", blockedBy: [] }]));
    expect(order().tickets.map((ticket) => ticket.title)).toContain("Loading state");

    await context.buildAll();
    await context.passVerifying();

    expect(order().phase).toBe("MergeGate");
    expect(gateOf(API)).toBeUndefined();
    expect(gateOf(WEB)?.pullRequest.number).toBe(webPr.number);
    expect(ports.repoHost.pullRequests.filter((pr) => pr.targetRepo === API)).toHaveLength(1);

    await approve(gateOf(WEB));
    expect(order().phase).toBe("Retro");
  });

  it("files the next Verifying round's fix Tickets only in a repo that hasn't merged", async () => {
    const context = await atMergeGates(INDEPENDENT);
    const { foreman, ports, order, gateOf, approve, latestRun } = context;
    await approve(gateOf(API));
    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(WEB)!.id, decision: "reject", comment: "Needs a loading state.", backTo: "Building", from: "ui" });
    await ports.agentRunner.finish(latestRun().runId, ticketsMessage([{ key: "W2", repo: WEB, title: "Loading state", body: "Spinner.", roles: ["frontend"], risk: "low", blockedBy: [] }]));
    await context.buildAll();

    const verifier = latestRun();
    expect(verifier.request.role).toBe("verifier");
    // Only web is still open, so the Verifier isn't asked to pick a repo for its fixes.
    expect(verifier.request.prompt).not.toContain(`"repo": "${API}"`);
    const verdict = [
      { scenario: "boot", passed: true, evidence: "Booted." },
      { scenario: "H1", passed: false, evidence: "No CSV.", fix: { title: "Serve the CSV", body: "Set the header.", roles: ["backend"], repo: API } },
      { scenario: "H2", passed: true, evidence: "Fine." },
      { scenario: "H3", passed: true, evidence: "Fine." },
    ];
    await ports.agentRunner.finish(verifier.runId, "```json\n" + JSON.stringify(verdict) + "\n```");

    const fix = order().tickets.find((ticket) => ticket.title === "Serve the CSV")!;
    // api already merged into main: a fix there would never reach it, so it goes to web.
    expect(fix.targetRepo).toBe(WEB);
    expect(order().phase).toBe("Building");
  });

  it("still cuts the feedback in the rejected repo only after a restart cut its Ticketing Run off", async () => {
    const context = await atMergeGates(INDEPENDENT);
    const { foreman: first, ports, orderId, gateOf, approve } = context;
    await approve(gateOf(API));
    await first.execute({ type: "ResolveInboxItem", itemId: gateOf(WEB)!.id, decision: "reject", comment: "Needs a loading state.", backTo: "Building", from: "ui" });
    const cutOff = context.latestRun().runId;

    await context.restart();

    const ticketing = ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
    expect(ticketing.runId).not.toBe(cutOff);
    expect(ticketing.request.prompt).toContain("Needs a loading state.");
    expect(ticketing.request.prompt).toContain(`sent ${WEB} back to Building`);
    expect(ticketing.request.prompt).toContain(`Cut Tickets in ${WEB} only`);
  });

  it("withdraws a merged repo's failed Checks on main from the owner until the Order is back at its Gates", async () => {
    const context = await atMergeGates(
      [
        { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
        { key: "W1", repo: WEB, title: "Export button", body: "A button.", roles: ["frontend"], risk: "low", blockedBy: [] },
        { key: "D1", repo: DOCS, title: "Export docs", body: "Document /export.", roles: ["frontend"], risk: "low", blockedBy: ["A1"] },
      ],
      [API, WEB, DOCS],
      (fake) => fake.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "failed" }]),
    );
    const { foreman, ports, orderId, order, gateOf, approve, latestRun } = context;
    const afterMerge = () => foreman.inbox().filter((item) => item.kind === "PostMergeChecks" && item.orderId === orderId);
    await approve(gateOf(API));
    const failed = afterMerge()[0]!;
    expect(failed).toMatchObject({ targetRepo: API, waiting: [DOCS] });

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(WEB)!.id, decision: "reject", comment: "Needs a loading state.", backTo: "Building", from: "ui" });

    // Stop would abandon an Order that is building again: the item is gone until the Order is back at its Gates.
    expect(afterMerge()).toEqual([]);
    expect(foreman.resolvedInbox().find((item) => item.id === failed.id)).toMatchObject({ resolution: { outcome: "Withdrawn" } });
    await ports.agentRunner.finish(latestRun().runId, ticketsMessage([{ key: "W2", repo: WEB, title: "Loading state", body: "Spinner.", roles: ["frontend"], risk: "low", blockedBy: [] }]));
    await context.buildAll();
    await context.passVerifying();

    expect(order().phase).toBe("MergeGate");
    expect(afterMerge()).toEqual([expect.objectContaining({ targetRepo: API, waiting: [DOCS] })]);
    expect(gateOf(DOCS)).toBeUndefined();
    await approve(afterMerge()[0]);
    expect(gateOf(DOCS)).toMatchObject({ targetRepo: DOCS });
  });

  it("withdraws the Order's other open Gate until Verifying passes again", async () => {
    const { foreman, gateOf, repoGate } = await atMergeGates(INDEPENDENT);
    const api = gateOf(API)!;

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(WEB)!.id, decision: "reject", comment: "Wrong colour.", backTo: "Building", from: "ui" });

    expect(foreman.inbox().some((item) => item.id === api.id)).toBe(false);
    expect(foreman.resolvedInbox().find((item) => item.id === api.id)).toMatchObject({ resolution: { outcome: "Withdrawn" } });
    expect(repoGate(API)).toMatchObject({ state: "waiting", mergeGate: { checking: false } });
  });
});

describe("a merge Gate in a repo the Order changed nothing in", () => {
  it("isn't opened: the repo has nothing to merge, and its place in the queue is freed", async () => {
    const { foreman, order, gateOf, repoGate, approve, texts } = await atMergeGates(
      [{ key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] }],
      [API, WEB, DOCS],
    );

    expect(repoGate(WEB)).toEqual({ targetRepo: WEB, state: "unchanged" });
    expect(repoGate(DOCS)).toEqual({ targetRepo: DOCS, state: "unchanged" });
    expect(texts()).toContain(`The Order changed nothing in ${WEB}, so it has no merge Gate there.`);
    expect(gateOf(WEB)).toBeUndefined();
    await foreman.execute({ type: "UpdateSettings", settings: { maxOpenOrdersPerRepo: 1 }, from: "ui" });
    const onWeb = await foreman.execute({ type: "StartOrder", request: "Dark mode", targetRepo: WEB });
    if (!onWeb.ok) throw new Error(onWeb.error);
    expect(foreman.orders().find((candidate) => candidate.id === onWeb.orderId)!.phase).toBe("Grilling");

    await approve(gateOf(API));
    expect(order().phase).toBe("Retro");
  });
});

describe("a merge Gate in a repo whose Tickets landed nothing", () => {
  it("isn't opened either: its Integration Branch has no commit to merge", async () => {
    const { ports, order, gateOf, repoGate, pullRequest, approve, ticket, passVerifying, texts } = await multiRepoOrder([
      { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
      { key: "W1", repo: WEB, title: "Export button", body: "Already there.", roles: ["frontend"], risk: "low", blockedBy: [] },
    ]);
    const sha = await ports.repo.commit(API, "factory/work-api", "Export endpoint", { "src/export.ts": "done\n" }, order().integrationBranch);
    await ports.agentRunner.finishReviewed(ticket("Export endpoint").runId!, "Built it.", { branch: "factory/work-api", commits: [sha] });
    // The button was already there: its Ticket ends without a commit.
    await ports.agentRunner.finishReviewed(ticket("Export button").runId!, "Nothing to change: the button exists.");
    await passVerifying();

    expect(order().phase).toBe("MergeGate");
    expect(repoGate(WEB)).toEqual({ targetRepo: WEB, state: "unchanged" });
    expect(pullRequest(WEB)).toBeUndefined();
    expect(texts()).toContain(`None of the Order's Tickets in ${WEB} landed a commit, so it has no merge Gate there.`);
    await approve(gateOf(API));
    expect(order().phase).toBe("Retro");
  });
});

describe("a GitHub repo's merge Gate whose PR couldn't be opened", () => {
  it("tries again later rather than staying open with no PR", async () => {
    const { ports, gateOf, repoGate, texts } = await atMergeGates(
      [
        { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
        { key: "W1", repo: WEB, title: "Export button", body: "A button.", roles: ["frontend"], risk: "low", blockedBy: [] },
      ],
      [API, WEB],
      (fake) => {
        const propose = fake.repoHost.proposeBranch.bind(fake.repoHost);
        let down = true;
        fake.repoHost.proposeBranch = async (input) => {
          if (down && input.targetRepo === WEB) {
            down = false;
            throw new Error("GitHub is down.");
          }
          return propose(input);
        };
      },
    );

    expect(texts()).toContain(`${WEB}: Couldn't open the merge PR: GitHub is down. It's tried again in 5 minutes.`);
    expect(gateOf(WEB)).toBeUndefined();
    expect(repoGate(WEB)).toMatchObject({ state: "open" });

    await ports.clock.advance(5 * 60_000);

    expect(gateOf(WEB)).toMatchObject({ targetRepo: WEB });
  });
});

describe("a Local-repo Order's merge Gates", () => {
  it("order by merge alone: the dependent's branch is delivered once the owner merged the earlier one", async () => {
    const { ports, order, gateOf, repoGate, texts } = await atMergeGates(
      [
        { key: "A1", repo: LOCAL_API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
        { key: "W1", repo: LOCAL_WEB, title: "Export button", body: "A button.", roles: ["frontend"], risk: "low", blockedBy: ["A1"] },
      ],
      [LOCAL_API, LOCAL_WEB],
    );
    const api = gateOf(LOCAL_API)!;
    expect(api.pullRequest.delivered).toBeDefined();
    expect(gateOf(LOCAL_WEB)).toBeUndefined();
    expect(texts()).toContain(`${LOCAL_WEB}'s merge Gate waits for ${LOCAL_API}'s merge.`);

    ports.repoHost.ownerMerges(LOCAL_API, api.pullRequest.number);
    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);

    expect(repoGate(LOCAL_API)).toEqual(expect.objectContaining({ state: "merged" }));
    expect(repoGate(LOCAL_API)).not.toHaveProperty("afterMerge");
    expect(gateOf(LOCAL_WEB)?.pullRequest.delivered).toBeDefined();
    expect(order().phase).toBe("MergeGate");
  });
});

describe("a restart while a merged repo's Checks on main are read", () => {
  it("goes on reading them, and opens the dependent's Gate once they pass", async () => {
    const context = await atMergeGates(EXPORT_TICKETS, [API, WEB], (fake) => {
      fake.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "pending" }]);
    });
    await context.approve(context.gateOf(API));

    const { foreman, clock } = await context.restart();
    const gates = () => foreman.inbox().filter((item) => item.kind === "MergeGate" && item.orderId === context.orderId);
    expect(gates()).toEqual([]);

    context.ports.repoHost.setPostMergeChecks(API, "1", [{ name: "publish image", state: "passed" }]);
    await clock.advance(30_000);

    expect(gates()).toEqual([expect.objectContaining({ targetRepo: WEB })]);
  });
});

describe("a multi-repo Order's agent prompts", () => {
  it("name each Ticket with its repo, as the owner reads it, never #owner/name#n", async () => {
    const context = await atMergeGates([
      { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
      { key: "W1", repo: WEB, title: "Export button", body: "A button.", roles: ["frontend"], risk: "low", blockedBy: [] },
    ]);
    const { foreman, ports, orderId, gateOf, latestRun, ticket } = context;
    const prompts = () => ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).map((run) => run.request.prompt);
    const web = ticket("Export button").id;
    expect(web).toBe(`${WEB}#1`);

    const implementer = prompts().find((prompt) => prompt.includes("Implement Ticket") && prompt.includes("Export button"))!;
    expect(implementer).toContain(`Implement Ticket ${WEB}#1: Export button`);
    const reviewer = prompts().find((prompt) => prompt.includes("You are the") && prompt.includes("Export button"))!;
    expect(reviewer).toContain(`for Ticket ${WEB}#1: Export button`);
    expect(reviewer).toContain(`of Ticket ${WEB}#1.`);

    await foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(WEB)!.id, decision: "reject", comment: "Needs a loading state.", backTo: "Building", from: "ui" });
    const feedback = latestRun().request.prompt;
    // The api is the Order's first repo: its Tickets keep their bare ids (the spec issue took #1).
    expect(ticket("Export endpoint").id).toBe("2");
    expect(feedback).toContain(`- ${API}#2 Export endpoint`);
    expect(feedback).toContain(`- ${WEB}#1 Export button`);
    for (const prompt of prompts()) expect(prompt).not.toContain(`#${WEB}`);
  });
});
