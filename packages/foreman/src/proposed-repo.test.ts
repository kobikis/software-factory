import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type ForemanOptions } from "./index.ts";
import { cannedVerdict, createFakePorts, InMemoryTracker } from "./fakes/index.ts";
import { takeProposedRepo } from "./proposed-repo.ts";
import { isReadinessLine } from "./testing/readiness.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const ROOT = "/Users/owner/code";
const QUESTIONS = [{ question: "Should the CSV include archived orders?", recommendedAnswer: "No." }];
const PROPOSING = `A few questions first.\n<proposed-repo>${API}: the export endpoint the button calls lives there</proposed-repo>`;

/** A Foreman on the fakes where every repo has a tracker of its own, as on GitHub. */
function factory(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z"), localReposRoot: ROOT });
  ports.localRepos.add(`${ROOT}/offline`, "local/offline");
  const trackers = new Map<string, InMemoryTracker>([[WEB, ports.tracker]]);
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker());
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor }, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const order = (id: string) => foreman.orders().find((candidate) => candidate.id === id)!;
  return { ports, foreman, order, events };
}

type Factory = ReturnType<typeof factory>;

/** Places a one-repo Order on web, whose grilling PM asks a round proposing the api. */
async function proposedInGrilling({ ports, foreman }: Factory, preamble = PROPOSING) {
  const started = await foreman.execute({ type: "StartOrder", request: "Add an Export button", targetRepo: WEB });
  if (!started.ok) throw new Error(started.error);
  const runId = ports.agentRunner.runs.at(-1)!.runId;
  await ports.agentRunner.ask(runId, QUESTIONS, preamble);
  return { orderId: started.orderId, runId };
}

describe("the grilling PM proposing another Target Repo", () => {
  it("shows the proposal on the round, apart from what the PM said, and adds nothing yet", async () => {
    const context = factory();
    const { orderId } = await proposedInGrilling(context);

    const round = context.order(orderId).conversation.at(-1)!;
    expect(round.text).toBe("A few questions first.");
    expect(round.round?.proposedRepo).toEqual({ targetRepo: API, reason: "the export endpoint the button calls lives there" });
    expect(context.order(orderId).targetRepos).toEqual([WEB]);
  });

  it("asks the grilling PM for proposals in its prompt", async () => {
    const context = factory();
    await context.foreman.execute({ type: "StartOrder", request: "Add an Export button", targetRepo: WEB });

    expect(context.ports.agentRunner.runs[0]!.request.prompt).toContain("<proposed-repo>owner/name: ");
  });
});

