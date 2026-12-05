import { createForeman, DEFAULT_RECONCILE_EVERY_MS, ONBOARDING_FILES } from "@software-factory/foreman";
import { cannedVerdict, createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import { APPROVE_ACTION } from "./render.ts";

// A Local repo (`local/notes`, a folder under the root with no GitHub origin)
// delivers its Onboarding as a branch pushed into the owner's folder. Slack
// shows the same item the UI does: the diff, the merge command, and Done.

const ROOT = "/Users/owner/code";
const REPO = "local/notes";
const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };

async function awaitingDeliveredOnboarding() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: ROOT });
  ports.localRepos.add(`${ROOT}/notes`, REPO);
  ports.repoHost.setFiles(REPO, ["README.md"]);
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await slack.receive({
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: "Ev1",
    event_time: 1_700_000_000,
    event: {
      type: "app_mention",
      user: "UOWNER",
      text: `<@${slack.botUserId}> Add a dark mode toggle repo:${REPO}`,
      ts: THREAD.threadTs,
      event_ts: THREAD.threadTs,
      channel: THREAD.channel,
    },
  });
  const sha = await ports.repo.commit(REPO, "factory/order-1/devops-1", "Onboard", { [ONBOARDING_FILES.runRecipe]: "# Run Recipe\n" });
  await ports.agentRunner.finish("run-1", "Drafted a Run Recipe.", { branch: "factory/order-1/devops-1", commits: [sha] });
  const item = foreman.inbox().find((candidate) => candidate.kind === "Onboarding")!;
  const itemMessage = () => slack.messages().find((message) => message.text.startsWith("*Inbox:* Merge the Onboarding"));
  await vi.waitFor(() => expect(itemMessage()).toBeDefined());
  return { ports, foreman, slack, item, itemMessage };
}

function click(actionId: string, itemId: string, messageTs: string) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: THREAD.channel, is_ephemeral: false },
    channel: { id: THREAD.channel },
    message: { type: "message", ts: messageTs, thread_ts: THREAD.threadTs, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

describe("a Delivered branch's Inbox item in Slack", () => {
  it("shows where the branch is, the exact merge command, the diff stat and the patch, with Done and Reject", async () => {
    const { itemMessage } = await awaitingDeliveredOnboarding();

    const blocks = JSON.stringify(itemMessage()!.blocks);
    expect(blocks).toContain(`Branch \`factory/onboarding\` is in \`${ROOT}/notes\`. Merge it there, on \`main\`:`);
    expect(blocks).toContain("git merge factory/onboarding");
    expect(blocks).toContain(`${ONBOARDING_FILES.runRecipe} | 1 +`);
    expect(blocks).toContain("+# Run Recipe");
    const buttons = itemMessage()!.blocks!.find((block) => block.type === "actions") as { elements: { text: { text: string } }[] };
    expect(buttons.elements.map((button) => button.text.text)).toEqual(["Done", "Reject"]);
    expect(itemMessage()!.text).toContain("Merge the branch in your repo yourself");
  });

  it("closes the Onboarding with Done from Slack", async () => {
    const { foreman, slack, item, itemMessage } = await awaitingDeliveredOnboarding();

    await slack.receive(click(APPROVE_ACTION, item.id, itemMessage()!.ts));

    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Done* via Slack"));
    expect(foreman.orders()[0]?.phase).toBe("Grilling");
  });

  it("says the owner merged it when the factory notices the merge", async () => {
    const { ports, itemMessage } = await awaitingDeliveredOnboarding();

    ports.repoHost.ownerMerges(REPO, "factory/onboarding");
    await ports.clock.advance(DEFAULT_RECONCILE_EVERY_MS);

    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Merged by you*, seen by the factory."));
  });
});

const SCENARIOS = [
  "A visitor who picks dark mode still has it after reloading the page.",
  "A visitor whose system prefers dark colours gets dark mode on the first visit.",
  "Switching themes never loses text typed into an open form.",
];

/** An onboarded Local repo's Order, started in Slack, at its merge Gate with its local tests running. */
async function atLocalMergeGate() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: ROOT });
  ports.localRepos.add(`${ROOT}/notes`, REPO);
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await slack.receive({
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: "Ev1",
    event_time: 1_700_000_000,
    event: {
      type: "app_mention",
      user: "UOWNER",
      text: `<@${slack.botUserId}> Add a dark mode toggle repo:${REPO}`,
      ts: THREAD.threadTs,
      event_ts: THREAD.threadTs,
      channel: THREAD.channel,
    },
  });
  const tickets = [{ key: "T1", title: "Header toggle", body: "A toggle.", roles: ["frontend"], blockedBy: [] }];
  await ports.agentRunner.finish("run-1", `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish("run-2", "# Dark mode toggle\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  const order = foreman.orders()[0]!;
  const branch = `factory/order-${order.id.slice(0, 8)}/ticket-${order.tickets[0]!.id}`;
  const sha = await ports.repo.commit(REPO, branch, "Toggle", { "src/toggle.ts": "done\n" }, order.integrationBranch);
  await ports.agentRunner.finishReviewed(order.tickets[0]!.runId!, "Built it.", { branch, commits: [sha] });
  const verifier = ports.agentRunner.runs.at(-1)!;
  await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
  const item = foreman.inbox().find((candidate) => candidate.kind === "MergeGate")!;
  const gateMessage = () => slack.messages().find((message) => message.text.startsWith("*Inbox:* Merge Dark mode toggle"));
  await vi.waitFor(() => expect(gateMessage()).toBeDefined());
  return { ports, foreman, slack, item, gateMessage };
}

describe("a Local repo's refused delivery in Slack", () => {
  it("shows why the branch couldn't be delivered and when the factory tries again", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: ROOT });
    ports.localRepos.add(`${ROOT}/notes`, REPO);
    const foreman = createForeman(ports);
    const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: REPO, slackThread: THREAD });
    if (!started.ok) throw new Error(started.error);
    ports.repoHost.checkOut(REPO, `factory/order-${started.orderId.slice(0, 8)}`);
    const tickets = [{ key: "T1", title: "Header toggle", body: "A toggle.", roles: ["frontend"], blockedBy: [] }];
    await ports.agentRunner.finish("run-1", `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
    await ports.agentRunner.finish("run-2", "# Dark mode toggle\n\nA toggle.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
    await ports.agentRunner.finishReviewed(foreman.orders()[0]!.tickets[0]!.runId!, "Built it.");
    const verifier = ports.agentRunner.runs.at(-1)!;
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));

    const refused = () => slack.messages().find((message) => message.text.startsWith("*Inbox:* Let the factory deliver"));
    await vi.waitFor(() => expect(refused()).toBeDefined());
    const blocks = JSON.stringify(refused()!.blocks);
    expect(blocks).toContain("is checked out in your folder");
    expect(blocks).toContain("The factory tries again at <!date^");
    expect(blocks).toContain("Try now");
  });
});

