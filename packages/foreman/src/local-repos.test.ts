import { describe, expect, it } from "vitest";
import { createForeman, ONBOARDING_FILES, type ForemanEvent } from "./index.ts";
import { cannedCost, cannedVerdict, createFakePorts, InMemoryTracker } from "./fakes/index.ts";

/** The owner's repos folder, as FACTORY_LOCAL_REPOS_ROOT would name it. */
const ROOT = "/Users/owner/PycharmProjects";
const REPO = "local/tools/offline";
const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];

/**
 * A Foreman with one Local repo (`tools/offline`, no GitHub origin) and one
 * GitHub repo under the root. A Local repo's Tickets live in a tracker of
 * their own, as the UI server hands out a FileTracker per Local repo.
 */
function factory(options: { root?: string | undefined } = { root: ROOT }) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), ...(options.root !== undefined && { localReposRoot: options.root }) });
  ports.localRepos.add(`${ROOT}/tools/offline`, REPO);
  ports.localRepos.add(`${ROOT}/turncall`, "kobikis/turncall");
  const localTracker = new InMemoryTracker();
  const foreman = createForeman({
    ...ports,
    trackerFor: (targetRepo) => (targetRepo.startsWith("local/") ? localTracker : ports.tracker),
  });
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events, localTracker };
}

type Factory = ReturnType<typeof factory>;

function lastRunOf({ ports }: Factory, orderId: string) {
  return ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
}

async function start(context: Factory, targetRepo: string) {
  const started = await context.foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo });
  if (!started.ok) throw new Error(started.error);
  return started.orderId;
}

describe("starting an Order on a Local repo", () => {
  it("starts it on local/<path under the root> when the folder has no GitHub origin, keeping the path", async () => {
    const context = factory();

    const result = await context.foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: "~/PycharmProjects/tools/offline/" });

    expect(result).toEqual({ ok: true, orderId: expect.any(String) });
    expect(context.foreman.orders()[0]).toMatchObject({ targetRepo: REPO, localPath: "~/PycharmProjects/tools/offline", phase: "Grilling" });
  });

  it("takes the local/… name typed as it is, mapping it back to its folder", async () => {
    const context = factory();

    await start(context, REPO);

    expect(context.foreman.orders()[0]).toMatchObject({ targetRepo: REPO, phase: "Grilling" });
    expect(context.foreman.orders()[0]!.localPath).toBeUndefined();
  });

  it("refuses a local/… name with no repo folder behind it, and starts nothing", async () => {
    const context = factory();

    const result = await context.foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: "local/missing" });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/isn't a git repo/) });
    expect(context.events).toEqual([]);
  });

  it("refuses a local/… name that climbs out of the root", async () => {
    const context = factory();

    const result = await context.foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: "local/../.ssh" });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/escapes FACTORY_LOCAL_REPOS_ROOT/) });
  });

  it("refuses a local/… name, naming the setting, while FACTORY_LOCAL_REPOS_ROOT is unset", async () => {
    const context = factory({ root: undefined });

    const result = await context.foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: REPO });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("FACTORY_LOCAL_REPOS_ROOT") });
  });

  it("refreshes the factory's clone from the folder before each Order, and never for a GitHub repo", async () => {
    const context = factory();

    await start(context, REPO);
    await start(context, "~/PycharmProjects/tools/offline");
    await start(context, "kobikis/turncall");
    await start(context, "~/PycharmProjects/turncall");

    expect(context.ports.localRepos.refreshes).toEqual([REPO, REPO]);
  });

  it("refuses the Order, saying why, when the clone can't be refreshed", async () => {
    const context = factory();
    context.ports.localRepos.failRefresh(REPO, new Error("git fetch failed: the folder is gone"));

    const result = await context.foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: REPO });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("the folder is gone") });
    expect(context.events).toEqual([]);
  });

  it("refuses a Local repo that isn't onboarded yet, since Onboarding isn't supported for local repos yet", async () => {
    const context = factory();
    context.ports.repoHost.setFiles(REPO, [ONBOARDING_FILES.skillsConfig]);

    const result = await context.foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: REPO });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/isn't onboarded.*not yet supported for local repos/) });
    expect(result.ok || result.error).toContain(ONBOARDING_FILES.runRecipe);
    expect(context.events).toEqual([]);
  });
});

describe("an Order on a hand-onboarded Local repo", () => {
  async function toMergeGate(context: Factory) {
    const { ports, foreman } = context;
    const orderId = await start(context, REPO);
    const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, SPEC);
    const specGate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(lastRunOf(context, orderId).runId, "```json\n" + JSON.stringify(TICKETS) + "\n```");
    for (const ticket of order().tickets.filter((candidate) => candidate.state === "Running")) {
      const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
      const sha = await ports.repo.commit(REPO, branch, `Work on ${ticket.title}`, { [`src/ticket-${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
      await ports.agentRunner.reportCost(ticket.runId!, cannedCost(0.5));
      await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
    }
    const verifier = lastRunOf(context, orderId);
    expect(verifier.request.role).toBe("verifier");
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
    return order;
  }

  it("keeps its spec and Tickets in the Local repo's own tracker", async () => {
    const context = factory();

    const order = await toMergeGate(context);

    const tickets = await context.localTracker.listTickets();
    expect(tickets.map((ticket) => ticket.title)).toEqual(["Dark mode toggle", "Header toggle"]);
    expect(tickets.find((ticket) => ticket.title === "Header toggle")?.state).toBe("closed");
    expect(await context.ports.tracker.listTickets()).toEqual([]);
    expect(order().tickets).toEqual([expect.objectContaining({ title: "Header toggle", state: "Done" })]);
  });

  it("reaches the merge Gate and stops there: delivering it isn't supported for local repos yet", async () => {
    const context = factory();

    const order = await toMergeGate(context);

    expect(order().phase).toBe("MergeGate");
    expect(order().conversation.at(-1)?.text).toMatch(/not yet supported for local repos/);
    expect(context.foreman.inbox().filter((item) => item.kind === "MergeGate")).toEqual([]);
    expect(context.ports.repoHost.pullRequests).toEqual([]);
  });

  it("gets its own Brain page, at its full local/… name", async () => {
    const context = factory();

    await toMergeGate(context);

    const page = await context.ports.brainStore.read("repos/local/tools/offline.md");
    expect(page).toMatch(/^# local\/tools\/offline\n/);
    expect(page).toContain("Add a dark mode toggle");
    expect(page).not.toContain("github.com");
  });
});
