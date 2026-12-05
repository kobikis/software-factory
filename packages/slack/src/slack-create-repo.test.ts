import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };
const MISSING = "kobikis/demo-factory";

/** An Order started from Slack on a GitHub repo that doesn't exist yet. */
async function orderOnMissingRepo() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.repoHost.removeRepo(MISSING);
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
      text: `<@${slack.botUserId}> Build a demo landing page repo:${MISSING}`,
      ts: THREAD.threadTs,
      event_ts: THREAD.threadTs,
      channel: THREAD.channel,
    },
  });
  const item = foreman.inbox().find((candidate) => candidate.kind === "CreateRepo")!;
  const itemMessage = () => slack.messages().find((message) => message.text.includes("doesn't exist on GitHub. Create it"));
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

describe("a missing GitHub repo, in the Order's Slack thread", () => {
  it("is posted in the thread with Create and Cancel buttons", async () => {
    const { item, itemMessage } = await orderOnMissingRepo();

    expect(itemMessage()).toMatchObject({
      ...THREAD,
      text: expect.stringContaining(`*Inbox:* ${MISSING} doesn't exist on GitHub. Create it as a private repo?`),
    });
    expect(itemMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      block_id: `inbox:${item.id}`,
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Create" } },
        { action_id: "inbox_reject", value: item.id, text: { text: "Cancel" } },
      ],
    });
  });

  it("creates the repo when the owner clicks Create, and resolves the message in place", async () => {
    const { slack, ports, item, itemMessage } = await orderOnMissingRepo();

    await slack.receive(click("inbox_approve", item.id, itemMessage()!.ts));

    expect(ports.repoHost.createdRepos).toEqual([{ targetRepo: MISSING, description: "Build a demo landing page" }]);
    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Created* via Slack."));
  });

  it("abandons the Order straight away when the owner clicks Cancel", async () => {
    const { slack, foreman, ports, item, itemMessage } = await orderOnMissingRepo();

    await slack.receive(click("inbox_reject", item.id, itemMessage()!.ts));

    expect(slack.modals()).toEqual([]);
    expect(foreman.orders()[0]!.phase).toBe("Abandoned");
    expect(ports.repoHost.createdRepos).toEqual([]);
    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Cancelled* via Slack."));
  });
});
