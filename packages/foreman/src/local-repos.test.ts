import { describe, expect, it, vi } from "vitest";
import { createForeman, DEFAULT_RECONCILE_EVERY_MS, MAX_SANDBOX_FAILURES, ONBOARDING_FILES, SANDBOX_RETRY_BACKOFF_MS, type ForemanEvent, type MergeGateItem } from "./index.ts";
import { CANNED_RUN_RECIPE, cannedCost, cannedVerdict, createFakePorts, FAKE_BASE_IMAGE, FakeClock, InMemoryTracker, ScriptedAgentRunner } from "./fakes/index.ts";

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

});

describe("Onboarding a brand-new Local repo through a Delivered branch", () => {
  /** An Order on a Local repo with nothing onboarded, whose Onboarding Run has finished with one commit. */
  async function delivered(context: Factory) {
    const { ports, foreman } = context;
    ports.repoHost.setFiles(REPO, ["README.md"]);
    const orderId = await start(context, REPO);
    const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
    expect(order().phase).toBe("Onboarding");
    const run = lastRunOf(context, orderId);
    const branch = `factory/order-${orderId.slice(0, 8)}/devops-1`;
    const sha = await ports.repo.commit(REPO, branch, "Onboard", { [ONBOARDING_FILES.runRecipe]: "# Run Recipe\n" });
    await ports.agentRunner.finish(run.runId, "Wrote the Run Recipe.", { branch, commits: [sha] });
    const item = () => foreman.inbox().find((candidate) => candidate.kind === "Onboarding" && candidate.orderId === orderId);
    return { orderId, order, item };
  }

  it("pushes the Onboarding into the owner's folder as factory/onboarding, and the item shows its diff and the merge command", async () => {
    const context = factory();

    const { order, item } = await delivered(context);

    expect(item()).toMatchObject({
      kind: "Onboarding",
      title: `Merge the Onboarding of ${REPO} (branch factory/onboarding) into main`,
      pullRequest: {
        number: "factory/onboarding",
        delivered: {
          branch: "factory/onboarding",
          folder: `${ROOT}/tools/offline`,
          defaultBranch: "main",
          mergeCommand: "git merge factory/onboarding",
          stat: ` ${ONBOARDING_FILES.runRecipe} | 1 +`,
          patch: expect.stringContaining("+# Run Recipe"),
        },
      },
    });
    expect(order().conversation.at(-1)?.text).toBe(
      `Delivered the Onboarding of ${REPO} as branch factory/onboarding in ${ROOT}/tools/offline. Merge it yourself with \`git merge factory/onboarding\`.`,
    );
  });

  it("closes the item as approved once the owner merges the branch, seen on the Foreman's timer, and the Order goes on to grilling", async () => {
    const context = factory();
    const { ports, events } = context;
    const { order, item } = await delivered(context);

    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);
    expect(item()).toBeDefined();
    ports.repoHost.ownerMerges(REPO, "factory/onboarding");
    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);

    expect(item()).toBeUndefined();
    const resolved = events.find((event) => event.type === "InboxItemResolved" && event.item.kind === "Onboarding");
    expect(resolved?.type === "InboxItemResolved" && resolved.item.resolution).toEqual({ outcome: "Approved", at: expect.any(String) });
    expect(order().phase).toBe("Grilling");
    expect(order().conversation.map((message) => message.text)).toContain(`${REPO} is onboarded.`);
    const page = await ports.brainStore.read("repos/local/tools/offline.md");
    expect(page).toContain("through branch factory/onboarding, merged by the owner");
    expect(page).not.toContain("github.com");
    expect(ports.repoHost.forgotten).toEqual(["factory/onboarding"]);
  });

  it("closes it by hand with Done, without the factory merging anything", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { order, item } = await delivered(context);

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item()!.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId: order().id });
    expect(order().phase).toBe("Grilling");
    expect(ports.repoHost.pullRequests[0]).toMatchObject({ number: "factory/onboarding", state: "open" });
    expect(await ports.brainStore.read("repos/local/tools/offline.md")).toContain("approved via Slack");
    expect(ports.repoHost.forgotten).toEqual(["factory/onboarding"]);
    // The clone fetches the owner's main again, so the Order's Runs and Verifier see the merged Onboarding.
    expect(ports.localRepos.refreshes).toEqual([REPO, REPO]);
  });

  it("deletes the branch on Reject, and onboards again with the owner's comment", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, order, item } = await delivered(context);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item()!.id, decision: "reject", comment: "Use pnpm.", from: "ui" });

    expect(ports.repoHost.pullRequests[0]).toMatchObject({ number: "factory/onboarding", state: "closed" });
    expect(order().phase).toBe("Onboarding");
    expect(lastRunOf(context, orderId).request.prompt).toContain("Use pnpm.");
  });

  it("says why when the owner has factory/onboarding checked out, and pushes nothing", async () => {
    const context = factory();
    context.ports.repoHost.checkOut(REPO, "factory/onboarding");

    const { order, item } = await delivered(context);

    expect(item()).toBeUndefined();
    expect(order().conversation.at(-1)?.text).toMatch(/Couldn't deliver the Onboarding .*factory\/onboarding is checked out/);
    expect(context.ports.repoHost.pullRequests).toEqual([]);
  });
});

