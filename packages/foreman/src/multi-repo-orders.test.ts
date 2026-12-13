import { describe, expect, it } from "vitest";
import { createForeman, type ForemanOptions } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, InMemoryTracker, ScriptedAssistant } from "./fakes/index.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const ROOT = "/Users/owner/code";

/** A Foreman on the fakes where every repo has a tracker of its own, as on GitHub. */
function factory(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z"), localReposRoot: ROOT });
  ports.localRepos.add(`${ROOT}/offline`, "local/offline");
  ports.localRepos.add(`${ROOT}/scratch`, "local/scratch");
  const trackers = new Map<string, InMemoryTracker>([[API, ports.tracker]]);
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker());
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor }, options);
  const order = (id: string) => foreman.orders().find((candidate) => candidate.id === id)!;
  return { ports, foreman, trackerFor, order };
}

describe("placing a multi-repo Order", () => {
  it("creates one Order with every Target Repo, in the order given, the first one first", async () => {
    const { foreman, order } = factory();

    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });

    if (!started.ok) throw new Error(started.error);
    expect(foreman.orders()).toHaveLength(1);
    expect(order(started.orderId)).toMatchObject({ targetRepo: API, targetRepos: [API, WEB], phase: "Grilling" });
  });

  it("still takes the single targetRepo field as a one-repo Order", async () => {
    const { foreman, order } = factory();

    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepo: WEB });

    if (!started.ok) throw new Error(started.error);
    expect(order(started.orderId)).toMatchObject({ targetRepo: WEB, targetRepos: [WEB] });
  });

  it("counts a repo named twice once", async () => {
    const { foreman, order } = factory();

    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB, ` ${API} `] });

    if (!started.ok) throw new Error(started.error);
    expect(order(started.orderId).targetRepos).toEqual([API, WEB]);
  });

  it("counts a folder path and the repo it resolves to once", async () => {
    const { foreman, order } = factory();

    const started = await foreman.execute({ type: "StartOrder", request: "Tidy up", targetRepos: ["local/offline", `${ROOT}/offline/`] });

    if (!started.ok) throw new Error(started.error);
    expect(order(started.orderId).targetRepos).toEqual(["local/offline"]);
  });

  it("takes several Local repos", async () => {
    const { foreman, order } = factory();

    const started = await foreman.execute({ type: "StartOrder", request: "Tidy up", targetRepos: ["local/offline", "local/scratch"] });

    if (!started.ok) throw new Error(started.error);
    expect(order(started.orderId).targetRepos).toEqual(["local/offline", "local/scratch"]);
  });

  it("refuses a GitHub repo and a Local repo in one Order, saying why", async () => {
    const { foreman } = factory();

    const result = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, "local/offline"] });

    expect(result).toEqual({
      ok: false,
      error: `An Order's Target Repos must all be on GitHub or all be Local repos, since a Local repo's merge Gate can't wait for Checks: ${API} is on GitHub and local/offline is a Local repo.`,
    });
    expect(foreman.orders()).toEqual([]);
  });

  it("refuses an empty list of Target Repos", async () => {
    const { foreman } = factory();

    const result = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [] });

    expect(result).toEqual({ ok: false, error: "An Order needs at least one Target Repo." });
    expect(foreman.orders()).toEqual([]);
  });

  it("refuses a list with an invalid repo, naming it", async () => {
    const { foreman } = factory();

    const result = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, "not a repo"] });

    expect(result).toEqual({
      ok: false,
      error: "not a repo: The Target Repo must look like owner/name, or be a folder path starting with / or ~.",
    });
    expect(foreman.orders()).toEqual([]);
  });

  it("refuses a list that isn't a list of names", async () => {
    const { foreman } = factory();

    const result = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, 7] as never });

    expect(result).toEqual({ ok: false, error: "StartOrder needs a request and a Target Repo." });
  });

  it("asks to create each missing GitHub repo, and starts once every one exists", async () => {
    const { ports, foreman, order } = factory();
    ports.repoHost.removeRepo(API);
    ports.repoHost.removeRepo(WEB);

    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!started.ok) throw new Error(started.error);

    expect(foreman.inbox().map((item) => item.kind === "CreateRepo" && item.targetRepo)).toEqual([API, WEB]);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    expect(order(started.orderId).phase).toBe("Intake");
    expect(ports.agentRunner.runs).toEqual([]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    expect(ports.repoHost.createdRepos.map((repo) => repo.targetRepo)).toEqual([API, WEB]);
    expect(order(started.orderId).phase).toBe("Onboarding");
  });
});

