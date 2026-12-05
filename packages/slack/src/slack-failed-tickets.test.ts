import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];
const MINUTE = 60_000;

/** An Order started from Slack whose one Ticket failed all 3 attempts. */
async function ticketFailedThrice() {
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
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode toggle\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TICKETS) + "\n```");
  await ports.agentRunner.fail("run-4", "Broke the <build>.");
  await ports.clock.advance(MINUTE);
  await ports.agentRunner.fail("run-5", "Tests would not pass.");
  await ports.clock.advance(2 * MINUTE);
  await ports.agentRunner.fail("run-6", "Ran out of ideas.");
  const item = foreman.inbox().find((candidate) => candidate.kind === "FailedTicket")!;
  const failedMessage = () => slack.messages().find((message) => message.text.includes("Retry or take over Ticket"));
  await vi.waitFor(() => expect(failedMessage()).toBeDefined());
  return { ports, foreman, commands, slack, item, failedMessage };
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

describe("a Ticket that failed every attempt, in the Order's Slack thread", () => {
  it("is posted in the thread with each failed attempt and Retry and Take over buttons", async () => {
    const { failedMessage, item } = await ticketFailedThrice();

    expect(failedMessage()).toMatchObject({
      ...THREAD,
      text: expect.stringMatching(/^\*Inbox:\* Retry or take over Ticket #\d+: Header toggle \(failed 3 times\)/),
    });
    const detail = JSON.stringify(failedMessage()!.blocks);
    expect(detail).toContain("*Attempt 1:* Broke the &lt;build&gt;.");
    expect(detail).toContain("*Attempt 2:* Tests would not pass.");
    expect(detail).toContain("*Attempt 3:* Ran out of ideas.");
    expect(failedMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      block_id: `inbox:${item.id}`,
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Retry" }, style: "primary" },
        { action_id: "inbox_reject", value: item.id, text: { text: "Take over" }, style: "danger" },
      ],
    });
  });

  it("retries the Ticket when the owner clicks Retry, and resolves the message in place", async () => {
    const { slack, commands, ports, item, failedMessage } = await ticketFailedThrice();

    await slack.receive(click("inbox_approve", item.id, failedMessage()!.ts));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    expect(ports.agentRunner.runs.at(-1)!.request.ticketId).toBe(item.ticketId);
    expect(ports.agentRunner.runs).toHaveLength(7);
    await vi.waitFor(() => expect(failedMessage()?.text).toContain("*Retried* via Slack."));
  });

  it("asks for an optional note when the owner clicks Take over, then leaves the Ticket to them", async () => {
    const { slack, commands, ports, item, failedMessage } = await ticketFailedThrice();

    await slack.receive(click("inbox_reject", item.id, failedMessage()!.ts));
    const [modal] = slack.modals();
    expect(modal).toMatchObject({
      view: {
        callback_id: "inbox_reject",
        title: { text: "Take over" },
        blocks: [{ optional: true, label: { text: "A note for the Ticket (optional)" } }],
      },
    });
    const view = modal!.view as { callback_id: string; private_metadata: string };
    await slack.receive({
      type: "view_submission",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      view: { id: "V1", type: "modal", ...view, state: { values: { comment: { comment: { type: "plain_text_input", value: null } } } } },
    });

    expect(commands.at(-1)).toMatchObject({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "slack" });
    expect(ports.agentRunner.runs).toHaveLength(6);
    await vi.waitFor(() => expect(failedMessage()?.text).toContain("*Taken over* via Slack."));
  });
});