describe("the owner's answer to a proposed Target Repo", () => {
  it("is refused without a decision, and nothing changes", async () => {
    const context = factory();
    const { orderId } = await proposedInGrilling(context);

    const result = await context.foreman.execute({ type: "Answer", orderId, text: "1 no", from: "ui" });

    expect(result).toEqual({ ok: false, error: `This round proposes adding ${API} as a Target Repo. Accept or decline it with your answer.` });
    expect(context.order(orderId)).toMatchObject({ awaitingAnswer: true, targetRepos: [WEB] });
    expect(context.ports.agentRunner.replies).toEqual([]);
  });

  it("refuses a decision when the round proposes no repo", async () => {
    const context = factory();
    const { orderId } = await proposedInGrilling(context, "A few questions first.");

    const result = await context.foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "accept", from: "ui" });

    expect(result).toEqual({ ok: false, error: "This round proposes no Target Repo to accept or decline." });
  });

  it("declining leaves the Target Repos as they were, and the PM goes on knowing", async () => {
    const context = factory();
    const { orderId, runId } = await proposedInGrilling(context);

    const result = await context.foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "decline", from: "slack" });

    expect(result).toEqual({ ok: true, orderId });
    expect(context.order(orderId)).toMatchObject({ targetRepos: [WEB], phase: "Grilling", awaitingAnswer: false });
    expect(context.order(orderId).conversation.slice(-2)).toMatchObject([
      { author: "Owner", text: "1 no", from: "slack" },
      { author: "Factory", text: `Didn't add ${API} as a Target Repo.` },
    ]);
    expect(context.ports.agentRunner.replies).toEqual([{ runId, reply: `1 no\n\n(The owner declined adding ${API} as a Target Repo.)` }]);
    expect(context.events.some((event) => event.type === "TargetRepoAdded")).toBe(false);
  });

  it("accepting adds the repo, records it, and grilling starts again from the transcript with the repo in view", async () => {
    const context = factory();
    const { ports, foreman, order, events } = context;
    const { orderId, runId } = await proposedInGrilling(context);

    const result = await foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "accept", from: "ui" });

    expect(result).toEqual({ ok: true, orderId });
    expect(order(orderId)).toMatchObject({ targetRepo: WEB, targetRepos: [WEB, API], phase: "Grilling" });
    expect(events.filter((event) => event.type === "TargetRepoAdded")).toMatchObject([{ targetRepo: API, from: "ui", order: { targetRepos: [WEB, API] } }]);
    expect(order(orderId).conversation.filter(({ text }) => !isReadinessLine(text)).slice(-2)).toMatchObject([
      { author: "Owner", text: "1 no" },
      { author: "Factory", text: `Added ${API} as a Target Repo.` },
    ]);
    expect(order(orderId).runs.find((run) => run.id === runId)?.status).toBe("Stopped");
    const again = ports.agentRunner.runs.at(-1)!;
    expect(again.runId).not.toBe(runId);
    expect(again.request).toMatchObject({ role: "pm", targetRepo: WEB, readOnlyRepos: [{ repo: API }] });
    expect(again.request.prompt).toContain(`The owner accepted adding ${API} as a Target Repo, so the grilling starts again with it in view.`);
    expect(again.request.prompt).toContain("Should the CSV include archived orders?");
    expect(again.request.prompt).toContain(`Factory: Added ${API} as a Target Repo.`);
  });

  it("accepting a repo that isn't onboarded onboards it first, then grilling carries on from the transcript", async () => {
    const context = factory();
    const { ports, foreman, order } = context;
    ports.repoHost.setFiles(API, []);
    const { orderId } = await proposedInGrilling(context);

    await foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "accept", from: "ui" });

    expect(order(orderId)).toMatchObject({ phase: "Onboarding", onboardingRepo: API, targetRepos: [WEB, API] });
    const onboardingRun = ports.agentRunner.runs.at(-1)!;
    expect(onboardingRun.request).toMatchObject({ role: "devops", targetRepo: API });

    await ports.agentRunner.finish(onboardingRun.runId, "Nothing to change.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(order(orderId).phase).toBe("Grilling");
    const grilling = ports.agentRunner.runs.at(-1)!;
    expect(grilling.request).toMatchObject({ role: "pm", targetRepo: WEB, readOnlyRepos: [{ repo: API }] });
    expect(grilling.request.prompt).toContain(`The owner accepted adding ${API} as a Target Repo`);
    expect(grilling.request.prompt).toContain("Should the CSV include archived orders?");
  });

  it("accepting takes a place in the added repo's queue", async () => {
    const context = factory({ settings: { maxOpenOrdersPerRepo: 1 } });
    const { foreman, order } = context;
    const { orderId } = await proposedInGrilling(context);
    await foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "accept", from: "ui" });

    const onApi = await foreman.execute({ type: "StartOrder", request: "Add rate limits", targetRepo: API });
    if (!onApi.ok) throw new Error(onApi.error);

    expect(order(onApi.orderId)).toMatchObject({ phase: "Intake", queued: {} });
  });

  it("refuses accepting a repo with no room in its queue, and the round still waits", async () => {
    const context = factory({ settings: { maxOpenOrdersPerRepo: 1 } });
    const { foreman, order } = context;
    await foreman.execute({ type: "StartOrder", request: "Add rate limits", targetRepo: API });
    const { orderId } = await proposedInGrilling(context);

    const result = await foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "accept", from: "ui" });

    expect(result).toEqual({
      ok: false,
      error: `${API} already has 1 open Order, so it can't be added until one of them merges or is abandoned. Decline it, or answer again then.`,
    });
    expect(order(orderId)).toMatchObject({ awaitingAnswer: true, targetRepos: [WEB] });
  });

  it("refuses accepting a repo that doesn't exist on GitHub", async () => {
    const context = factory();
    const { ports, foreman, order } = context;
    ports.repoHost.removeRepo(API);
    const { orderId } = await proposedInGrilling(context);

    const result = await foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "accept", from: "ui" });

    expect(result).toEqual({ ok: false, error: `${API} doesn't exist on GitHub, so it can't be added. Create it first, or decline it.` });
    expect(order(orderId).targetRepos).toEqual([WEB]);
  });
});

