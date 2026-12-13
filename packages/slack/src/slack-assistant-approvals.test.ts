import { createForeman, type Foreman, type ForemanCommand, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700100001.000100" };

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const slack = createFakeSlack({ foreman: recording, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  const asked = await foreman.execute({ type: "StartAssistantTask", text: "Anything urgent in my email?", from: "slack", slackThread: THREAD });
  if (!asked.ok) throw new Error(asked.error);
  const item = <K extends InboxItem["kind"]>(kind: K) => foreman.inbox().find((candidate) => candidate.kind === kind) as Extract<InboxItem, { kind: K }>;
  const messageAbout = (_itemId: string) =>
    // Each test opens one item; its message keeps the headline once resolved.
    slack.messages().find((message) => message.text.startsWith("*Inbox:*"));
  return { ports, foreman, commands, slack, taskId: asked.taskId, item, messageAbout };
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

describe("Assistant actions in Slack", () => {
  it("are posted in the Task's thread, with what the Assistant would do and Approve and Reject buttons", async () => {
    const { ports, taskId, item, messageAbout } = await setup();

    await ports.assistant.proposeAction(taskId, "a1", { kind: "send", target: "dana@example.com", summary: "Reply to Dana", body: "Friday <10> works." });

    await vi.waitFor(() => expect(messageAbout(item("AssistantAction").id)).toBeDefined());
    const message = messageAbout(item("AssistantAction").id)!;
    expect(message).toMatchObject({ ...THREAD, text: expect.stringContaining("*Inbox:* Approve the Assistant's action: Reply to Dana") });
    const blocks = JSON.stringify(message.blocks);
    expect(blocks).toContain("dana@example.com");
    expect(blocks).toContain("Friday &lt;10&gt; works.");
    const buttons = message.blocks!.find((block) => block.type === "actions") as { elements: { text: { text: string } }[] };
    expect(buttons.elements.map((button) => button.text.text)).toEqual(["Approve", "Reject"]);
  });

  it("are approved with a click, and the thread hears what came of it", async () => {
    const { ports, slack, commands, taskId, item, messageAbout } = await setup();
    await ports.assistant.proposeAction(taskId, "a1", { kind: "send", target: "dana@example.com", summary: "Reply to Dana", body: "Hi" });
    const itemId = item("AssistantAction").id;
    await vi.waitFor(() => expect(messageAbout(itemId)).toBeDefined());

    await slack.receive(click("inbox_approve", itemId, messageAbout(itemId)!.ts));
    await ports.assistant.settleAction("a1", { performed: true, detail: "Sent to dana@example.com." });

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId, decision: "approve", from: "slack" });
    await vi.waitFor(() => expect(messageAbout(itemId)!.text).toContain("*Approved* via Slack."));
    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({ ...THREAD, text: "*Assistant:* Done: Reply to Dana. Sent to dana@example.com." }),
    );
  });

  it("are rejected straight away, with no comment asked for", async () => {
    const { ports, slack, commands, taskId, item, messageAbout } = await setup();
    await ports.assistant.proposeAction(taskId, "a1", { kind: "send", target: "dana@example.com", summary: "Reply to Dana", body: "Hi" });
    const itemId = item("AssistantAction").id;
    await vi.waitFor(() => expect(messageAbout(itemId)).toBeDefined());

    await slack.receive(click("inbox_reject", itemId, messageAbout(itemId)!.ts));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId, decision: "reject", from: "slack" });
    expect(slack.modals()).toEqual([]);
    await vi.waitFor(() => expect(messageAbout(itemId)!.text).toContain("*Rejected* via Slack."));
  });
});

