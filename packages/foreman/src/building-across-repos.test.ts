import { describe, expect, it } from "vitest";
import { createForeman, orderStatus, orderStatusText, readOnlyRepoPath } from "./index.ts";
import { createFakePorts, InMemoryTracker } from "./fakes/index.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const RECIPE_PATH = "docs/agents/run-recipe.md";

const recipe = (test: string, diffCheck: string) =>
  ["# Run Recipe", "", "## Test", "", "```sh", test, "```", "", "## Diff check", "", diffCheck].join("\n");

/** What a Ticketing Run ends with: Tickets as a JSON block, blockers first. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

/**
 * A multi-repo Order (api first, then web, unless `targetRepos` says
 * otherwise) building `tickets`, cut by its Ticketing Run. Each repo has a
 * tracker of its own, as on GitHub, and each sees the other's Tickets for blockers.
 */
async function building(tickets: unknown, targetRepos: readonly string[] = [API, WEB]) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  ports.repoHost.writeFile(API, RECIPE_PATH, recipe("npm test", "- new file lines: 300"));
  ports.repoHost.writeFile(WEB, RECIPE_PATH, recipe("make check", "- new file lines: 50"));
  const trackers = new Map<string, InMemoryTracker>();
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor });
  const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos });
  if (!started.ok) throw new Error(started.error);
  const latestRun = () => ports.agentRunner.runs.at(-1)!;
  await ports.agentRunner.finish(latestRun().runId);
  await ports.agentRunner.finish(latestRun().runId, "# Export orders as CSV\n\nAn export endpoint in the api, and a button in web that calls it.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(latestRun().runId, ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  const implementer = (title: string) => request(ticket(title).runId!);
  const integration = () => order().integrationBranch!;
  return { ports, foreman, order, ticket, request, implementer, integration };
}

const EXPORT_TICKETS = [
  { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["backend"], blockedBy: [] },
  { key: "W1", repo: WEB, title: "Export button", body: "A button that calls /export.", roles: ["frontend"], blockedBy: ["A1"] },
];

describe("a multi-repo Order's Integration Branches", () => {
  it("are cut in every Target Repo, under the Order's one name, when its first Ticket starts", async () => {
    const { ports, ticket, integration } = await building(EXPORT_TICKETS);

    expect(ticket("Export endpoint").state).toBe("Running");
    expect(ticket("Export button").state).toBe("Blocked");
    expect(ports.repo.branches(API)).toContain(integration());
    expect(ports.repo.branches(WEB)).toContain(integration());
  });
});

describe("an Implementer of a multi-repo Order", () => {
  it("works in its own repo and reads the others' Integration Branches read-only, pinned to their commit when its Run started", async () => {
    const { ports, implementer, integration } = await building(EXPORT_TICKETS);

    const api = implementer("Export endpoint");
    expect(api.targetRepo).toBe(API);
    expect(api.readOnlyRepos).toEqual([{ repo: WEB, branch: integration(), commit: ports.repo.tipOf(WEB, integration()) }]);
    expect(api.prompt).toContain(`${API} (the repo you are working in)`);
    expect(api.prompt).toContain(`- ${WEB}: ${readOnlyRepoPath(WEB)} (${integration()} at ${ports.repo.tipOf(WEB, integration())!.slice(0, 12)})`);
  });

  it("of a later Ticket reads what the earlier repo's Tickets landed there", async () => {
    const { ports, ticket, implementer, integration } = await building(EXPORT_TICKETS);
    const branch = "factory/api-work";
    const sha = await ports.repo.commit(API, branch, "Add /export", { "src/export.ts": "export handler\n" }, integration());
    await ports.agentRunner.finishReviewed(ticket("Export endpoint").runId!, "Added /export.", { branch, commits: [sha] });

    const web = implementer("Export button");
    expect(web.targetRepo).toBe(WEB);
    const landedAt = ports.repo.tipOf(API, integration());
    expect(web.readOnlyRepos).toEqual([{ repo: API, branch: integration(), commit: landedAt }]);
    expect(ports.repo.fileAt(API, integration(), "src/export.ts")).toBe("export handler\n");
  });

  it("is Diff-checked and finish-checked by its own repo's Run Recipe", async () => {
    const { ticket, ports, implementer, integration } = await building(EXPORT_TICKETS);
    const branch = "factory/api-work";
    const sha = await ports.repo.commit(API, branch, "Add /export", { "src/export.ts": "export handler\n" }, integration());
    await ports.agentRunner.finishReviewed(ticket("Export endpoint").runId!, "Added /export.", { branch, commits: [sha] });

    expect(implementer("Export endpoint").diffCheck?.maxNewFileLines).toBe(300);
    expect(implementer("Export endpoint").finishCheck?.command).toBe("npm test");
    expect(implementer("Export button").diffCheck?.maxNewFileLines).toBe(50);
    expect(implementer("Export button").finishCheck?.command).toBe("make check");
  });

  it("of a one-repo Order reads no other repo", async () => {
    const { implementer } = await building([EXPORT_TICKETS[0]], [API]);

    expect(implementer("Export endpoint")).not.toHaveProperty("readOnlyRepos");
    expect(implementer("Export endpoint").prompt).not.toContain("/home/agent/repos");
  });
});

