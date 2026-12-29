import { describe, expect, it } from "vitest";
import { createForeman, type MergeGateItem } from "./index.ts";
import { CANNED_RUN_RECIPE, cannedVerdict, createFakePorts, FakeClock, InMemoryEventLog, InMemoryTracker } from "./fakes/index.ts";

// Spec #200, ticket #212: a multi-repo Order is verified with all its Target
// Repos running together, and Holdout Scenarios name the repos they need, so
// a scenario needing several repos is kept once in the Brain and re-checked by
// later Orders on any of them.

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const AUTH = "kobikis/turncall-auth";
const RUN_RECIPE = "docs/agents/run-recipe.md";
const CROSS_REPO_SUITE = "holdout/cross-repo.md";

/** Web's Run Recipe: the canned one, plus a Companions section of `companions`. */
function webRecipe(companions: string): string {
  return `${CANNED_RUN_RECIPE}\n## Companions\n\nThe dev server proxies /api to the api.\n\n${companions}\n`;
}

/** A backend's Run Recipe whose app listens on `port`. */
function serviceRecipe(port: number): string {
  return [
    "## Boot",
    "",
    "```sh",
    `uv run uvicorn app.main:app --port ${port}`,
    "```",
    "",
    "## Seed",
    "",
    "None.",
    "",
    "## Health check",
    "",
    `\`curl -fsS http://127.0.0.1:${port}/health\` succeeds within 90 seconds.`,
    "",
  ].join("\n");
}

const CLICK_EXPORT = "Clicking Export on a call downloads a CSV of its turns.";
const API_ONLY = "GET /export without a call id answers 400.";
const WEB_ONLY = "The Export button is greyed out while a call is still live.";

/** The grilling PM's last words with `scenarios` as its Holdout Scenarios block. */
function grillingEnd(scenarios: unknown): string {
  return ["That's everything.", "<holdout-scenarios>", JSON.stringify(scenarios), "</holdout-scenarios>"].join("\n");
}

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

/** A Foreman on fakes where each repo has its own tracker, as on GitHub, web's Run Recipe naming the api on port 8000 (and `webCompanions` besides). */
function factory({ webCompanions = `- ${API}: port 8000`, webDocs = "", apiDocs = "" }: { webCompanions?: string; webDocs?: string; apiDocs?: string } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  ports.repoHost.writeFile(WEB, RUN_RECIPE, webRecipe(webCompanions) + webDocs);
  ports.repoHost.writeFile(API, RUN_RECIPE, serviceRecipe(8000) + apiDocs);
  ports.repoHost.writeFile(AUTH, RUN_RECIPE, serviceRecipe(9000));
  const trackers = new Map<string, InMemoryTracker>();
  const trackerFor = (repo: string): InMemoryTracker => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor }, { settings: { maxOpenOrdersPerRepo: 5 } });
  return { ports, foreman, trackerFor };
}
type Factory = ReturnType<typeof factory>;

function runsOf({ ports }: Factory, orderId: string) {
  return ports.agentRunner.runs.filter((run) => run.request.orderId === orderId);
}