describe("Order suggestions in Slack", () => {
  const SUGGESTION = { request: "Fix the CSV export crash", targetRepo: "kobikis/example-app", reason: "A customer emailed." };

  it("are posted with the suggested request, its Target Repo and why, and Start Order, Rewrite and Dismiss buttons", async () => {
    const { ports, taskId, item, messageAbout } = await setup();

    await ports.assistant.suggestOrder(taskId, "s1", SUGGESTION);

    await vi.waitFor(() => expect(messageAbout(item("OrderSuggestion").id)).toBeDefined());
    const message = messageAbout(item("OrderSuggestion").id)!;
    expect(message.text).toContain("*Inbox:* The Assistant suggests an Order: Fix the CSV export crash");
    const blocks = JSON.stringify(message.blocks);
    expect(blocks).toContain("kobikis/example-app");
    expect(blocks).toContain("A customer emailed.");
    const buttons = message.blocks!.find((block) => block.type === "actions") as { elements: { text: { text: string } }[] };
    expect(buttons.elements.map((button) => button.text.text)).toEqual(["Start Order", "Rewrite…", "Dismiss"]);
  });

  it("start the Order as suggested with Start Order", async () => {
    const { ports, foreman, slack, taskId, item, messageAbout } = await setup();
    await ports.assistant.suggestOrder(taskId, "s1", SUGGESTION);
    const itemId = item("OrderSuggestion").id;
    await vi.waitFor(() => expect(messageAbout(itemId)).toBeDefined());

    await slack.receive(click("inbox_approve", itemId, messageAbout(itemId)!.ts));

    expect(foreman.orders()).toEqual([expect.objectContaining({ request: "Fix the CSV export crash", targetRepo: "kobikis/example-app" })]);
    await vi.waitFor(() => expect(messageAbout(itemId)!.text).toContain("*Order started* via Slack."));
  });

  it("open a modal holding the suggestion for the owner to rewrite, and start the Order with their text", async () => {
    const { ports, foreman, slack, commands, taskId, item, messageAbout } = await setup();
    await ports.assistant.suggestOrder(taskId, "s1", SUGGESTION);
    const itemId = item("OrderSuggestion").id;
    await vi.waitFor(() => expect(messageAbout(itemId)).toBeDefined());

    await slack.receive(click("inbox_rewrite", itemId, messageAbout(itemId)!.ts));

    const { view } = slack.modals().at(-1)!;
    expect(view).toMatchObject({ callback_id: "inbox_rewrite", submit: { text: "Start Order" } });
    expect(JSON.stringify(view.blocks)).toContain('"initial_value":"Fix the CSV export crash"');
    expect(JSON.stringify(view.blocks)).toContain('"initial_value":"kobikis/example-app"');

    await slack.receive({
      type: "view_submission",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      view: {
        id: "V1",
        ...view,
        state: {
          values: {
            request: { request: { type: "plain_text_input", value: "Export an empty CSV with only the header row" } },
            target_repo: { target_repo: { type: "plain_text_input", value: "kobikis/exporter" } },
          },
        },
      },
    });

    expect(commands.find((command) => command.type === "ResolveInboxItem")).toEqual({
      type: "ResolveInboxItem",
      itemId,
      decision: "approve",
      request: "Export an empty CSV with only the header row",
      targetRepo: "kobikis/exporter",
      from: "slack",
    });
    expect(foreman.orders()).toEqual([
      expect.objectContaining({ request: "Export an empty CSV with only the header row", targetRepo: "kobikis/exporter" }),
    ]);
  });

  it("are dismissed straight away with Dismiss", async () => {
    const { ports, foreman, slack, taskId, item, messageAbout } = await setup();
    await ports.assistant.suggestOrder(taskId, "s1", SUGGESTION);
    const itemId = item("OrderSuggestion").id;
    await vi.waitFor(() => expect(messageAbout(itemId)).toBeDefined());

    await slack.receive(click("inbox_reject", itemId, messageAbout(itemId)!.ts));

    expect(foreman.orders()).toEqual([]);
    await vi.waitFor(() => expect(messageAbout(itemId)!.text).toContain("*Dismissed* via Slack."));
  });

  it("name every Target Repo of a multi-repo suggestion, and a rewrite can list several, separated by commas", async () => {
    const { ports, foreman, slack, commands, taskId, item, messageAbout } = await setup();
    const repos = ["kobikis/turncall-builder-api", "kobikis/turncall-builder-web"] as const;
    await ports.assistant.suggestOrder(taskId, "s1", { ...SUGGESTION, targetRepo: repos[0], targetRepos: repos });
    const itemId = item("OrderSuggestion").id;
    await vi.waitFor(() => expect(messageAbout(itemId)).toBeDefined());
    expect(JSON.stringify(messageAbout(itemId)!.blocks)).toContain("*Target Repos:* `kobikis/turncall-builder-api`, `kobikis/turncall-builder-web`");

    await slack.receive(click("inbox_rewrite", itemId, messageAbout(itemId)!.ts));
    const { view } = slack.modals().at(-1)!;
    expect(JSON.stringify(view.blocks)).toContain('"initial_value":"kobikis/turncall-builder-api, kobikis/turncall-builder-web"');
    await slack.receive({
      type: "view_submission",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      view: {
        id: "V1",
        ...view,
        state: {
          values: {
            request: { request: { type: "plain_text_input", value: "Add a CSV export" } },
            target_repo: { target_repo: { type: "plain_text_input", value: "kobikis/api, kobikis/web" } },
          },
        },
      },
    });

    expect(commands.find((command) => command.type === "ResolveInboxItem")).toMatchObject({ request: "Add a CSV export", targetRepos: ["kobikis/api", "kobikis/web"] });
    expect(commands.find((command) => command.type === "ResolveInboxItem")).not.toHaveProperty("targetRepo");
    expect(foreman.orders()).toEqual([expect.objectContaining({ targetRepos: ["kobikis/api", "kobikis/web"] })]);
  });
});