describe("Onboarding a multi-repo Order's repos", () => {
  const onboardingRuns = (ports: ReturnType<typeof factory>["ports"]) =>
    ports.agentRunner.runs.filter((run) => run.request.role === "devops").map((run) => [run.runId, run.request.targetRepo]);

  it("onboards only the repo that isn't onboarded, in its own clone, before grilling", async () => {
    const { ports, foreman, order } = factory();
    ports.repoHost.setFiles(WEB, []);

    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!started.ok) throw new Error(started.error);

    expect(order(started.orderId).phase).toBe("Onboarding");
    expect(onboardingRuns(ports)).toEqual([["run-1", WEB]]);
    expect(ports.agentRunner.runs[0]!.request.prompt).toContain(WEB);

    await ports.agentRunner.finish("run-1", "Nothing to change.");
    const item = foreman.inbox()[0]!;
    expect(item).toMatchObject({ kind: "Onboarding", orderId: started.orderId, targetRepo: WEB, title: `Confirm ${WEB} is onboarded as it is` });
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(order(started.orderId).phase).toBe("Grilling");
    expect(ports.agentRunner.runs.at(-1)!.request).toMatchObject({ role: "pm", targetRepo: API });
  });

  it("onboards each repo that isn't onboarded, one after another, each approved by the owner, and grills after the last", async () => {
    const { ports, foreman, order } = factory();
    ports.repoHost.setFiles(API, []);
    ports.repoHost.setFiles(WEB, []);

    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!started.ok) throw new Error(started.error);
    expect(onboardingRuns(ports)).toEqual([["run-1", API]]);

    await ports.agentRunner.finish("run-1", "Nothing to change.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(order(started.orderId).phase).toBe("Onboarding");
    expect(onboardingRuns(ports)).toEqual([
      ["run-1", API],
      ["run-2", WEB],
    ]);
    expect(order(started.orderId).conversation.map((message) => message.text)).toContain(`${API} is onboarded.`);

    await ports.agentRunner.finish("run-2", "Nothing to change.");
    expect(foreman.inbox()[0]).toMatchObject({ kind: "Onboarding", targetRepo: WEB });
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(order(started.orderId).phase).toBe("Grilling");
    expect(ports.agentRunner.runs.at(-1)!.request).toMatchObject({ role: "pm", targetRepo: API });
  });

  it("after a restart, starts the Onboarding Run again on the repo it was onboarding", async () => {
    const { ports, foreman, trackerFor } = factory();
    ports.repoHost.setFiles(WEB, []);
    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!started.ok) throw new Error(started.error);

    ports.agentRunner.restart();
    const again = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog(), trackerFor });
    await again.ready();

    expect(again.orders()[0]).toMatchObject({ phase: "Onboarding", onboardingRepo: WEB });
    expect(ports.agentRunner.runs.map((run) => [run.request.role, run.request.targetRepo])).toEqual([
      ["devops", WEB],
      ["devops", WEB],
    ]);
  });

  it("waits for a repo's Onboarding that another Order started, and goes on when it is approved", async () => {
    const { ports, foreman, order } = factory();
    ports.repoHost.setFiles(WEB, []);
    const first = await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: WEB });
    const second = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!first.ok || !second.ok) throw new Error("not started");

    expect(onboardingRuns(ports)).toEqual([["run-1", WEB]]);
    expect(order(second.orderId).phase).toBe("Onboarding");
    expect(order(second.orderId).conversation.at(-1)!.text).toBe(`Waiting for ${WEB}'s Onboarding, which another Order started.`);

    await ports.agentRunner.finish("run-1", "Nothing to change.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(order(first.orderId).phase).toBe("Grilling");
    expect(order(second.orderId).phase).toBe("Grilling");
  });

  it("hands a repo's Onboarding to a waiting Order when the Order onboarding it is abandoned", async () => {
    const { ports, foreman, order } = factory();
    ports.repoHost.setFiles(WEB, []);
    const first = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    const second = await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: WEB });
    if (!first.ok || !second.ok) throw new Error("not started");

    await foreman.execute({ type: "AbandonOrder", orderId: first.orderId, from: "ui" });

    expect(onboardingRuns(ports)).toEqual([
      ["run-1", WEB],
      ["run-2", WEB],
    ]);
    expect(order(second.orderId).runs).toMatchObject([{ id: "run-2", role: "devops" }]);
  });
});

