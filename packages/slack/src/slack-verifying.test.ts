import { createForeman, INBOX_CHOICE_TEXT, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };
const SCENARIOS = [
  "A visitor who picks dark mode still has it after reloading the page.",
  "A visitor whose system prefers dark colours gets dark mode on the first visit.",
  "Switching themes never loses text typed into an open form.",
];
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];
const FAILED_VERDICT = [
  "```json",
  JSON.stringify([
    { scenario: "H1", passed: false, evidence: "Reloading reset the theme.", fix: { title: "Theme forgotten on reload", body: "Keep the theme." } },
    { scenario: "H2", passed: true, evidence: "Dark on first visit." },
    { scenario: "H3", passed: true, evidence: "Form text kept." },
  ]),
  "```",
].join("\n");

/** An Order started from Slack whose Verifying failed three rounds in a row, so it waits in the Inbox. */
async function escalated() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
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
  for (let round = 1; round <= 3; round++) {
    await ports.agentRunner.finishReviewed(order().tickets.at(-1)!.runId!, "Built it.");
    await ports.agentRunner.finish(order().holdout!.rounds.at(-1)!.runId!, FAILED_VERDICT);
  }
  const item = foreman.inbox()[0]!;
  const escalation = () => slack.messages().find((message) => message.text.includes("Verifying failed 3 rounds"));
  await vi.waitFor(() => expect(escalation()).toBeDefined());
  return { ports, foreman, commands, slack, item, escalation, order };
}

function tryAgainClick(itemId: string, messageTs: string) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: THREAD.channel, is_ephemeral: false },
    channel: { id: THREAD.channel },
    message: { type: "message", ts: messageTs, thread_ts: THREAD.threadTs, text: "" },
    actions: [{ type: "button", action_id: "inbox_approve", block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

describe("Verifying in the Order's Slack thread", () => {
  it("reports each round, and never the Holdout Scenarios themselves", async () => {
    const { slack } = await escalated();

    const said = slack.messages().map((message) => message.text);
    expect(said).toContain("Verifying round 1: 2 of 3 Holdout Scenarios pass. Filed 1 fix Ticket and went back to Building.");
    for (const scenario of SCENARIOS) expect(JSON.stringify(slack.messages())).not.toContain(scenario);
  });

  it("posts the escalation with how the last round went, and Try again and Stop buttons", async () => {
    const { escalation, item } = await escalated();

    expect(escalation()).toMatchObject({ ...THREAD, text: expect.stringMatching(/^\*Inbox:\* Verifying failed 3 rounds in a row: Add a dark mode toggle/) });
    expect(blocksText(escalation()!.blocks)).toContain("2 of 3 Holdout Scenarios passed in the last round");
    // The same words as the UI's, from the Foreman's one copy.
    expect(blocksText(escalation()!.blocks)).toContain(INBOX_CHOICE_TEXT.VerifyingEscalation);
    expect(escalation()!.text).toContain(INBOX_CHOICE_TEXT.VerifyingEscalation);
    expect(escalation()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      block_id: `inbox:${item.id}`,
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Try again" }, style: "primary" },
        { action_id: "inbox_reject", value: item.id, text: { text: "Stop" }, style: "danger" },
      ],
    });
  });

  it("abandons the Order when the owner clicks Stop, without asking for a comment", async () => {
    const { slack, commands, item, escalation, order } = await escalated();

    await slack.receive({ ...tryAgainClick(item.id, escalation()!.ts), actions: [{ type: "button", action_id: "inbox_reject", block_id: `inbox:${item.id}`, value: item.id, action_ts: "1" }] });

    expect(slack.modals()).toEqual([]);
    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "slack" });
    expect(order().phase).toBe("Abandoned");
    await vi.waitFor(() => expect(escalation()?.text).toContain("*Stopped* via Slack"));
  });

  it("tries again when the owner clicks Try again, and replaces the button with the outcome", async () => {
    const { slack, commands, item, escalation, order } = await escalated();

    await slack.receive(tryAgainClick(item.id, escalation()!.ts));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    expect(order().phase).toBe("Building");
    await vi.waitFor(() => expect(escalation()?.text).toContain("*Tried again* via Slack"));
    expect(escalation()?.blocks?.some((block) => block.type === "actions")).toBe(false);
  });
});
