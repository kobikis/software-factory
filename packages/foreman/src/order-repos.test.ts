import { describe, expect, it } from "vitest";
import { createForeman, orderLabel, READY_FOR_AGENT, roleLabel, type Foreman, type Tracker } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, InMemoryTracker, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

const REPO = "kobikis/example-api";
const OTHER = "kobikis/example-web";
const RECIPE_PATH = "docs/agents/run-recipe.md";

const recipe = (test: string) =>
  ["# Run Recipe", "", "## Boot", "", "`npm run dev` on port 3000", "", "## Test", "", "```sh", test, "```", "", "## Health check", "", "`curl -f http://localhost:3000/health`"].join("\n");

/** One call to a repo's tracker: which repo's, which method, and its first argument. */
type TrackerCall = readonly [repo: string, method: string, first: unknown];

/** The tracker, as `trackerFor` hands it out for `repo`, noting every call. */
function recording(tracker: Tracker, repo: string, calls: TrackerCall[]): Tracker {
  return new Proxy(tracker, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push([repo, String(property), args[0]]);
        return (value as (...args: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/**
 * An Order on REPO building one Ticket, whose first Implementer Run (run-4)
 * is working. Each repo has a tracker of its own, as on GitHub, so both
 * number their issues from 1.
 */
async function building() {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  const calls: TrackerCall[] = [];
  const trackers = new Map<string, InMemoryTracker>([
    [REPO, ports.tracker],
    [OTHER, new InMemoryTracker()],
  ]);
  const trackerFor = (repo: string) => recording(trackers.get(repo)!, repo, calls);
  const foreman = createForeman({ ...ports, trackerFor });
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Export\n\nClick Export, get a CSV.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Export endpoint", body: "GET /export returns the CSV.", roles: ["backend"], risk: "low", blockedBy: [] }];
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  return { ports, foreman, calls, trackerFor, otherTracker: trackers.get(OTHER)!, orderId: started.orderId };
}

/** The checkpoint as saved, changed by `change`, saved back. */
async function rewriteCheckpoint(ports: FakePorts, change: (order: Record<string, unknown> & { tickets: Record<string, unknown>[] }) => void) {
  const saved = (await ports.stateStore.load()) as { orders: (Record<string, unknown> & { tickets: Record<string, unknown>[] })[] };
  for (const order of saved.orders) change(order);
  await ports.stateStore.save(saved);
}

/** Kills the factory and starts it again on the same ports and checkpoint; working Runs are lost. */
async function restart(ports: FakePorts, trackerFor: (repo: string) => Tracker) {
  ports.agentRunner.restart();
  const foreman = createForeman({
    ...ports,
    clock: new FakeClock(ports.clock.now()),
    assistant: new ScriptedAssistant(),
    eventLog: new InMemoryEventLog(),
    trackerFor,
  });
  await foreman.ready();
  return foreman;
}

function orderOf(foreman: Foreman, orderId: string) {
  return foreman.orders().find((order) => order.id === orderId)!;
}

describe("an Order's Target Repos", () => {
  it("lists a one-repo Order's repo, and its Tickets carry it", async () => {
    const { foreman, orderId } = await building();

    const order = orderOf(foreman, orderId);
    expect(order.targetRepos).toEqual([REPO]);
    expect(order.targetRepo).toBe(REPO);
    expect(order.tickets.map((ticket) => ticket.targetRepo)).toEqual([REPO]);
  });

  it("reads an Order saved before Orders had several repos as a one-item list, and gives its Tickets the Order's repo", async () => {
    const { ports, trackerFor, orderId } = await building();
    await rewriteCheckpoint(ports, (order) => {
      delete order.targetRepos;
      for (const ticket of order.tickets) delete ticket.targetRepo;
    });

    const foreman = await restart(ports, trackerFor);

    const order = orderOf(foreman, orderId);
    expect(order.targetRepos).toEqual([REPO]);
    expect(order.tickets.map((ticket) => ticket.targetRepo)).toEqual([REPO]);
    // And it is saved that way.
    const saved = (await ports.stateStore.load()) as { orders: { targetRepos: string[]; tickets: { targetRepo: string }[] }[] };
    expect(saved.orders[0]!.targetRepos).toEqual([REPO]);
    expect(saved.orders[0]!.tickets[0]!.targetRepo).toBe(REPO);
  });
});

describe("a Ticket in another of the Order's Target Repos", () => {
  /**
   * The building Order given a second repo, OTHER, whose tracker has a
   * Ticket of the Order (its #1, as REPO's spec is); then the factory restarts.
   */
  async function ticketInOtherRepo() {
    const context = await building();
    const { ports, calls, otherTracker, orderId } = context;
    ports.repoHost.writeFile(REPO, RECIPE_PATH, recipe("npm test"));
    ports.repoHost.writeFile(OTHER, RECIPE_PATH, recipe("make check"));
    const filed = await otherTracker.createTicket({
      title: "Export button",
      body: "A button that downloads the CSV.",
      labels: [READY_FOR_AGENT, orderLabel(orderId), roleLabel("frontend")],
    });
    expect(filed.id).toBe("1");
    await rewriteCheckpoint(ports, (order) => {
      order.targetRepos = [REPO, OTHER];
    });
    calls.length = 0;
    const foreman = await restart(ports, context.trackerFor);
    const order = () => orderOf(foreman, orderId);
    const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
    const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
    return { ...context, foreman, order, ticket, request };
  }

  it("is named owner/name#n, so its number doesn't clash with the first repo's, and belongs to its repo", async () => {
    const { order, ticket } = await ticketInOtherRepo();

    expect(order().spec?.ticketId).toBe("1");
    expect(ticket("Export button")).toMatchObject({ id: `${OTHER}#1`, targetRepo: OTHER });
    expect(ticket("Export endpoint")).toMatchObject({ id: "2", targetRepo: REPO });
  });

  it("starts its Implementer in its repo, on that repo's Integration Branch, with that repo's finish check", async () => {
    const { ports, order, ticket, request } = await ticketInOtherRepo();

    const runId = ticket("Export button").runId!;
    expect(request(runId)).toMatchObject({ ticketId: `${OTHER}#1`, targetRepo: OTHER, baseBranch: order().integrationBranch });
    expect(request(runId).finishCheck?.command).toBe("make check");
    expect(ports.repo.branches(OTHER)).toContain(order().integrationBranch);
    // The first repo's Ticket goes on in the first repo.
    const first = ticket("Export endpoint").runId!;
    expect(request(first)).toMatchObject({ ticketId: "2", targetRepo: REPO });
    expect(request(first).finishCheck?.command).toBe("npm test");
  });

  it("lands its work on its repo's Integration Branch and closes its issue on its repo's tracker, by that tracker's number", async () => {
    const { ports, calls, otherTracker, order, ticket, request } = await ticketInOtherRepo();
    const runId = ticket("Export button").runId!;
    // Its branch is in its own repo's clone, named by that repo's number.
    const branch = `factory/order-${order().id.slice(0, 8)}/ticket-1`;
    const sha = await ports.repo.commit(OTHER, branch, "Add the Export button", { "src/export.tsx": "button\n" }, order().integrationBranch!);

    await ports.agentRunner.finish(runId, "Added the button.", { branch, commits: [sha] });
    await ports.agentRunner.passReviews(`${OTHER}#1`);

    const reviewers = ports.agentRunner.runs.filter((run) => run.request.readOnly === true && run.request.ticketId === `${OTHER}#1`);
    expect(reviewers.length).toBeGreaterThan(0);
    for (const reviewer of reviewers) expect(request(reviewer.runId).targetRepo).toBe(OTHER);
    expect(ticket("Export button").state).toBe("Done");
    expect(ports.repo.fileAt(OTHER, order().integrationBranch!, "src/export.tsx")).toBe("button\n");
    expect(ports.repo.fileAt(REPO, order().integrationBranch!, "src/export.tsx")).toBeUndefined();
    expect((await otherTracker.getTicket("1"))?.state).toBe("closed");
    expect(calls).toContainEqual([OTHER, "closeTicket", "1"]);
    expect(calls.filter(([repo, , first]) => repo === REPO && first === "1")).toEqual([]);
  });
});