/** Places an Order on `targetRepos`, grills it with `scenarios`, approves its spec and builds one Ticket per repo, so it reaches Verifying. */
async function verifying(context: Factory, targetRepos: readonly string[], scenarios: unknown, request = "Export a call as CSV") {
  const { ports, foreman } = context;
  const started = await foreman.execute({ type: "StartOrder", request, targetRepos });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const last = () => runsOf(context, orderId).at(-1)!;
  await ports.agentRunner.finish(last().runId, grillingEnd(scenarios));
  await ports.agentRunner.finish(last().runId, "# Export\n\nAn export endpoint and a button.");
  const gate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
  const tickets = targetRepos.map((repo, index) => ({
    key: `T${index + 1}`,
    ...(targetRepos.length > 1 && { repo }),
    title: `${repo} part`,
    body: "Its side of the export.",
    roles: ["backend"],
    blockedBy: [],
  }));
  await ports.agentRunner.finish(last().runId, ticketsMessage(tickets));
  for (const ticket of order().tickets) {
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id.replace(/\W/g, "-")}`;
    const sha = await ports.repo.commit(ticket.targetRepo, branch, `Work on ${ticket.title}`, { [`src/export-${ticket.id.length}.ts`]: "done\n" }, order().integrationBranch);
    await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
  }
  const verifier = () => runsOf(context, orderId).filter((run) => run.request.role === "verifier").at(-1);
  return { orderId, order, verifier, last };
}

/** Takes an Order in Verifying to Closed: every scenario passes, every merge Gate is approved, the Retro ends. */
async function closed(context: Factory, at: Awaited<ReturnType<typeof verifying>>) {
  const { ports, foreman } = context;
  const verifier = at.verifier()!;
  await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
  for (let gate = openMergeGate(context, at.orderId); gate !== undefined; gate = openMergeGate(context, at.orderId)) {
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
  }
  await ports.agentRunner.finish(at.last().runId, "## Retro\n\nIt went smoothly.");
  if (at.order().phase !== "Closed") throw new Error(`The Order is ${at.order().phase}, not Closed`);
}

function openMergeGate({ foreman }: Factory, orderId: string): MergeGateItem | undefined {
  return foreman.inbox().find((item): item is MergeGateItem => item.kind === "MergeGate" && item.orderId === orderId);
}

describe("the Verifier of a multi-repo Order", () => {
  it("works in the repo no other names as a Companion, with every other Target Repo running beside it from the Integration Branch", async () => {
    const context = factory();
    const { verifier, order } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);

    const request = verifier()!.request;
    expect(request.targetRepo).toBe(WEB);
    expect(request.baseBranch).toBe(order().integrationBranch);
    expect(request.companions).toEqual([
      expect.objectContaining({ repo: API, ref: order().integrationBranch, port: 8000, boot: expect.objectContaining({ boot: "uv run uvicorn app.main:app --port 8000" }) }),
    ]);
    expect(request.prompt).toContain(`on ${WEB}, Verifying round 1`);
    expect(request.prompt).toContain(`${API} is already running beside you, on localhost:8000 (from its branch ${order().integrationBranch})`);
  });

  it("starts a Companion repo the Order doesn't change from its default branch", async () => {
    const context = factory({ webCompanions: `- ${API}: port 8000\n- ${AUTH}: port 9000` });
    const { verifier, order } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);

    const companions = verifier()!.request.companions!;
    expect(companions.map(({ repo, port }) => [repo, port])).toEqual([
      [API, 8000],
      [AUTH, 9000],
    ]);
    expect(companions[0]!.ref).toBe(order().integrationBranch);
    expect(companions[1]).not.toHaveProperty("ref");
  });

  it("gives a Companion the Order changes its own Sync step, and one on its default branch none", async () => {
    const context = factory({ webCompanions: `- ${API}: port 8000\n- ${AUTH}: port 9000` });
    const packages = "\n## Warm\n\n`uv sync --frozen`\n\n## Warm inputs\n\n- `uv.lock`\n\n## Sync\n\n`uv sync --frozen`\n";
    context.ports.repoHost.writeFile(API, RUN_RECIPE, `${serviceRecipe(8000)}\n${packages}`);
    context.ports.repoHost.writeFile(AUTH, RUN_RECIPE, `${serviceRecipe(9000)}\n${packages}`);
    const { verifier } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);

    const [api, auth] = verifier()!.request.companions!;
    expect(api!.sync).toEqual({ command: "uv sync --frozen", timeoutSeconds: 300, inputs: ["uv.lock"] });
    expect(auth).not.toHaveProperty("sync");
  });

  it("starts what any Target Repo's Run Recipe names, and works in the first repo when it is the one named", async () => {
    const context = factory();
    // Web listed first this time: still the repo the Verifier works in, as nothing names it.
    const { verifier, order } = await verifying(context, [WEB, API], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);

    const request = verifier()!.request;
    expect(request.targetRepo).toBe(WEB);
    expect(request.companions!.map(({ repo, ref }) => [repo, ref])).toEqual([[API, order().integrationBranch]]);
  });

  it("can't start a Target Repo no Run Recipe names with a port, and says so instead of failing", async () => {
    const context = factory({ webCompanions: "None." });
    const { verifier, order } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);

    const request = verifier()!.request;
    // Neither names the other: the Verifier works in the first repo, as for a one-repo Order.
    expect(request.targetRepo).toBe(API);
    expect(request).not.toHaveProperty("companions");
    const said = `${WEB} isn't running beside the Verifier: no Run Recipe of the repos it checks names it under ## Companions with a port. Name it in the Companions section of the repo that calls it to have it started.`;
    expect(order().conversation.map((message) => message.text)).toContain(said);
    expect(request.prompt).toContain(`${WEB} isn't running`);
  });

  it("files a fix Ticket in the repo the Verifier names", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { verifier, order } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);
    expect(verifier()!.request.prompt).toContain(`"repo"`);

    const verdict = [
      { scenario: "boot", passed: true, evidence: "Booted." },
      { scenario: "H1", passed: false, evidence: "No CSV.", fix: { title: "Serve the CSV with a download header", body: "Set Content-Disposition.", roles: ["backend"], repo: API } },
      { scenario: "H2", passed: true, evidence: "400." },
      { scenario: "H3", passed: false, evidence: "Clickable.", fix: { title: "Grey out Export while live", body: "Disable it.", roles: ["frontend"], repo: WEB } },
    ];
    await ports.agentRunner.finish(verifier()!.runId, "```json\n" + JSON.stringify(verdict) + "\n```");

    const fixes = order().tickets.filter((ticket) => ticket.fixesVerifyingRound === 1);
    expect(fixes.map((ticket) => [ticket.title, ticket.targetRepo])).toEqual([
      ["Serve the CSV with a download header", API],
      ["Grey out Export while live", WEB],
    ]);
    // Each in its own repo's tracker, named as the Order names a Ticket of that repo.
    expect(fixes[1]!.id).toMatch(new RegExp(`^${WEB}#\\d+$`));
    expect(await context.trackerFor(WEB).getTicket(fixes[1]!.id.split("#")[1]!)).toMatchObject({ title: "Grey out Export while live" });
    expect(foreman.orders().find((candidate) => candidate.id === order().id)!.phase).toBe("Building");
  });
});