async function toMergeGate(context: Factory) {
  return toMergeGateFrom(context, await start(context, REPO));
}

/** Takes the started Order through grilling, the spec Gate, one Ticket and Verifying to its merge Gate. */
async function toMergeGateFrom(context: Factory, orderId: string, beforeVerdict?: () => void) {
  const { ports, foreman } = context;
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
  beforeVerdict?.();
  await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
  return order;
}

describe("an Order on a hand-onboarded Local repo", () => {
  it("keeps its spec and Tickets in the Local repo's own tracker", async () => {
    const context = factory();

    const order = await toMergeGate(context);

    const tickets = await context.localTracker.listTickets();
    expect(tickets.map((ticket) => ticket.title)).toEqual(["Dark mode toggle", "Header toggle"]);
    expect(tickets.find((ticket) => ticket.title === "Header toggle")?.state).toBe("closed");
    expect(await context.ports.tracker.listTickets()).toEqual([]);
    expect(order().tickets).toEqual([expect.objectContaining({ title: "Header toggle", state: "Done" })]);
  });

  it("delivers the Integration Branch as factory/order-<id> at the merge Gate, whose item shows its diff and the merge command", async () => {
    const context = factory();

    const order = await toMergeGate(context);

    const branch = `factory/order-${order().id.slice(0, 8)}`;
    expect(order().phase).toBe("MergeGate");
    const gate = context.foreman.inbox().find((item) => item.kind === "MergeGate");
    expect(gate).toMatchObject({
      orderId: order().id,
      pullRequest: {
        number: branch,
        delivered: { branch, mergeCommand: `git merge ${branch}`, stat: expect.stringContaining("src/ticket-") },
      },
      checks: [{ name: "local tests", state: "pending" }],
    });
    expect(order().mergeGate?.pullRequest.number).toBe(branch);
    expect(order().conversation.map((message) => message.text)).toEqual(
      expect.arrayContaining([
        `Delivered the Integration Branch as branch ${branch} in ${ROOT}/tools/offline.`,
        `The merge Gate is open: branch ${branch}, whose local tests are running. Merge it yourself with \`git merge ${branch}\`, then press Done (or let the factory notice).`,
      ]),
    );
    expect(context.ports.repoHost.pullRequests).toEqual([expect.objectContaining({ number: branch, branch: order().integrationBranch })]);
  });

  it("moves on to the Retro once the owner merges the branch, seen on the Foreman's timer", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const order = await toMergeGate(context);
    const branch = `factory/order-${order().id.slice(0, 8)}`;

    ports.repoHost.ownerMerges(REPO, branch);
    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);

    expect(foreman.inbox().filter((item) => item.kind === "MergeGate")).toEqual([]);
    expect(order().phase).toBe("Retro");
    expect(order().conversation.map((message) => message.text)).toContain(`Branch ${branch} is merged into main.`);
    expect(lastRunOf(context, order().id).request.role).toBe("retro");
  });

  it("moves on to the Retro when the owner presses Done", async () => {
    const context = factory();
    const { foreman } = context;
    const order = await toMergeGate(context);
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await context.ports.agentRunner.finishTests({ outcome: "passed", output: "ok" });

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" })).toEqual({ ok: true, orderId: order().id });

    expect(order().phase).toBe("Retro");
  });

  it("deletes the branch on Reject, going back to Building with the comment", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const order = await toMergeGate(context);
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;

    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "reject", comment: "Add a test.", backTo: "Building", from: "ui" });

    expect(ports.repoHost.pullRequests[0]).toMatchObject({ state: "closed" });
    expect(order().phase).toBe("Ticketing");
  });

  it("delivers an approved repo lesson, the Retro's Test section among them, as a branch of its own", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const order = await toMergeGate(context);
    // The Run Recipe on main has no Test section, so the Retro asks for one.
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, "# Run Recipe\n\n## Boot\n\n`npm run dev`\n");
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await ports.agentRunner.finishTests({ outcome: "passed", output: "ok" });
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    const retro = lastRunOf(context, order().id);
    await ports.agentRunner.finish(retro.runId, "## Retro\n\nFine.\n\n<test-command>npm ci && npm test</test-command>");
    const proposal = foreman.inbox().find((item) => item.kind === "BrainChange")!;

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: proposal.id, decision: "approve", from: "ui" })).toEqual({ ok: true, orderId: order().id });

    const branch = `factory/lesson-${proposal.id.slice(0, 8)}`;
    const lesson = ports.repoHost.pullRequests.find((pr) => pr.number === branch);
    expect(lesson).toMatchObject({ state: "open", delivered: { mergeCommand: `git merge ${branch}`, stat: expect.stringContaining(ONBOARDING_FILES.runRecipe) } });
    expect(ports.repo.fileAt(REPO, lesson!.branch, ONBOARDING_FILES.runRecipe)).toContain("## Test\n\n```sh\nnpm ci && npm test\n```");
    expect(order().conversation.at(-1)?.text).toBe(
      `Delivered the lesson "Add a Test section to the Run Recipe" as branch ${branch} in ${ROOT}/tools/offline. Merge it yourself with \`git merge ${branch}\`.`,
    );
  });

  it("says once why it can't deliver a branch the owner has checked out, and delivers it on its timer once they switch away", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const started = await start(context, REPO);
    const branch = `factory/order-${started.slice(0, 8)}`;
    ports.repoHost.checkOut(REPO, branch);
    const order = () => foreman.orders().find((candidate) => candidate.id === started)!;
    await toMergeGateFrom(context, started);
    const refusals = () => order().conversation.filter((message) => message.text.startsWith("Couldn't deliver the Integration Branch"));

    expect(refusals()).toEqual([expect.objectContaining({ text: expect.stringContaining(`${branch} is checked out`) })]);
    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);
    expect(refusals()).toHaveLength(1);

    ports.repoHost.switchAway(REPO, branch);
    // The second try was refused too, so the third comes 2 minutes after it.
    await ports.clock.advance(2 * 60_000);

    expect(foreman.inbox().filter((item) => item.kind === "MergeGate")).toHaveLength(1);
    expect(refusals()).toHaveLength(1);
  });

  it("tries a refused delivery again after 1, 2, 5, then every 15 minutes, its Inbox item saying why and when", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const started = await start(context, REPO);
    const branch = `factory/order-${started.slice(0, 8)}`;
    ports.repoHost.checkOut(REPO, branch);
    const MINUTE = 60_000;
    const tries = () => ports.repoHost.deliveryAttempts.filter((attempt) => attempt === branch).length;
    const refused = () => foreman.inbox().find((item) => item.kind === "DeliveryRefused");

    await toMergeGateFrom(context, started);

    expect(tries()).toBe(1);
    expect(refused()).toMatchObject({
      kind: "DeliveryRefused",
      orderId: started,
      branch,
      reason: expect.stringContaining(`${branch} is checked out`),
      nextTryAt: new Date(ports.clock.now().getTime() + MINUTE).toISOString(),
    });
    for (const [wait, after] of [
      [1, 2],
      [2, 3],
      [5, 4],
      [15, 5],
      [15, 6],
    ] as const) {
      await ports.clock.advance(wait * MINUTE - 1);
      expect(tries()).toBe(after - 1);
      await ports.clock.advance(1);
      expect(tries()).toBe(after);
      expect(refused()).toMatchObject({ tries: after });
    }
    expect(refused()).toBeDefined();

    ports.repoHost.switchAway(REPO, branch);
    await foreman.execute({ type: "ResolveInboxItem", itemId: refused()!.id, decision: "approve", from: "ui" });

    expect(refused()).toBeUndefined();
    expect(foreman.inbox().filter((item) => item.kind === "MergeGate")).toHaveLength(1);
  });

  it("posts nothing again at an open merge Gate when the factory restarts", async () => {
    const context = factory();
    const order = await toMergeGate(context);
    const said = order().conversation.length;

    const again = createForeman({ ...context.ports, clock: new FakeClock(context.ports.clock.now()), trackerFor: () => context.localTracker });
    await again.ready();

    const after = again.orders().find((candidate) => candidate.id === order().id)!;
    expect(after.conversation).toHaveLength(said);
    expect(again.inbox().filter((item) => item.kind === "MergeGate")).toHaveLength(1);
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

describe("the merge Gate's local tests on a Local repo", () => {
  const PENDING = { name: "local tests", state: "pending" };
  const gateOf = ({ foreman }: Factory, orderId?: string) =>
    foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && (orderId === undefined || item.orderId === orderId));
  const done = (context: Factory) =>
    context.foreman.execute({ type: "ResolveInboxItem", itemId: gateOf(context)!.id, decision: "approve", from: "ui" });

  it("runs the Run Recipe's Test command in a sandbox on the Integration Branch, with no credentials, and shows it pending", async () => {
    const context = factory();

    const order = await toMergeGate(context);

    expect(context.ports.agentRunner.testRuns.map((run) => run.request)).toEqual([
      {
        orderId: order().id,
        targetRepo: REPO,
        image: FAKE_BASE_IMAGE,
        branch: order().integrationBranch,
        testBranch: expect.stringMatching(new RegExp(`^factory/order-${order().id.slice(0, 8)}/local-tests-[0-9a-f]{8}$`)),
        test: { command: "npm ci && npm test", timeoutSeconds: 600 },
      },
    ]);
    expect(gateOf(context)).toMatchObject({ checks: [PENDING] });
    expect(order().mergeGate?.checks).toEqual([PENDING]);
  });

  it("shows them passed, with their output, on the open item and the Order, and then Done moves the Order on", async () => {
    const context = factory();
    const order = await toMergeGate(context);

    await context.ports.agentRunner.finishTests({ outcome: "passed", output: "12 tests passed" });

    const passed = { name: "local tests", state: "passed", output: "12 tests passed" };
    expect(gateOf(context)?.checks).toEqual([passed]);
    expect(order().mergeGate?.checks).toEqual([passed]);
    expect(context.events.filter((event) => event.type === "InboxItemUpdated")).toEqual([
      expect.objectContaining({ item: expect.objectContaining({ id: gateOf(context)!.id, checks: [passed] }), order: expect.objectContaining({ id: order().id }) }),
    ]);
    expect(order().conversation.at(-1)?.text).toBe("The local tests (`npm ci && npm test`) pass on the Integration Branch.");
    expect(await done(context)).toEqual({ ok: true, orderId: order().id });
    expect(context.ports.repoHost.forgotten).toEqual([`factory/order-${order().id.slice(0, 8)}`]);
    expect(order().phase).toBe("Retro");
  });

  it("blocks Done while they are still running, saying so", async () => {
    const context = factory();
    const order = await toMergeGate(context);

    expect(await done(context)).toEqual({ ok: false, error: expect.stringContaining("still running") });
    expect(order().phase).toBe("MergeGate");
  });

  it("shows them failed with the end of their output, and blocks Done with the reason", async () => {
    const context = factory();
    const order = await toMergeGate(context);
    const output = `${"x".repeat(10_000)}\n1 test failed: header toggle`;

    await context.ports.agentRunner.finishTests({ outcome: "failed", output });

    const reason = "The local tests (`npm ci && npm test`) fail on the Integration Branch.";
    const check = gateOf(context)!.checks[0]!;
    expect(check).toMatchObject({ name: "local tests", state: "failed", reason });
    expect(check.output!.length).toBeLessThanOrEqual(4000);
    expect(check.output).toMatch(/1 test failed: header toggle$/);
    expect(order().conversation.at(-1)?.text).toContain(reason);
    expect(await done(context)).toEqual({ ok: false, error: expect.stringContaining(reason) });
    expect(order().phase).toBe("MergeGate");
    expect(gateOf(context)).toBeDefined();
  });

  it("runs them again after a backoff when their sandbox fails to start, pending meanwhile, and fails them only after 3 in a row", async () => {
    const context = factory();
    const order = await toMergeGate(context);
    const sandboxError = "The sandbox failed to start, before the command ran: Cannot connect to the Docker daemon.";

    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      await context.ports.agentRunner.finishTests({ outcome: "failed", error: sandboxError, sandbox: true });
      const retrying = { name: "local tests", state: "pending", reason: expect.stringContaining("sandbox failed to start, retrying") };
      expect(gateOf(context)?.checks).toEqual([retrying]);
      expect(order().mergeGate?.checks).toEqual([retrying]);
      expect(await done(context)).toEqual({ ok: false, error: expect.stringContaining("still running") });
      await context.ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS - 1000);
      expect(context.ports.agentRunner.testRuns).toHaveLength(failure);
      await context.ports.clock.advance(1000);
      expect(context.ports.agentRunner.testRuns).toHaveLength(failure + 1);
    }

    await context.ports.agentRunner.finishTests({ outcome: "failed", error: sandboxError, sandbox: true });

    expect(gateOf(context)?.checks).toEqual([{ name: "local tests", state: "failed", reason: expect.stringContaining(sandboxError) }]);
    await context.ports.clock.advance(60 * 60_000);
    expect(context.ports.agentRunner.testRuns).toHaveLength(MAX_SANDBOX_FAILURES);
  });

  it("counts tests past their time limit as failed", async () => {
    const context = factory();
    await toMergeGate(context);

    await context.ports.agentRunner.finishTests({ outcome: "failed", output: "waiting…", timedOut: true });

    expect(gateOf(context)?.checks).toEqual([
      expect.objectContaining({
        state: "failed",
        reason: "The local tests (`npm ci && npm test`) ran past their time limit of 10 minutes on the Integration Branch.",
      }),
    ]);
  });

  it("shows them failed, running nothing, when the Run Recipe has no Test section", async () => {
    const context = factory();
    context.ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, CANNED_RUN_RECIPE.slice(0, CANNED_RUN_RECIPE.indexOf("## Test")));
    const order = await toMergeGate(context);

    expect(context.ports.agentRunner.testRuns).toEqual([]);
    const reason = expect.stringContaining("has no Test section");
    expect(gateOf(context)?.checks).toEqual([{ name: "local tests", state: "failed", reason }]);
    expect(await done(context)).toEqual({ ok: false, error: reason });
    expect(order().phase).toBe("MergeGate");
  });

  it("runs them again when a new commit lands on the Integration Branch, ignoring the earlier run's result", async () => {
    const context = factory();
    const { ports } = context;
    const first = await toMergeGate(context);
    const second = await toMergeGate(context);
    expect(ports.agentRunner.testRuns).toHaveLength(2);

    // The owner merges the first Order's branch: main moves, and the second Order merges it into its Integration Branch.
    ports.repoHost.ownerMerges(REPO, `factory/order-${first().id.slice(0, 8)}`);
    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);

    expect(ports.agentRunner.testRuns).toHaveLength(3);
    expect(ports.agentRunner.testRuns[2]!.request).toMatchObject({ orderId: second().id, branch: second().integrationBranch });
    expect(gateOf(context, second().id)?.checks).toEqual([PENDING]);
    await ports.agentRunner.finishTests({ outcome: "failed", output: "stale" }, 1);
    expect(gateOf(context, second().id)?.checks).toEqual([PENDING]);
    await ports.agentRunner.finishTests({ outcome: "passed", output: "fresh" }, 2);
    expect(gateOf(context, second().id)?.checks).toEqual([{ name: "local tests", state: "passed", output: "fresh" }]);
  });

  it("runs tests still pending again after the factory restarts", async () => {
    const context = factory();
    const order = await toMergeGate(context);
    const runner = new ScriptedAgentRunner({ runIdPrefix: "after" });

    const again = createForeman({ ...context.ports, agentRunner: runner, clock: new FakeClock(context.ports.clock.now()), trackerFor: () => context.localTracker });
    await again.ready();

    expect(runner.testRuns.map((run) => run.request.orderId)).toEqual([order().id]);
    await runner.finishTests({ outcome: "passed", output: "ok" });
    expect(again.inbox().find((item) => item.kind === "MergeGate")).toMatchObject({ checks: [{ state: "passed" }] });
  });
});

