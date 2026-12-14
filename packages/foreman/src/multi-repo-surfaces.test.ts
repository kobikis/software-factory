import { describe, expect, it } from "vitest";
import { createForeman, MAX_ATTEMPTS, orderRepoGates, orderWaitingOn, summarizeOrder, type ForemanEvent, type InboxItem } from "./index.ts";
import { cannedVerdict, createFakePorts, InMemoryTracker } from "./fakes/index.ts";

// Each repo's merge state where the owner reads it (spec #200, ticket #213):
// the Order page's per-repo rows, the Orders list's activity, what the
// factory works on, and the Assistant's `order_status`; and the phone's
// notices naming the repo of the Ticket they are about.

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const SCENARIOS = [
  "Clicking Export downloads a CSV of every order.",
  "The CSV has one row per order, with its date and total.",
  "With no orders, Export downloads a CSV with only its header row.",
];

type MergeGateItem = Extract<InboxItem, { kind: "MergeGate" }>;

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

/** The web Ticket waits for the api Ticket, so web's Gate waits for the api's merge. */
const EXPORT_TICKETS = [
  { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
  { key: "W1", repo: WEB, title: "Export button", body: "A button that calls /export.", roles: ["frontend"], risk: "low", blockedBy: ["A1"] },
];

/** A multi-repo Order on the api and web, each with a tracker of its own, cut into `tickets`. */
async function multiRepoOrder(tickets: unknown = EXPORT_TICKETS) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  const trackers = new Map<string, InMemoryTracker>();
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor });
  const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  const latestRun = () => ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
  await ports.agentRunner.finish(latestRun().runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish(latestRun().runId, "# Export orders as CSV\n\nAn export endpoint in the api, and a button in web that calls it.");
  const specGate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(latestRun().runId, ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;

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

  async function passVerifying() {
    const run = latestRun();
    await ports.agentRunner.finish(run.runId, cannedVerdict(run.request.prompt));
  }

  const gateOf = (repo: string) =>
    foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId && item.targetRepo === repo);
  const approve = (item: InboxItem | undefined) => foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });
  return { ports, foreman, order, buildAll, passVerifying, gateOf, approve };
}

describe("each repo's merge Gate on the Order page", () => {
  it("lists every Target Repo's Integration Branch and that its Gate opens after Verifying, while the Order builds", async () => {
    const { order } = await multiRepoOrder();

    expect(orderRepoGates(order())).toEqual([
      { targetRepo: API, integrationBranch: order().integrationBranch, state: "notDue", label: "Not due yet", text: "Opens once the Order passes Verifying.", checks: [], checking: false },
      { targetRepo: WEB, integrationBranch: order().integrationBranch, state: "notDue", label: "Not due yet", text: "Opens once the Order passes Verifying.", checks: [], checking: false },
    ]);
  });

  it("shows the api's open Gate with its PR, and web's Gate waiting for the api's merge and its Checks", async () => {
    const { ports, order, buildAll, passVerifying } = await multiRepoOrder();
    await buildAll();
    await passVerifying();

    const [api, web] = orderRepoGates(order());
    expect(api).toMatchObject({ targetRepo: API, state: "open", label: "Open", text: "Waits for your approval in the Inbox.", checks: [], checking: false });
    const pr = ports.repoHost.pullRequests.find((candidate) => candidate.targetRepo === API)!;
    expect(api?.pullRequest).toEqual({ number: pr.number, url: pr.url });
    expect(web).toEqual({
      targetRepo: WEB,
      integrationBranch: order().integrationBranch,
      state: "waiting",
      label: "Waiting",
      text: `Waits for ${API}'s merge and its Checks.`,
      waitsFor: [API],
      checks: [],
      checking: false,
    });
  });

  it("says the api merged and its Checks on main are being read, then opens web's Gate", async () => {
    const { ports, order, buildAll, passVerifying, gateOf, approve } = await multiRepoOrder();
    ports.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "pending" }]);
    await buildAll();
    await passVerifying();
    await approve(gateOf(API));

    expect(orderRepoGates(order())[0]).toMatchObject({
      state: "merged",
      label: "Merged",
      text: "Merged into main. Its Checks on main are being read.",
      afterMerge: { state: "checking", checks: [{ name: "publish image", state: "pending" }] },
    });
    expect(orderRepoGates(order())[1]).toMatchObject({ state: "waiting", text: `Waits for ${API}'s merge and its Checks.` });
  });

  it("has no rows for a one-repo Order, whose page shows its one merge Gate as today", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);

    expect(orderRepoGates(foreman.orders()[0]!)).toEqual([]);
  });
});

describe("each repo's merge Gate where the Order is summed up", () => {
  it("the Orders list says how many repos merged, and the Order page why the factory waits", async () => {
    const { ports, foreman, order, buildAll, passVerifying, gateOf, approve } = await multiRepoOrder();
    ports.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "pending" }]);
    await buildAll();
    await passVerifying();

    expect(summarizeOrder(order(), foreman.inbox()).detail).toBe(`Merge Gate · ${API} ready to merge`);

    await approve(gateOf(API));

    expect(summarizeOrder(order(), foreman.inbox()).detail).toBe("Merge Gates · 1 of 2 repos merged");
    expect(orderWaitingOn(order(), foreman.inbox())).toMatchObject({
      on: "factory",
      reason: `Reading ${API}'s Checks on main. ${WEB}'s merge Gate waits for ${API}'s merge and its Checks.`,
    });
  });
});

describe("the Assistant's order_status for a multi-repo Order", () => {
  it("reports every repo's merge Gate state", async () => {
    const { ports, buildAll, passVerifying } = await multiRepoOrder();
    await buildAll();
    await passVerifying();

    const answer = ports.assistant.askOrderStatus();
    const pr = ports.repoHost.pullRequests.find((candidate) => candidate.targetRepo === API)!;
    expect(answer).toContain(
      ["Merge Gates:", `- ${API}: Open. Waits for your approval in the Inbox. PR #${pr.number} (${pr.url})`, `- ${WEB}: Waiting. Waits for ${API}'s merge and its Checks.`].join("\n"),
    );
  });

  it("says nothing of merge Gates for a one-repo Order", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });

    expect(ports.assistant.askOrderStatus()).not.toContain("Merge Gate");
  });
});

describe("a multi-repo Order's phone notices", () => {
  it("name the repo of the failed Ticket, as the conversation and the Orders list do", async () => {
    const { ports, foreman, order } = await multiRepoOrder();
    const blocked: Extract<ForemanEvent, { type: "OrderBlocked" }>[] = [];
    foreman.subscribe((event) => {
      if (event.type === "OrderBlocked") blocked.push(event);
    });
    const api = () => order().tickets.find((ticket) => ticket.targetRepo === API)!;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await ports.agentRunner.fail(api().runId!, `Tests still failing (attempt ${attempt}).`);
      await ports.clock.advance(10 * 60_000);
    }
    await ports.clock.advance(60_000);

    expect(blocked.map((event) => event.notice.reason)).toEqual([`Ticket ${API}#${api().id} stopped after ${MAX_ATTEMPTS} attempts`]);
    const texts = order().conversation.map((message) => message.text);
    expect(texts).toContainEqual(expect.stringContaining(`Retrying Ticket ${API}#${api().id} in `));
    expect(texts).toContainEqual(expect.stringContaining(`Ticket ${API}#${api().id} failed ${MAX_ATTEMPTS} times`));
    expect(summarizeOrder(order(), foreman.inbox()).detail).toBe(`Ticket ${API}#${api().id} · failed ${MAX_ATTEMPTS} attempts`);
  });
});
