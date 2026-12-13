import { describe, expect, it } from "vitest";
import { createForeman, type Tracker } from "@software-factory/foreman";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "@software-factory/foreman/fakes";
import { FakeGitHub } from "./fake-github.ts";
import { GitHubTracker } from "./index.ts";

// The Foreman on each Target Repo's GitHub Issues, as the UI server wires it
// with real agents (FACTORY_TRACKER=github): through FakeGitHub, never GitHub.

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

/** One FakeGitHub per Target Repo, and a GitHubTracker on each, as `trackerFor` hands them out. */
function githubs() {
  const repos = new Map<string, FakeGitHub>();
  const trackers = new Map<string, Tracker>();
  const trackerFor = (targetRepo: string): Tracker => {
    if (!trackers.has(targetRepo)) {
      const github = new FakeGitHub(targetRepo);
      repos.set(targetRepo, github);
      trackers.set(targetRepo, new GitHubTracker({ repo: targetRepo, gh: github.gh }));
    }
    return trackers.get(targetRepo)!;
  };
  return { trackerFor, repo: (name: string) => repos.get(name)! };
}

describe("the Foreman on GitHub Issues", () => {
  it("publishes each Order's spec to its own Target Repo's issues, never the in-memory tracker", async () => {
    const github = githubs();
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman({ ...ports, trackerFor: github.trackerFor });
    await foreman.ready();

    for (const targetRepo of ["kobikis/app-one", "kobikis/app-two"]) {
      const started = await foreman.execute({ type: "StartOrder", request: `Dark mode for ${targetRepo}`, targetRepo });
      if (!started.ok) throw new Error(started.error);
    }
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2");
    await ports.agentRunner.finish("run-3", SPEC);
    await ports.agentRunner.finish("run-4", SPEC);

    expect(github.repo("kobikis/app-one").issue(1)).toMatchObject({ title: "Dark mode toggle", labels: ["ready-for-agent"] });
    expect(github.repo("kobikis/app-two").issue(1)).toMatchObject({ title: "Dark mode toggle", labels: ["ready-for-agent"] });
    expect(await ports.tracker.listTickets()).toEqual([]);
    expect(foreman.orders().map((order) => order.spec?.url)).toEqual([
      expect.stringContaining("kobikis/app-one/issues/1"),
      expect.stringContaining("kobikis/app-two/issues/1"),
    ]);
  });

  it("publishes a multi-repo Order's spec to its first Target Repo's issues only, and the spec Gate lists every repo", async () => {
    const github = githubs();
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman({ ...ports, trackerFor: github.trackerFor });
    await foreman.ready();
    const targetRepos = ["kobikis/turncall-builder-api", "kobikis/turncall-builder-web"];
    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", SPEC);

    expect(github.repo("kobikis/turncall-builder-api").issue(1)).toMatchObject({ title: "Dark mode toggle", labels: ["ready-for-agent"] });
    expect(await github.trackerFor("kobikis/turncall-builder-web").listTickets()).toEqual([]);
    expect(foreman.orders()[0]!.spec?.url).toContain("kobikis/turncall-builder-api/issues/1");
    expect(foreman.inbox()[0]).toMatchObject({ kind: "SpecGate", targetRepos });
  });

  it("after a restart, reconciles the checkpoint with GitHub, which wins", async () => {
    const github = githubs();
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman({ ...ports, trackerFor: github.trackerFor });
    await foreman.ready();
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/app-one" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    const tickets = ["Schema", "API"].map((title) => ({ key: title, title, body: `${title}.`, roles: ["backend"], blockedBy: [] }));
    await ports.agentRunner.finish("run-3", ticketsMessage(tickets));
    const building = foreman.orders()[0]!;
    const schema = building.tickets.find((ticket) => ticket.title === "Schema")!;
    expect(schema.state).toBe("Running");

    // While the factory is down, the owner closes the Schema Ticket on GitHub by hand.
    await github.trackerFor("kobikis/app-one").closeTicket(schema.id);
    ports.agentRunner.restart();
    const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
    const again = createForeman({ ...restarted, trackerFor: github.trackerFor });
    await again.ready();

    const order = again.orders()[0]!;
    expect(order.tickets.find((ticket) => ticket.id === schema.id)?.state).toBe("Done");
    expect(github.repo("kobikis/app-one").issue(Number(schema.id))?.state).toBe("closed");
  });
});