describe("the Verifier's docs check of a multi-repo Order", () => {
  const docs = (glob: string) => `\n## Docs\n\n- docs: ${glob}\n`;

  it("covers each repo the Order changes: its own checkout's, and the others' in read-only copies of their Integration Branches", async () => {
    const context = factory({ webDocs: docs("docs/**"), apiDocs: docs("api-docs/**") });
    const { ports } = context;
    const { verifier, order } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);

    const request = verifier()!.request;
    expect(request.targetRepo).toBe(WEB);
    expect(request.prompt).toContain("4. One standing check, for each repo the Order changes");
    expect(request.prompt).toContain("   - In your checkout: the user docs (docs/**).");
    expect(request.prompt).toContain(`   - ${API}, read-only at /home/agent/repos/${API} (its Integration Branch): the user docs (api-docs/**).`);
    expect(request.readOnlyRepos).toEqual([{ repo: API, branch: order().integrationBranch, commit: ports.repo.tipOf(API, order().integrationBranch!) }]);
  });

  it("of a later one-repo Order checks that repo's docs though the Verifier works in another", async () => {
    const context = factory({ webDocs: docs("docs/**"), apiDocs: docs("api-docs/**") });
    await closed(context, await verifying(context, [API, WEB], [CLICK_EXPORT, { text: API_ONLY, repos: [API] }, { text: WEB_ONLY, repos: [WEB] }]));

    const later = await verifying(context, [API], ["A one.", "A two.", "A three."], "Page the call list");
    const request = later.verifier()!.request;
    expect(request.targetRepo).toBe(WEB);
    expect(request.prompt).toContain(`   - ${API}, read-only at /home/agent/repos/${API} (its Integration Branch): the user docs (api-docs/**).`);
    // Web's docs aren't the Order's to change.
    expect(request.prompt).not.toContain("the user docs (docs/**)");
    expect(request.prompt).not.toContain("In your checkout:");
    expect(request.readOnlyRepos!.map(({ repo }) => repo)).toEqual([API]);
  });

  it("stays one repo's for a one-repo Order", async () => {
    const context = factory({ webDocs: docs("docs/**") });
    const { verifier } = await verifying(context, [WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);

    const request = verifier()!.request;
    expect(request.prompt).toContain("4. One standing check: read the user docs (docs/**) and judge");
    expect(request).not.toHaveProperty("readOnlyRepos");
  });
});