describe("a proposed Target Repo the Order can't take", () => {
  it("is left out of the round, and the owner told why, when it is a Local repo in a GitHub Order", async () => {
    const context = factory();
    const { orderId } = await proposedInGrilling(context, "<proposed-repo>local/offline: notes live there</proposed-repo>");

    const [told, round] = context.order(orderId).conversation.slice(-2);
    expect(told).toMatchObject({
      author: "Factory",
      text: expect.stringMatching(/^The PM proposed adding local\/offline as a Target Repo, which can't be added: An Order's Target Repos must all be on GitHub or all be Local repos/),
    });
    expect(round!.round?.proposedRepo).toBeUndefined();
  });

  it("is left out silently when it is already one of the Order's Target Repos", async () => {
    const context = factory();
    const { orderId } = await proposedInGrilling(context, `<proposed-repo>${WEB}</proposed-repo>`);

    const said = context.order(orderId).conversation.filter(({ text }) => !isReadinessLine(text));
    expect(said.map((message) => message.author)).toEqual(["PM"]);
    expect(said[0]!.round?.proposedRepo).toBeUndefined();
  });
});

describe("after the spec Gate", () => {
  /** An Order on web taken through its spec Gate and merge Gate, whose merge Gate the owner rejects back to grilling. */
  async function regrilledAfterMergeGate(context: Factory) {
    const { ports, foreman } = context;
    const started = await foreman.execute({ type: "StartOrder", request: "Add an Export button", targetRepo: WEB });
    if (!started.ok) throw new Error(started.error);
    const { orderId } = started;
    const last = () => ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
    await ports.agentRunner.finish(last().runId, `Done.\n<holdout-scenarios>${JSON.stringify(["One.", "Two.", "Three."])}</holdout-scenarios>`);
    await ports.agentRunner.finish(last().runId, "# Export\n\nClick Export, get a CSV.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    const tickets = [{ key: "T1", title: "Export button", body: "A button.", roles: ["frontend"], blockedBy: [] }];
    await ports.agentRunner.finish(last().runId, "```json\n" + JSON.stringify(tickets) + "\n```");
    const ticket = context.order(orderId).tickets[0]!;
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(WEB, branch, "Export button", { "src/export.ts": "done\n" }, context.order(orderId).integrationBranch);
    await ports.agentRunner.finishReviewed(ticket.runId!, "Built it.", { branch, commits: [sha] });
    await ports.agentRunner.finish(last().runId, cannedVerdict(last().request.prompt));
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "reject", comment: "Per page, please.", backTo: "Grilling", from: "ui" });
    expect(context.order(orderId).phase).toBe("Grilling");
    return { orderId, runId: last().runId };
  }

  it("no longer asks the PM for proposals, and leaves one out of the round, telling the owner why", async () => {
    const context = factory();
    const { orderId, runId } = await regrilledAfterMergeGate(context);
    expect(context.ports.agentRunner.runs.at(-1)!.request.prompt).not.toContain("<proposed-repo>");

    await context.ports.agentRunner.ask(runId, QUESTIONS, PROPOSING);

    const [told, round] = context.order(orderId).conversation.slice(-2);
    expect(told).toMatchObject({
      author: "Factory",
      text: `The PM proposed adding ${API} as a Target Repo, which can't be added: an Order's Target Repos are fixed once its spec is approved.`,
    });
    expect(round!.round?.proposedRepo).toBeUndefined();
    const refused = await context.foreman.execute({ type: "Answer", orderId, text: "1 no", proposedRepo: "accept", from: "ui" });
    expect(refused).toEqual({ ok: false, error: "This round proposes no Target Repo to accept or decline." });
    expect(context.order(orderId).targetRepos).toEqual([WEB]);
  });
});

describe("takeProposedRepo", () => {
  it("reads the repo and why, with or without a colon, and keeps only the first block", () => {
    expect(takeProposedRepo(`Hi.\n<proposed-repo>${API} — it serves /export</proposed-repo>`)).toEqual({ rest: "Hi.", proposed: { targetRepo: API, reason: "it serves /export" } });
    expect(takeProposedRepo(`<proposed-repo> ${API} </proposed-repo> Hi. <proposed-repo>${WEB}</proposed-repo>`)).toEqual({ rest: "Hi.", proposed: { targetRepo: API } });
    expect(takeProposedRepo("<proposed-repo></proposed-repo>Hi.")).toEqual({ rest: "Hi." });
  });
});