describe("a Local repo's merge Gate in Slack", () => {
  it("shows its local tests pending, then updates the same message with their result and output", async () => {
    const { ports, gateMessage } = await atLocalMergeGate();
    expect(JSON.stringify(gateMessage()!.blocks)).toContain("local tests: pending");

    await ports.agentRunner.finishTests({ outcome: "failed", output: "FAIL src/toggle.test.ts\n1 failed" });

    await vi.waitFor(() => expect(JSON.stringify(gateMessage()!.blocks)).toContain("local tests: failed"));
    const blocks = JSON.stringify(gateMessage()!.blocks);
    expect(blocks).toContain("The local tests (`npm ci &amp;&amp; npm test`) fail on the Integration Branch.");
    expect(blocks).toContain("FAIL src/toggle.test.ts");
  });

  it("keeps test output inside its code block, even output with triple backticks of its own", async () => {
    const { ports, gateMessage } = await atLocalMergeGate();
    const output = "Expected:\n```\n<dark>\n```\nReceived:\n``light``\n1 failed `";

    await ports.agentRunner.finishTests({ outcome: "failed", output });

    await vi.waitFor(() => expect(JSON.stringify(gateMessage()!.blocks)).toContain("local tests: failed"));
    const block = (gateMessage()!.blocks ?? []).map((candidate) => JSON.stringify(candidate)).find((text) => text.includes("local tests output"))!;
    const text = (JSON.parse(block) as { text: { text: string } }).text.text;
    const fenced = text.slice(text.indexOf("```"));
    expect(fenced.startsWith("```")).toBe(true);
    expect(fenced.endsWith("```")).toBe(true);
    expect(fenced.slice(3, -3)).not.toMatch(/``/);
    expect(fenced).toContain("&lt;dark&gt;");
    expect(fenced.replaceAll("​", "")).toContain("1 failed `");
  });

  it("refuses Done while the local tests fail, saying why in the thread", async () => {
    const { ports, foreman, slack, item, gateMessage } = await atLocalMergeGate();
    await ports.agentRunner.finishTests({ outcome: "failed", output: "1 failed" });

    await slack.receive(click(APPROVE_ACTION, item.id, gateMessage()!.ts));

    await vi.waitFor(() =>
      expect(slack.messages().some((message) => message.text.includes("Done is blocked until they pass"))).toBe(true),
    );
    expect(foreman.orders()[0]?.phase).toBe("MergeGate");
  });
});