describe("Holdout Scenarios of a multi-repo Order", () => {
  it("name the repos they need, every repo of the Order when the PM names none", async () => {
    const context = factory();
    const { ports } = context;
    const { order } = await verifying(context, [API, WEB], [CLICK_EXPORT, { text: API_ONLY, repos: [API] }, { text: WEB_ONLY, repos: [WEB] }]);

    const page = (await ports.brainStore.read(order().holdout!.path))!;
    expect(page).toContain(`## H1\n\nRepos: ${API}, ${WEB}\n\n${CLICK_EXPORT}`);
    expect(page).toContain(`## H2\n\nRepos: ${API}\n\n${API_ONLY}`);
    expect(page).toContain(`## H3\n\nRepos: ${WEB}\n\n${WEB_ONLY}`);
  });

  it("are refused when one names a repo outside the Order", async () => {
    const context = factory();
    const { order } = await verifying(context, [API, WEB], [CLICK_EXPORT, { text: API_ONLY, repos: [AUTH] }, WEB_ONLY]);

    expect(order().holdout).toBeUndefined();
    expect(order().conversation.map((message) => message.text)).toContain(
      `The PM's Holdout Scenarios weren't kept: scenario 2 names ${AUTH}, which isn't one of the Order's Target Repos.`,
    );
  });

  it("are asked for with the repos each needs only when the Order has several", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const multi = await foreman.execute({ type: "StartOrder", request: "Export a call", targetRepos: [API, WEB] });
    const single = await foreman.execute({ type: "StartOrder", request: "Fix the footer", targetRepo: WEB });
    if (!multi.ok || !single.ok) throw new Error("not started");
    const grilling = (orderId: string) => ports.agentRunner.runs.find((run) => run.request.orderId === orderId)!.request.prompt;

    expect(grilling(multi.orderId)).toContain(`"repos": ["${API}"]`);
    expect(grilling(single.orderId)).not.toContain(`"repos"`);
  });

  it("join the Holdout Suites at the Retro: a cross-repo scenario once, under the cross-repo suite, and a one-repo scenario in its repo's", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const at = await verifying(context, [API, WEB], [CLICK_EXPORT, { text: API_ONLY, repos: [API] }, { text: WEB_ONLY, repos: [WEB] }]);
    await closed(context, at);

    const cross = (await ports.brainStore.read(CROSS_REPO_SUITE))!;
    expect(cross.split(CLICK_EXPORT)).toHaveLength(2);
    expect(cross).toContain(`Repos: ${API}, ${WEB}`);
    const apiSuite = (await ports.brainStore.read(`holdout/repos/${API}.md`))!;
    const webSuite = (await ports.brainStore.read(`holdout/repos/${WEB}.md`))!;
    expect(apiSuite).toContain(API_ONLY);
    expect(apiSuite).not.toContain(CLICK_EXPORT);
    expect(webSuite).toContain(WEB_ONLY);
    expect(webSuite).not.toContain(CLICK_EXPORT);
    expect(at.order().conversation.at(-1)!.text).toBe(
      `Order closed. Its Dossier is final and frozen. 3 Holdout Scenarios joined the Holdout Suites of ${API} and ${WEB}.`,
    );
    // Hidden from agents like every Holdout Scenario.
    expect((await foreman.search("Export call downloads CSV turns")).map((hit) => hit.path).filter((path) => path.startsWith("holdout/"))).toEqual([]);
  });
});