describe("a Local repo's own sandbox image", () => {
  const DOCKERFILE = "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\nRUN apt-get update && apt-get install -y --no-install-recommends redis-server\n";

  it("is read from the owner's folder's default branch, and every kind of Run, and the local tests, run in it", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, DOCKERFILE);
    const image = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE });
    // Built by an earlier Run of the repo: reused, not built again.
    ports.sandboxImages.repoImages.add(image);

    const order = await toMergeGate(context);
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await ports.agentRunner.finishTests({ outcome: "passed", output: "ok" });
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    expect(order().phase).toBe("Retro");
    const roles = new Set(ports.agentRunner.runs.map((run) => run.request.role));
    expect([...roles]).toEqual(expect.arrayContaining(["pm", "frontend", "verifier", "retro"]));
    expect(new Set(ports.agentRunner.runs.map((run) => run.request.image))).toEqual(new Set([image]));
    expect(ports.agentRunner.testRuns.map((run) => run.request.image)).toEqual([image]);
    expect(ports.sandboxImages.repoBuilds).toEqual([]);
  });
  it("cleaning up old images leaves the one the local tests still run in", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, DOCKERFILE);
    const image = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE });
    ports.sandboxImages.repoImages.add(image);
    await toMergeGate(context);
    expect(ports.agentRunner.testRuns.map((run) => run.request.image)).toEqual([image]);

    // Two Rebuilds while the tests run: the image they run in is neither the current nor the previous one.
    for (const at of ["2026-12-04T11:00:00Z", "2026-12-04T12:00:00Z"]) {
      ports.clock.set(new Date(at));
      expect(await foreman.execute({ type: "RebuildSandboxImage", targetRepo: REPO, from: "ui" })).toEqual({ ok: true });
      await vi.waitFor(async () => expect((await foreman.sandboxImage(REPO)).state).toBe("own"));
    }

    expect(ports.sandboxImages.prunes.at(-1)).toMatchObject({ targetRepo: REPO, inUse: [image] });
    expect(ports.sandboxImages.repoImages.has(image)).toBe(true);
  });

  it("the local tests wait while the repo's image builds, pending and saying why, then run in it", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, DOCKERFILE);
    ports.sandboxImages.repoImages.add(ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE }));
    const changed = `${DOCKERFILE}RUN apt-get install -y --no-install-recommends postgresql\n`;
    const build = ports.sandboxImages.holdNextRepo();

    // The owner pushes a toolchain change while the Order is verified.
    await toMergeGateFrom(context, await start(context, REPO), () => ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, changed));

    const gate = () => foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate")!;
    expect(ports.agentRunner.testRuns).toEqual([]);
    expect(gate().checks).toEqual([{ name: "local tests", state: "pending", reason: expect.stringContaining("building local/tools/offline's sandbox image") }]);

    build.finish();

    const image = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: changed, baseImage: FAKE_BASE_IMAGE });
    await vi.waitFor(() => expect(ports.agentRunner.testRuns.map((run) => run.request.image)).toEqual([image]));
  });
});
