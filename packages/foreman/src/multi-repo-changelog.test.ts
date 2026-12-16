import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, InMemoryTracker, ScriptedAssistant } from "./fakes/index.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const SPEC = "# Export orders as CSV\n\nAn export endpoint in the api, and a button in web that calls it.";

const SCENARIOS = [
  "Clicking Export on the orders page downloads a CSV of the orders.",
  "The api's GET /export returns the orders as CSV.",
  "An empty orders list exports a CSV with only its header row.",
];

const EXPORT_TICKETS = [
  { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["backend"], blockedBy: [] },
  { key: "W1", repo: WEB, title: "Export button", body: "A button that calls /export.", roles: ["frontend"], blockedBy: ["A1"] },
];

/**
 * A multi-repo Order (api, then web) whose repos' Run Recipes end with the
 * Docs sections `docs` gives (null: none), building one Ticket in each repo, each
 * repo with a tracker of its own. `build()` lands both Tickets.
 */
async function building(docs: Record<string, string | null>, tickets: unknown = EXPORT_TICKETS) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  for (const repo of [API, WEB]) {
    const recipe = (await ports.repoHost.readFile(repo, ONBOARDING_FILES.runRecipe)) ?? "";
    const section = docs[repo] ?? null;
    if (section !== null) ports.repoHost.writeFile(repo, ONBOARDING_FILES.runRecipe, `${recipe}\n\n${section}`);
  }
  const trackers = new Map<string, InMemoryTracker>();
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor });
  const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
  if (!started.ok) throw new Error(started.error);
  const latest = () => ports.agentRunner.runs.at(-1)!;
  await ports.agentRunner.finish(latest().runId, ["Done.", "", "<holdout-scenarios>", JSON.stringify(SCENARIOS), "</holdout-scenarios>"].join("\n"));
  await ports.agentRunner.finish(latest().runId, SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(latest().runId, ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const integration = () => order().integrationBranch!;
  const said = () => order().conversation.map((message) => message.text);
  const changelogRuns = () => ports.agentRunner.runs.filter((run) => run.request.role === "changelog");
  const changelogRun = (repo: string) => changelogRuns().find((run) => run.request.targetRepo === repo)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  /** Each Ticket's Implementer commits a file in its own repo, named for the Ticket, and its Reviewers pass it. */
  async function build() {
    for (const index of order().tickets.keys()) {
      // Read afresh: a blocked Ticket's Run starts once its blocker lands.
      const { title, targetRepo, runId } = order().tickets[index]!;
      const branch = `factory/${title.replaceAll(" ", "-")}`;
      const sha = await ports.repo.commit(targetRepo, branch, `${title} work`, { [`src/${title.replaceAll(" ", "-")}.txt`]: title }, integration());
      await ports.agentRunner.finishReviewed(runId!, `${title} done.`, { branch, commits: [sha] });
    }
  }
  /** `repo`'s changelog Run commits its entry on its own branch and finishes. */
  async function writeEntry(repo: string, path = "CHANGELOG.md") {
    const run = changelogRun(repo);
    const branch = `factory/changelog-${run.runId}`;
    const sha = await ports.repo.commit(repo, branch, "Changelog: CSV export", { [path]: `## Unreleased\n\n- ${repo} exports CSV.\n` }, integration());
    await ports.agentRunner.finish(run.runId, "Wrote the entry.", { branch, commits: [sha] });
  }
  return { ports, foreman, order, integration, said, latest, changelogRuns, changelogRun, build, writeEntry };
}

const CHANGELOG = "## Docs\n\n- changelog: CHANGELOG.md\n";

describe("a multi-repo Order's changelog entries", () => {
  it("are written by one changelog Run per repo whose Run Recipe names a changelog, each on that repo's Integration Branch with that repo's Tickets", async () => {
    const { ports, integration, changelogRuns, changelogRun, build, said } = await building({ [API]: CHANGELOG, [WEB]: "## Docs\n\n- changelog: docs/changes.md (at the top)\n" });

    await build();

    expect(changelogRuns()).toHaveLength(2);
    expect(ports.agentRunner.runs.some((run) => run.request.role === "verifier")).toBe(false);
    const api = changelogRun(API).request;
    expect(api).toMatchObject({ targetRepo: API, baseBranch: integration(), editablePaths: ["CHANGELOG.md"] });
    expect(api.prompt).toContain(SPEC);
    expect(api.prompt).toContain("Export endpoint");
    expect(api.prompt).not.toContain("Export button");
    expect(api.prompt).toMatch(/[0-9a-f]{7,} Export endpoint work/);
    expect(api.prompt).not.toContain("Export button work");
    const web = changelogRun(WEB).request;
    expect(web).toMatchObject({ targetRepo: WEB, baseBranch: integration(), editablePaths: ["docs/changes.md"] });
    expect(web.prompt).toContain("at the top");
    expect(web.prompt).toContain("Export button");
    expect(web.prompt).not.toContain("Export endpoint");
    expect(said()).toContain(`A changelog Run writes ${API}'s entry in CHANGELOG.md before Verifying.`);
    expect(said()).toContain(`A changelog Run writes ${WEB}'s entry in docs/changes.md before Verifying.`);
  });

  it("land each on its own repo's Integration Branch, and Verifying starts once both are written", async () => {
    const { ports, order, integration, said, latest, build, writeEntry } = await building({ [API]: CHANGELOG, [WEB]: CHANGELOG });
    await build();

    await writeEntry(API);

    expect(ports.repo.fileAt(API, integration(), "CHANGELOG.md")).toContain(`${API} exports CSV`);
    expect(ports.repo.fileAt(WEB, integration(), "CHANGELOG.md")).toBeUndefined();
    expect(said()).toContain(`${API}'s changelog entry is on its Integration Branch, in CHANGELOG.md.`);
    expect(ports.agentRunner.runs.some((run) => run.request.role === "verifier")).toBe(false);

    await writeEntry(WEB);

    expect(ports.repo.fileAt(WEB, integration(), "CHANGELOG.md")).toContain(`${WEB} exports CSV`);
    expect(ports.repo.fileAt(API, integration(), "CHANGELOG.md")).toContain(`${API} exports CSV`);
    expect(order().changelogs).toEqual([
      expect.objectContaining({ targetRepo: API, path: "CHANGELOG.md", state: "written" }),
      expect.objectContaining({ targetRepo: WEB, path: "CHANGELOG.md", state: "written" }),
    ]);
    expect(order().changelog).toBeUndefined();
    expect(latest().request.role).toBe("verifier");
  });

  it("are written only for the repos whose Run Recipe names a changelog", async () => {
    const { ports, order, latest, changelogRuns, build, writeEntry } = await building({ [API]: null, [WEB]: CHANGELOG });
    await build();

    expect(changelogRuns().map((run) => run.request.targetRepo)).toEqual([WEB]);

    await writeEntry(WEB);

    expect(order().changelogs).toEqual([expect.objectContaining({ targetRepo: WEB, state: "written" })]);
    expect(latest().request.role).toBe("verifier");
    expect(ports.agentRunner.runs.filter((run) => run.request.role === "changelog")).toHaveLength(1);
  });

  it("aren't written for a repo the Order has no Tickets in", async () => {
    const { changelogRuns, build } = await building({ [API]: CHANGELOG, [WEB]: CHANGELOG }, [
      { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["backend"], blockedBy: [] },
      { key: "A2", repo: API, title: "Export button", body: "Really an api change.", roles: ["backend"], blockedBy: [] },
    ]);

    await build();

    expect(changelogRuns().map((run) => run.request.targetRepo)).toEqual([API]);
  });

  it("start the Verifier at once when no repo's Run Recipe names a changelog", async () => {
    const { order, latest, changelogRuns, build } = await building({ [API]: null, [WEB]: "## Docs\n\n- docs: docs/**/*.md\n" });

    await build();

    expect(changelogRuns()).toHaveLength(0);
    expect(latest().request.role).toBe("verifier");
    expect(order().changelogs).toBeUndefined();
  });

  it("don't hold the other repo or the Order up when one repo's Run fails: that repo's entry is missing", async () => {
    const { ports, order, said, latest, changelogRun, build, writeEntry } = await building({ [API]: CHANGELOG, [WEB]: CHANGELOG });
    await build();

    await ports.agentRunner.fail(changelogRun(API).runId, "The changelog Run may change only CHANGELOG.md, but its commits changed README.md.");

    expect(said()).toContainEqual(expect.stringMatching(new RegExp(`^${API} has no changelog entry in CHANGELOG\\.md: the changelog Run failed: .*README\\.md`)));
    expect(ports.agentRunner.runs.some((run) => run.request.role === "verifier")).toBe(false);

    await writeEntry(WEB);

    expect(order().changelogs).toEqual([
      expect.objectContaining({ targetRepo: API, state: "missing" }),
      expect.objectContaining({ targetRepo: WEB, state: "written" }),
    ]);
    expect(latest().request.role).toBe("verifier");
  });

  it("count each Run's Cost under its repo", async () => {
    const { order, changelogRun, build } = await building({ [API]: CHANGELOG, [WEB]: CHANGELOG });
    await build();

    for (const repo of [API, WEB]) {
      expect(order().runs.find((run) => run.id === changelogRun(repo).runId)).toMatchObject({ role: "changelog", targetRepo: repo });
    }
  });

  it("start again after a restart, each repo's that lost its Run, while the Verifier waits", async () => {
    const { ports, order: before, changelogRun, build, writeEntry } = await building({ [API]: CHANGELOG, [WEB]: CHANGELOG });
    await build();
    await writeEntry(API);
    const lost = changelogRun(WEB).runId;

    ports.agentRunner.restart();
    const foreman = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() });
    await foreman.ready();

    const roles = ports.agentRunner.runs.map((run) => run.request.role);
    expect(roles).not.toContain("verifier");
    const again = ports.agentRunner.runs.at(-1)!;
    expect(again.request).toMatchObject({ role: "changelog", targetRepo: WEB });
    expect(again.runId).not.toBe(lost);
    const order = foreman.orders().find((candidate) => candidate.id === before().id)!;
    expect(order.changelogs).toEqual([
      expect.objectContaining({ targetRepo: API, state: "written" }),
      expect.objectContaining({ targetRepo: WEB, state: "writing", runId: again.runId }),
    ]);
  });
});