describe("a cross-repo Holdout Scenario", () => {
  const LATER = ["The api answers 404 for an unknown call.", "The api lists calls newest first.", "The api pages calls by 50."];

  it("is re-checked by a later Order on the api alone, the Verifier working in web from its default branch", async () => {
    const context = factory();
    const { ports } = context;
    await closed(context, await verifying(context, [API, WEB], [CLICK_EXPORT, { text: API_ONLY, repos: [API] }, { text: WEB_ONLY, repos: [WEB] }]));

    const later = await verifying(context, [API], LATER, "Page the call list");
    const request = later.verifier()!.request;
    expect(request.targetRepo).toBe(WEB);
    expect(request).not.toHaveProperty("baseBranch");
    expect(request.companions!.map(({ repo, ref }) => [repo, ref])).toEqual([[API, later.order().integrationBranch]]);
    expect(request.prompt).toContain(`S1: ${API_ONLY}`);
    expect(request.prompt).toContain(`S2: ${CLICK_EXPORT}`);
    expect(request.prompt).not.toContain(WEB_ONLY);
    expect(request.prompt).toContain(`from its default branch`);
    // Only the Verifier sees it.
    for (const run of runsOf(context, later.orderId).filter((candidate) => candidate.request.role !== "verifier")) {
      expect(run.request.prompt).not.toContain(CLICK_EXPORT);
    }
    // And its verdict lands like any other.
    await ports.agentRunner.finish(later.verifier()!.runId, cannedVerdict(request.prompt));
    expect(later.order().holdout!.rounds[0]!.results!.map((result) => result.scenarioId)).toEqual(["H1", "H2", "H3", "S1", "S2"]);
  });

  it("is re-checked by a later Order on web alone, with the api from its default branch", async () => {
    const context = factory();
    await closed(context, await verifying(context, [API, WEB], [CLICK_EXPORT, { text: API_ONLY, repos: [API] }, { text: WEB_ONLY, repos: [WEB] }]));

    const later = await verifying(context, [WEB], ["Web shows calls.", "Web pages calls.", "Web sorts calls."], "Page the calls page");
    const request = later.verifier()!.request;
    expect(request.targetRepo).toBe(WEB);
    expect(request.baseBranch).toBe(later.order().integrationBranch);
    expect(request.companions!.map(({ repo }) => repo)).toEqual([API]);
    expect(request.companions![0]).not.toHaveProperty("ref");
    expect(request.prompt).toContain(`S1: ${WEB_ONLY}`);
    expect(request.prompt).toContain(`S2: ${CLICK_EXPORT}`);
    expect(request.prompt).not.toContain(API_ONLY);
  });

  it("is withheld from a fix Ticket that quotes it", async () => {
    const context = factory();
    const { ports } = context;
    await closed(context, await verifying(context, [API, WEB], [CLICK_EXPORT, { text: API_ONLY, repos: [API] }, { text: WEB_ONLY, repos: [WEB] }]));
    const later = await verifying(context, [API], LATER, "Page the call list");

    const verdict = [
      { scenario: "boot", passed: true, evidence: "Booted." },
      ...["H1", "H2", "H3", "S1"].map((scenario) => ({ scenario, passed: true, evidence: "Fine." })),
      { scenario: "S2", passed: false, evidence: "Broken.", fix: { title: "Fix the export", body: `${CLICK_EXPORT} It doesn't any more.`, roles: ["backend"] } },
    ];
    await ports.agentRunner.finish(later.verifier()!.runId, "```json\n" + JSON.stringify(verdict) + "\n```");

    const fix = later.order().tickets.at(-1)!;
    expect(fix.targetRepo).toBe(API);
    const filed = await context.trackerFor(API).getTicket(fix.id);
    expect(filed!.body).toContain("[withheld]");
    expect(filed!.body).not.toContain("downloads a CSV of its turns");
  });
});

