import { describe, expect, it } from "vitest";
import { createForeman, type InboxItem } from "./index.ts";
import { cannedVerdict, createFakePorts, InMemoryTracker } from "./fakes/index.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const SCENARIOS = [
  "Clicking Export downloads a CSV of every order.",
  "The CSV has one row per order, with its date and total.",
  "With no orders, Export downloads a CSV with only its header row.",
];

/** What a Ticketing Run ends with: Tickets as a JSON block, blockers first. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

const EXPORT_TICKETS = [
  { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], risk: "low", blockedBy: [] },
  { key: "W1", repo: WEB, title: "Export button", body: "A button that calls /export.", roles: ["frontend"], risk: "low", blockedBy: ["A1"] },
];

/** A multi-repo Order on the api and web, cut into the export Tickets, each repo with a tracker of its own. */
async function multiRepoOrder() {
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
  await ports.agentRunner.finish(latestRun().runId, ticketsMessage(EXPORT_TICKETS));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;

  /** Builds every Running Ticket, each landing one file in its own repo, until none is left Running. */
  async function buildAll() {
    for (;;) {
      const running = order().tickets.filter((candidate) => candidate.state === "Running");
      if (running.length === 0) return;
      for (const work of running) {
        const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${work.title.replaceAll(" ", "-")}`;
        const sha = await ports.repo.commit(work.targetRepo, branch, work.title, { [`src/${work.title.replaceAll(" ", "-")}.ts`]: "done\n" }, order().integrationBranch);
        await ports.agentRunner.finishReviewed(work.runId!, `Built ${work.title}.`, { branch, commits: [sha] });
      }
    }
  }

  async function atMergeGates() {
    await buildAll();
    const run = latestRun();
    await ports.agentRunner.finish(run.runId, cannedVerdict(run.request.prompt));
  }

  const gateOf = (repo: string) => foreman.inbox().find((item) => item.kind === "MergeGate" && item.orderId === orderId && item.targetRepo === repo);
  const approve = (item: InboxItem | undefined) => foreman.execute({ type: "ResolveInboxItem", itemId: item!.id, decision: "approve", from: "ui" });
  const pullRequest = (repo: string) => ports.repoHost.pullRequests.find((pr) => pr.targetRepo === repo);
  const dossier = async () => (await ports.brainStore.read(order().dossier!)) ?? "";

  return { ports, foreman, orderId, order, latestRun, atMergeGates, gateOf, approve, pullRequest, dossier };
}

describe("deleting a multi-repo Order", () => {
  it("removes its branches in every Target Repo", async () => {
    const { ports, foreman, orderId, order } = await multiRepoOrder();
    const prefix = `factory/order-${orderId.slice(0, 8)}/`;
    await ports.repo.createBranch(WEB, `${prefix}ticket-9`);
    expect(ports.repo.branches(API)).toContain(order().integrationBranch);
    expect(ports.repo.branches(WEB)).toEqual(expect.arrayContaining([order().integrationBranch, `${prefix}ticket-9`]));
    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" })).toEqual({ ok: true, orderId });

    expect(ports.repo.branches(API).filter((branch) => branch.startsWith(prefix))).toEqual([]);
    expect(ports.repo.branches(WEB).filter((branch) => branch.startsWith(prefix))).toEqual([]);
    expect(ports.repo.branches(WEB)).toContain("main");
  });
});

describe("abandoning a multi-repo Order after one repo merged", () => {
  it("leaves the merged repo merged, frees the other repo's place in the queue, and the Dossier says which repo merged", async () => {
    const { ports, foreman, orderId, order, atMergeGates, gateOf, approve, pullRequest, dossier } = await multiRepoOrder();
    ports.repoHost.setPostMergeCi(API, [{ name: "publish image", state: "pending" }]);
    await atMergeGates();
    await approve(gateOf(API));
    expect(pullRequest(API)?.state).toBe("merged");
    await foreman.execute({ type: "UpdateSettings", settings: { maxOpenOrdersPerRepo: 1 }, from: "ui" });
    const onWeb = await foreman.execute({ type: "StartOrder", request: "Dark mode", targetRepo: WEB });
    if (!onWeb.ok) throw new Error(onWeb.error);
    const phaseOf = (id: string) => foreman.orders().find((candidate) => candidate.id === id)!.phase;
    expect(phaseOf(onWeb.orderId)).toBe("Intake");

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(order().phase).toBe("Abandoned");
    expect(pullRequest(API)?.state).toBe("merged");
    expect(pullRequest(WEB)).toBeUndefined();
    expect(phaseOf(onWeb.orderId)).toBe("Grilling");
    const closed = (await dossier()).split("## Closed")[1]!;
    expect(closed).toContain("Abandoned 2026-12-13");
    expect(closed).toContain(`- ${API}: merged into main from PR #1.`);
    expect(closed).toContain(`- ${WEB}: not merged.`);
  });

  it("closes the open PR of a repo that hadn't merged; the Dossier lists it as not merged, with its PR", async () => {
    const { foreman, orderId, atMergeGates, pullRequest, dossier } = await multiRepoOrder();
    await atMergeGates();
    expect(pullRequest(API)?.state).toBe("open");

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(pullRequest(API)?.state).toBe("closed");
    const closed = (await dossier()).split("## Closed")[1]!;
    expect(closed).toContain(`- ${API}: not merged (PR #1).`);
    expect(closed).toContain(`- ${WEB}: not merged.`);
  });
});