describe("a multi-repo Order in the per-repo queue", () => {
  it("waits in Intake while any of its repos is full, and starts once each has room", async () => {
    const { ports, foreman, order } = factory({ settings: { maxOpenOrdersPerRepo: 1 } });
    const onWeb = await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: WEB });
    const both = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!onWeb.ok || !both.ok) throw new Error("not started");

    expect(order(both.orderId)).toMatchObject({ phase: "Intake", queued: { since: "2026-12-13T10:00:00.000Z" } });
    expect(order(both.orderId).conversation.at(-1)!.text).toBe(
      `Waiting: ${WEB} already has 1 open Order. This one starts when there is room in each of its Target Repos.`,
    );
    expect(ports.agentRunner.runs.map((run) => run.request.orderId)).toEqual([onWeb.orderId]);

    await foreman.execute({ type: "AbandonOrder", orderId: onWeb.orderId, from: "ui" });

    expect(order(both.orderId).queued).toBeUndefined();
    expect(order(both.orderId).phase).toBe("Grilling");
  });

  it("holds a place in every one of its repos", async () => {
    const { foreman, order } = factory({ settings: { maxOpenOrdersPerRepo: 1 } });
    const both = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    const onApi = await foreman.execute({ type: "StartOrder", request: "Add rate limits", targetRepo: API });
    const onWeb = await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: WEB });
    if (!both.ok || !onApi.ok || !onWeb.ok) throw new Error("not started");

    expect(order(both.orderId).phase).toBe("Grilling");
    expect(order(onApi.orderId)).toMatchObject({ phase: "Intake", queued: {} });
    expect(order(onWeb.orderId)).toMatchObject({ phase: "Intake", queued: {} });

    await foreman.execute({ type: "AbandonOrder", orderId: both.orderId, from: "ui" });

    // Abandoning frees its place in each repo.
    expect(order(onApi.orderId).phase).toBe("Grilling");
    expect(order(onWeb.orderId).phase).toBe("Grilling");
  });

  it("names every full repo it waits for", async () => {
    const { foreman, order } = factory({ settings: { maxOpenOrdersPerRepo: 1 } });
    await foreman.execute({ type: "StartOrder", request: "Add rate limits", targetRepo: API });
    await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: WEB });
    const both = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!both.ok) throw new Error(both.error);

    expect(order(both.orderId).conversation.at(-1)!.text).toBe(
      `Waiting: ${API} already has 1 open Order, and ${WEB} already has 1 open Order. This one starts when there is room in each of its Target Repos.`,
    );
  });
});

describe("the PM's Runs of a multi-repo Order", () => {
  it("grill, write the spec and cut Tickets in the first repo, with every other Target Repo mounted read-only from its default branch", async () => {
    const { ports, foreman } = factory();
    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", "# Export\n\nClick Export, get a CSV.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    const pmRuns = ports.agentRunner.runs.filter((run) => run.request.role === "pm");
    expect(pmRuns.map((run) => run.request.prompt.split(" ")[0])).toEqual([
      "/mattpocock-skills:grill-with-docs",
      "/mattpocock-skills:to-spec",
      "/mattpocock-skills:to-tickets",
    ]);
    for (const { request } of pmRuns) {
      expect(request).toMatchObject({ targetRepo: API, readOnlyRepos: [{ repo: WEB }] });
      expect(request.prompt).toContain(
        `This Order changes 2 Target Repos: ${API} (the repo you are working in) and ${WEB}. Read-only copies of the others, from their default branches, are at:\n- ${WEB}: /home/agent/repos/${WEB}`,
      );
    }
  });

  it("gives a one-repo Order's PM no other repos", async () => {
    const { ports, foreman } = factory();
    await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepo: API });

    expect(ports.agentRunner.runs[0]!.request.readOnlyRepos).toBeUndefined();
    expect(ports.agentRunner.runs[0]!.request.prompt).not.toContain("Target Repos");
  });
});

describe("the spec Gate of a multi-repo Order", () => {
  it("lists the Order's Target Repos, and the spec issue is in the first repo's tracker", async () => {
    const { ports, foreman, trackerFor } = factory();
    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [WEB, API] });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", "# Export\n\nClick Export, get a CSV.");

    const gate = foreman.inbox()[0]!;
    expect(gate).toMatchObject({ kind: "SpecGate", title: "Approve the spec: Export", targetRepos: [WEB, API] });
    expect(await trackerFor(WEB).listTickets()).toMatchObject([{ title: "Export" }]);
    expect(await trackerFor(API).listTickets()).toEqual([]);
  });

  it("names no repos for a one-repo Order", async () => {
    const { ports, foreman } = factory();
    await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepo: API });
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", "# Export\n\nClick Export, get a CSV.");

    expect(foreman.inbox()[0]).not.toHaveProperty("targetRepos");
  });
});