describe("Holdout Scenarios saved before Orders had several repos", () => {
  it("stay in their one repo's suite", async () => {
    const context = factory();
    const { ports } = context;
    await ports.brainStore.commit({
      message: "An old suite",
      pages: [{ path: `holdout/repos/${API}.md`, content: `# Holdout Suite: ${API}\n\n## S1 (from Order 12345678, H1)\n\nThe api answers 200 on /health.\n` }],
    });

    const onApi = await verifying(context, [API], ["A one.", "A two.", "A three."], "Api work");
    expect(onApi.verifier()!.request.prompt).toContain("S1: The api answers 200 on /health.");
    expect(onApi.verifier()!.request.targetRepo).toBe(API);
    const onWeb = await verifying(context, [WEB], ["W one.", "W two.", "W three."], "Web work");
    expect(onWeb.verifier()!.request.prompt).not.toContain("The api answers 200 on /health.");
  });
});

const WEB_SECRET = ["web", "dev", "SUPERVISOR_MUST_NOT_SEE"].join("_");
const AUTH_SECRET = ["auth", "dev", "SUPERVISOR_MUST_NOT_SEE"].join("_");

/** A factory where web's Run Recipe needs WEB_KEY and names the api and auth as Companions, and auth's needs AUTH_KEY, each with a dev value. */
function factoryWithSecrets() {
  const context = factory();
  const { ports } = context;
  const secrets = (name: string) => `## Required secrets\n\n- \`${name}\`: a key. Dev value: a test key.\n`;
  ports.repoHost.writeFile(WEB, RUN_RECIPE, webRecipe(`- ${API}: port 8000\n- ${AUTH}: port 9000`).replace("## Required secrets\n\nNone.\n", secrets("WEB_KEY")));
  ports.repoHost.writeFile(AUTH, RUN_RECIPE, `${serviceRecipe(9000)}\n${secrets("AUTH_KEY")}`);
  ports.secretStore.set({ targetRepo: WEB, name: "WEB_KEY", tier: "dev" }, WEB_SECRET);
  ports.secretStore.set({ targetRepo: AUTH, name: "AUTH_KEY", tier: "dev" }, AUTH_SECRET);
  return context;
}

describe("what the Supervisor never sees of a multi-repo Order", () => {
  it("is any dev secret value of the repo the Verifier works in or of a Companion repo it starts", async () => {
    const context = factoryWithSecrets();
    const { ports } = context;
    const { verifier } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);
    const run = verifier()!;
    expect(run.request.targetRepo).toBe(WEB);
    expect(run.request.secrets).toEqual({ WEB_KEY: WEB_SECRET });

    await ports.agentRunner.progress(run.runId, { kind: "text", text: `Booted with ${WEB_SECRET} and auth on ${AUTH_SECRET}.` });
    await ports.clock.advance(3 * 60_000);

    const requests = ports.supervisor.requests.filter((request) => request.runId === run.runId);
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain(WEB_SECRET);
    expect(JSON.stringify(requests)).not.toContain(AUTH_SECRET);
  });
});

describe("a multi-repo Order's Verifier waiting on the owner across a restart", () => {
  it("gets the dev secrets of the repo it works in again, not those of the Order's first repo", async () => {
    const context = factoryWithSecrets();
    const { ports, trackerFor } = context;
    const { verifier } = await verifying(context, [API, WEB], [CLICK_EXPORT, API_ONLY, WEB_ONLY]);
    const run = verifier()!;
    await ports.agentRunner.ask(run.runId, [{ question: "Which account should I sign in with?" }]);

    ports.agentRunner.restart();
    const restarted = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog(), trackerFor }, { settings: { maxOpenOrdersPerRepo: 5 } });
    await restarted.ready();

    expect(ports.agentRunner.reattached).toEqual([{ runId: run.runId, secrets: { WEB_KEY: WEB_SECRET } }]);
  });
});