describe("a multi-repo Order's Retro", () => {
  /** The Order with both repos merged, its Retro Run at work. */
  async function inRetro() {
    const context = await multiRepoOrder();
    await context.atMergeGates();
    await context.approve(context.gateOf(API));
    await context.approve(context.gateOf(WEB));
    expect(context.order().phase).toBe("Retro");
    const retro = context.latestRun();
    expect(retro.request.role).toBe("retro");
    return { ...context, retro };
  }

  it("closes the Dossier listing each repo as merged, with its PR", async () => {
    const { ports, order, retro, dossier } = await inRetro();

    await ports.agentRunner.finish(retro.runId, "## Retro\n\nIt went smoothly.");

    expect(order().phase).toBe("Closed");
    const closed = (await dossier()).split("## Closed")[1]!;
    expect(closed).toContain("Merged into main; closed 2026-12-13");
    expect(closed).toContain(`- ${API}: merged into main from PR #1.`);
    expect(closed).toContain(`- ${WEB}: merged into main from PR #2.`);
  });

  const lessonItems = (foreman: { inbox(): readonly InboxItem[] }, orderId: string) =>
    foreman.inbox().filter((item): item is Extract<InboxItem, { kind: "BrainChange" }> => item.kind === "BrainChange" && item.orderId === orderId);

  it("files a repo lesson against the repo it names: approving opens the PR in that repo", async () => {
    const { ports, foreman, orderId, retro } = await inRetro();
    ports.repoHost.writeFile(WEB, "CLAUDE.md", "# Web\n");

    await ports.agentRunner.propose(retro.runId, { kind: "lesson", scope: "repo", repo: WEB, title: "Call the api through /api", text: "The dev server proxies /api." });
    await ports.agentRunner.finish(retro.runId, "## Retro\n\nIt went smoothly.");

    const [lesson] = lessonItems(foreman, orderId);
    expect(lesson).toMatchObject({ title: `Approve a lesson for ${WEB}: Call the api through /api`, proposal: { repo: WEB } });
    await foreman.execute({ type: "ResolveInboxItem", itemId: lesson!.id, decision: "approve", from: "ui" });
    const pr = ports.repoHost.pullRequests.find((candidate) => candidate.title === "Lesson: Call the api through /api")!;
    expect(pr).toMatchObject({ targetRepo: WEB, state: "open" });
    expect(ports.repo.fileAt(WEB, pr.branch, "CLAUDE.md")).toBe("# Web\n\n## Lesson: Call the api through /api\n\nThe dev server proxies /api.\n");
  });

  it("ignores a repo lesson that names no repo, or one outside the Order, and says why", async () => {
    const { ports, foreman, orderId, order, retro } = await inRetro();

    await ports.agentRunner.propose(retro.runId, { kind: "lesson", scope: "repo", title: "Which repo?", text: "Unclear." });
    await ports.agentRunner.propose(retro.runId, { kind: "lesson", scope: "repo", repo: "kobikis/elsewhere", title: "Elsewhere", text: "Not ours." });

    expect(lessonItems(foreman, orderId)).toEqual([]);
    const texts = order().conversation.map((message) => message.text);
    expect(texts).toContain(`Ignored a Brain change from the RETRO Run: a repo lesson of a multi-repo Order must name its "repo", one of ${API} and ${WEB}.`);
    expect(texts).toContain(`Ignored a Brain change from the RETRO Run: the lesson names kobikis/elsewhere, which isn't one of the Order's Target Repos (${API} and ${WEB}).`);
  });

  it("files a lesson about the contract between two repos under the Brain's cross-repo decisions, naming both repos", async () => {
    const { ports, foreman, orderId, order, retro } = await inRetro();

    await ports.agentRunner.propose(retro.runId, {
      kind: "decision",
      repos: [API, WEB],
      title: "The export endpoint streams CSV",
      text: "GET /export answers text/csv; web never parses JSON from it.",
    });
    await ports.agentRunner.propose(retro.runId, { kind: "decision", repos: [API, "kobikis/elsewhere"], title: "Elsewhere", text: "Not ours." });
    await ports.agentRunner.finish(retro.runId, "## Retro\n\nIt went smoothly.");

    const [decision, ...others] = lessonItems(foreman, orderId);
    expect(others).toEqual([]);
    expect(decision).toMatchObject({ title: "Approve a new cross-repo decision: The export endpoint streams CSV", proposal: { repos: [API, WEB] } });
    expect(order().conversation.map((message) => message.text)).toContain(
      `Ignored a Brain change from the RETRO Run: the decision names kobikis/elsewhere, which isn't one of the Order's Target Repos (${API} and ${WEB}).`,
    );
    await foreman.execute({ type: "ResolveInboxItem", itemId: decision!.id, decision: "approve", from: "ui" });

    const path = (await ports.brainStore.list("decisions")).find((candidate) => candidate !== "decisions/index.md")!;
    expect(path).toMatch(/^decisions\/\d{4}-the-export-endpoint-streams-csv\.md$/);
    const page = (await ports.brainStore.read(path))!;
    expect(page).toContain(`- Repos: [${API}](../repos/${API}.md), [${WEB}](../repos/${WEB}.md)`);
    expect(page).toContain("GET /export answers text/csv; web never parses JSON from it.");
  });

  it("asks the Retro Run to name the repo of each repo lesson, and to propose a contract lesson as a cross-repo decision", async () => {
    const { retro } = await inRetro();
    const { prompt } = retro.request;

    expect(prompt).toContain(`- Target Repos: ${API} and ${WEB}`);
    expect(prompt).toContain(`"scope": "repo", "repo": "${API}"`);
    expect(prompt).toContain('<brain-proposal>{"kind": "decision", "repos": [');
  });
});


describe("a multi-repo Order's Dossier", () => {
  it("names every Target Repo, and is listed on each repo's Brain page", async () => {
    const { ports, order, dossier } = await multiRepoOrder();

    const page = await dossier();
    expect(page).toContain(`- Target Repos: [${API}](https://github.com/${API}) (Brain page: [${API}](../repos/${API}.md)), [${WEB}](https://github.com/${WEB}) (Brain page: [${WEB}](../repos/${WEB}.md))`);
    for (const repo of [API, WEB]) {
      expect(await ports.brainStore.read(`repos/${repo}.md`)).toContain(`](../../${order().dossier})`);
    }
  });
});