describe("conflict passes of a multi-repo Order", () => {
  it("stay in the repo where the work conflicts, though the other repo's work changed the same path", async () => {
    const { ports, order, ticket, implementer, integration } = await building([
      { key: "A1", repo: API, title: "Api config", body: "Set the export flag.", roles: ["backend"], blockedBy: [] },
      { key: "W1", repo: WEB, title: "Web config", body: "Set the export flag.", roles: ["frontend"], blockedBy: [] },
      { key: "W2", repo: WEB, title: "Web config again", body: "Set it another way.", roles: ["frontend"], blockedBy: [] },
    ]);
    // Each Ticket's work, on a branch cut from its repo's Integration Branch before any of them lands.
    const work = async (repo: string, title: string, content: string) => {
      const branch = `factory/${title.replaceAll(" ", "-")}`;
      const sha = await ports.repo.commit(repo, branch, title, { "config.json": content }, integration());
      return () => ports.agentRunner.finishReviewed(ticket(title).runId!, `Did ${title}.`, { branch, commits: [sha] });
    };
    const api = await work(API, "Api config", '{"export":1}\n');
    const web = await work(WEB, "Web config", '{"export":true}\n');
    const webAgain = await work(WEB, "Web config again", '{"export":"yes"}\n');
    const firstPass = ticket("Web config again").runId!;

    await api();
    await web();
    await webAgain();

    expect(ticket("Api config").state).toBe("Done");
    expect(ticket("Web config").state).toBe("Done");
    const pass = implementer("Web config again");
    expect(ticket("Web config again").runId).not.toBe(firstPass);
    expect(pass).toMatchObject({ targetRepo: WEB, mergeAtStart: integration() });
    expect(pass.prompt).toContain("config.json");
    // Only the web Ticket's work conflicts with it; the api's change to the same path is in another repo.
    expect(order().runs.find((run) => run.id === ticket("Web config again").runId)?.conflictsWith).toEqual([ticket("Web config").id]);
    // An Implementer pass like any other: it reads the api as it stands now, with the api's work landed.
    expect(pass.readOnlyRepos).toEqual([{ repo: API, branch: integration(), commit: ports.repo.tipOf(API, integration()) }]);
    expect(ports.repo.fileAt(API, integration(), "config.json")).toBe('{"export":1}\n');
  });
});

describe("a multi-repo Order's status", () => {
  it("names each Ticket's repo in Now, Waiting on you and Next", async () => {
    const { ports, foreman, order, ticket } = await building([
      ...EXPORT_TICKETS,
      { key: "W2", repo: WEB, title: "Export help", body: "Say what the export holds.", roles: ["frontend"], blockedBy: [] },
    ]);
    await ports.agentRunner.ask(ticket("Export help").runId!, [{ question: "Which columns?" }]);

    const status = orderStatus(order(), foreman.inbox(), ports.clock.now());

    const apiTicket = `${API}#${ticket("Export endpoint").id}`;
    expect(status.now.map((run) => run.name)).toEqual([`Ticket ${apiTicket} · backend`]);
    expect(status.waitingOnYou.map((wait) => wait.title)).toEqual([`Answer the FRONTEND Implementer on Ticket ${WEB}#2: Export help`]);
    expect(status.next).toEqual([expect.objectContaining({ ticketId: `${WEB}#1`, blockedOn: `Waits for ${apiTicket} (working)` })]);
    const text = orderStatusText(order(), status);
    expect(text).toContain(`Order ${order().id.slice(0, 8)} "Export orders as CSV" on ${API} and ${WEB}: Building.`);
    expect(text).toContain(`- Ticket ${apiTicket} · backend, attempt 1: working for`);
    expect(text).toContain(`- ${WEB}#1 Export button: Waits for ${apiTicket} (working)`);
  });
});
