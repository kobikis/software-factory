import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { cannedCost, cannedVerdict, createFakePorts, InMemoryTracker } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { renderInboxItem } from "./render.ts";
import { createFakeSlack, blocksText } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };
const SCENARIOS = [
  "A visitor who picks dark mode still has it after reloading the page.",
  "A visitor whose system prefers dark colours gets dark mode on the first visit.",
  "Switching themes never loses text typed into an open form.",
];
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];

/** An Order started from Slack whose every Holdout Scenario passed, so its merge Gate waits in the thread. */
async function atMergeGate({ suite, verdict = cannedVerdict }: { suite?: string; verdict?: (prompt: string) => string } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  if (suite !== undefined) await ports.brainStore.commit({ message: "Seed the suite", pages: [{ path: "holdout/repos/kobikis/example-app.md", content: suite }] });
  ports.repoHost.setCi("kobikis/example-app", [{ name: "test", state: "pending" }]);
  const real = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const foreman: Foreman = { ...real, execute: (command) => (commands.push(command), real.execute(command)) };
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
      text: `<@${slack.botUserId}> Add a dark mode toggle repo:kobikis/example-app`,
      ts: THREAD.threadTs,
      event_ts: THREAD.threadTs,
      channel: THREAD.channel,
    },
  });
  await ports.agentRunner.finish("run-1", `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish("run-2", "# Dark mode toggle\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TICKETS) + "\n```");
  const order = () => foreman.orders()[0]!;
  await ports.agentRunner.reportCost(order().tickets[0]!.runId!, cannedCost(1.25));
  await ports.agentRunner.finishReviewed(order().tickets[0]!.runId!, "Built it.");
  const verifier = ports.agentRunner.runs.at(-1)!;
  ports.evidenceStore.save(verifier.runId, "H1/after-reload.png", new Uint8Array([137, 80, 78, 71]));
  await ports.agentRunner.finish(verifier.runId, verdict(verifier.request.prompt));
  ports.repoHost.setChecks("kobikis/example-app", "1", [{ name: "test", state: "passed", url: "https://ci.example/1" }]);
  await ports.clock.advance(30_000);
  const item = foreman.inbox().find((candidate) => candidate.kind === "MergeGate")!;
  const gateMessage = () => slack.messages().find((message) => message.text.startsWith("*Inbox:* Merge"));
  await vi.waitFor(() => expect(gateMessage()).toBeDefined());
  return { ports, foreman, commands, slack, item, gateMessage, order };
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

/** The `view_submission` Slack sends for the reject modal, with the comment and the chosen way back. */
function rejectSubmission(view: { callback_id: string; private_metadata: string }, comment: string, backTo: string) {
  return {
    type: "view_submission",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    view: {
      id: "V1",
      type: "modal",
      ...view,
      state: {
        values: {
          comment: { comment: { type: "plain_text_input", value: comment } },
          back_to: { back_to: { type: "radio_buttons", selected_option: { text: { type: "plain_text", text: backTo }, value: backTo } } },
        },
      },
    },
  };
}

describe("The merge Gate in the Order's Slack thread", () => {
  it("names a scenario from an earlier Order that is outdated, and says that merging retires it", async () => {
    const { gateMessage } = await atMergeGate({
      suite: "# Holdout Suite: kobikis/example-app\n\n## S1 (from Order 0a1b2c3d, H1)\n\nThe old banner greets every visitor.\n",
      verdict: (prompt) => {
        const [before, after] = cannedVerdict(prompt).split("```json\n") as [string, string];
        const entries = JSON.parse(after.replace(/\n```$/, "")) as { scenario: string }[];
        const judged = entries.map((entry) => (entry.scenario === "S1" ? { scenario: "S1", passed: false, outdated: true, evidence: "Commit abc1234 removed the banner." } : entry));
        return `${before}\`\`\`json\n${JSON.stringify(judged)}\n\`\`\``;
      },
    });

    const detail = blocksText(gateMessage()!.blocks);
    expect(detail).toContain("3 of 3 Holdout Scenarios pass. 1 scenario from earlier Orders checks something the Verifier says was removed on purpose. Merging retires it");
    expect(detail).toContain("*S1* outdated: Commit abc1234 removed the banner.");
  });

  it("opens with what to look at first, two lines a kind, and how many more there are", () => {
    const item = {
      id: "i1", openedAt: "2026-12-29T10:00:00.000Z", orderId: "o1", kind: "MergeGate" as const, title: "Merge it",
      pullRequest: { number: "1", url: "https://example.com/1" }, checks: [], cost: { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 1 },
      holdout: { passed: 3, scenarioCount: 3, results: [] },
    };
    const list = [{ kind: "findings" as const, lines: ["#7 Toggle: one", "#7 Toggle: two", "#7 Toggle: three"], more: 4 }];

    const detail = blocksText(renderInboxItem({ ...item, lookHereFirst: list }).blocks);
    expect(detail).toContain("#7 Toggle: two");
    expect(detail).not.toContain("#7 Toggle: three");
    expect(detail).toContain("and 5 more, in the Tickets' comments");
    expect(detail.indexOf("Look here first")).toBeLessThan(detail.indexOf("Checks"));
    expect(blocksText(renderInboxItem({ ...item, lookHereFirst: [] }).blocks)).toContain("Nothing the factory knows of.");
    expect(blocksText(renderInboxItem(item).blocks)).not.toContain("Look here first");
    expect(blocksText(renderInboxItem(item).blocks)).not.toContain("approving review");
    expect(blocksText(renderInboxItem({ ...item, needsReview: true }).blocks)).toContain("`gh pr merge https://example.com/1 --merge --admin`");
  });

  it("shows the PR, its Checks, its size, the Holdout pass rate and evidence, and the Cost, with Merge and Reject buttons", async () => {
    const { slack, item, gateMessage } = await atMergeGate();

    expect(gateMessage()).toMatchObject({ ...THREAD, text: expect.stringMatching(/^\*Inbox:\* Merge Dark mode toggle into main/) });
    const detail = blocksText(gateMessage()!.blocks);
    expect(detail).toContain("<memory://kobikis/example-app/pull/1|PR #1>");
    // This Order's Tickets committed nothing, so the PR changes nothing, as the host reports.
    expect(detail).toContain("*Change:* +0 −0 · 0 files");
    expect(detail).toContain("<https://ci.example/1|test>: passed");
    expect(detail).toContain("3 of 3 Holdout Scenarios pass");
    expect(detail).toContain("*H1* passed: Canned check");
    expect(detail).toContain("*Booted* from the Run Recipe: Canned boot");
    expect(detail).toContain("(1 evidence file)");
    expect(detail).toContain("Evidence files open from the merge Gate in the factory's Inbox.");
    expect(detail).toContain("$1.25");
    for (const scenario of SCENARIOS) expect(JSON.stringify(slack.messages())).not.toContain(scenario);
    expect(gateMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Merge" } },
        { action_id: "inbox_reject", value: item.id, text: { text: "Reject" } },
      ],
    });
  });

  it("merges the PR when the owner clicks Merge", async () => {
    const { ports, commands, slack, item, gateMessage, order } = await atMergeGate();

    await slack.receive(click("inbox_approve", item.id, gateMessage()!.ts));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(order().phase).toBe("Retro");
    await vi.waitFor(() => expect(gateMessage()?.text).toContain("*Merged* via Slack"));
  });

  it("asks for a comment and Building or Grilling when the owner clicks Reject, and goes back where they chose", async () => {
    const { commands, slack, item, gateMessage, order } = await atMergeGate();

    await slack.receive(click("inbox_reject", item.id, gateMessage()!.ts));
    const [modal] = slack.modals();
    const blocks = JSON.stringify(modal!.view.blocks);
    expect(blocks).toContain("Back to Building: your comment becomes Tickets");
    expect(blocks).toContain("Back to Grilling: the spec was wrong");

    await slack.receive(rejectSubmission(modal!.view as never, "The spec missed per-page themes.", "Grilling"));

    expect(commands.at(-1)).toEqual({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "reject",
      comment: "The spec missed per-page themes.",
      backTo: "Grilling",
      from: "slack",
    });
    expect(order().phase).toBe("Grilling");
    await vi.waitFor(() =>
      expect(gateMessage()?.text).toContain("*Rejected, back to Grilling,* via Slack: The spec missed per-page themes."),
    );
  });
});

describe("A multi-repo Order's merge Gates in its Slack thread", () => {
  const API = "kobikis/turncall-builder-api";
  const WEB = "kobikis/turncall-builder-web";
  const EXPORT_TICKETS = [
    { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["frontend"], blockedBy: [] },
    { key: "W1", repo: WEB, title: "Export button", body: "A button that calls /export.", roles: ["frontend"], blockedBy: ["A1"] },
  ];

  it("name the repo each Gate merges into, and the thread says what the later repo's Gate waits for", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
    const trackers = new Map<string, InMemoryTracker>();
    const trackerFor = (repo: string): InMemoryTracker => {
      if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
      return trackers.get(repo)!;
    };
    const foreman = createForeman({ ...ports, trackerFor });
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
        text: `<@${slack.botUserId}> Export orders as CSV repo:${API} repo:${WEB}`,
        ts: THREAD.threadTs,
        event_ts: THREAD.threadTs,
        channel: THREAD.channel,
      },
    });
    const order = () => foreman.orders()[0]!;
    const latestRun = () => ports.agentRunner.runs.at(-1)!;
    await ports.agentRunner.finish(latestRun().runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
    await ports.agentRunner.finish(latestRun().runId, "# Export orders as CSV\n\nAn endpoint and a button.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(latestRun().runId, "```json\n" + JSON.stringify(EXPORT_TICKETS) + "\n```");
    for (;;) {
      const running = order().tickets.filter((ticket) => ticket.state === "Running");
      if (running.length === 0) break;
      for (const ticket of running) {
        // Each Ticket lands a commit in its repo: a repo whose Tickets landed nothing gets no Gate.
        const branch = `factory/work-${ticket.title.replaceAll(" ", "-")}`;
        const sha = await ports.repo.commit(ticket.targetRepo, branch, ticket.title, { [`src/${ticket.title.replaceAll(" ", "-")}.ts`]: "done\n" }, order().integrationBranch);
        await ports.agentRunner.finishReviewed(ticket.runId!, "Built it.", { branch, commits: [sha] });
      }
    }
    const verifier = latestRun();
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));

    const gateMessage = () => slack.messages().find((message) => message.text.startsWith("*Inbox:* Merge"));
    await vi.waitFor(() => expect(gateMessage()).toBeDefined());
    expect(gateMessage()).toMatchObject({ ...THREAD, text: expect.stringMatching(new RegExp(`^\\*Inbox:\\* Merge Export orders as CSV into ${API}`)) });
    expect(blocksText(gateMessage()!.blocks)).toContain(`<memory://${API}/pull/1|PR #1> from the Integration Branch to \`${API}\`'s main.`);
    await vi.waitFor(() => expect(slack.messages().some((message) => message.text.includes(`${WEB}'s merge Gate waits for ${API}'s merge and its Checks.`))).toBe(true));
  });
});
