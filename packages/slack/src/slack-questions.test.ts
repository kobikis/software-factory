import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700000000.000100" };
const TICKETS = [
  { key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember the theme.", roles: ["backend"], blockedBy: [] },
];

/** An Order started from Slack, building two Tickets side by side; the header toggle's Implementer asks a Question. */
async function questionAsked() {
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
  await ports.agentRunner.ask(
    "run-4",
    [{ question: "Follow the <OS> setting?", recommendedAnswer: "Yes." }, { question: "Animate the switch?" }],
    "One thing first.",
  );
  const item = foreman.inbox().find((candidate) => candidate.kind === "Question")!;
  const questionMessage = () => slack.messages().find((message) => message.text.includes("Answer the FRONTEND Implementer"));
  await vi.waitFor(() => expect(questionMessage()).toBeDefined());
  return { ports, foreman, commands, slack, item, questionMessage };
}

function answerClick(itemId: string, messageTs: string) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: THREAD.channel, is_ephemeral: false },
    channel: { id: THREAD.channel },
    message: { type: "message", ts: messageTs, thread_ts: THREAD.threadTs, text: "" },
    actions: [{ type: "button", action_id: "inbox_answer", block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

function answerSubmission(view: { callback_id: string; private_metadata: string }, answer: string) {
  return {
    type: "view_submission",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    view: { id: "V1", type: "modal", ...view, state: { values: { answer: { answer: { type: "plain_text_input", value: answer } } } } },
  };
}

describe("an agent's Question in the Order's Slack thread", () => {
  it("is posted in the thread with the questions, their recommended answers and an Answer button", async () => {
    const { questionMessage, item } = await questionAsked();

    expect(questionMessage()).toMatchObject({ ...THREAD, text: expect.stringMatching(/^\*Inbox:\* Answer the FRONTEND Implementer on Ticket #\d+: Header toggle/) });
    const detail = blocksText(questionMessage()!.blocks);
    expect(detail).toContain("One thing first.");
    expect(detail).toContain("*1.* Follow the &lt;OS&gt; setting?");
    expect(detail).toContain("_Recommended:_ Yes.");
    expect(detail).toContain("*2.* Animate the switch?");
    expect(questionMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      block_id: `inbox:${item.id}`,
      elements: [{ action_id: "inbox_answer", value: item.id, text: { text: "Answer" }, style: "primary" }],
    });
  });

  it("asks for the answer in a modal when the owner clicks Answer, then answers with it", async () => {
    const { slack, commands, ports, item, questionMessage } = await questionAsked();

    await slack.receive(answerClick(item.id, questionMessage()!.ts));
    const [modal] = slack.modals();
    expect(modal).toMatchObject({ triggerId: "trigger-1", view: { type: "modal", callback_id: "inbox_answer" } });

    await slack.receive(answerSubmission(modal!.view as never, "1 yes, 2 no"));

    expect(commands.at(-1)).toEqual({ type: "AnswerQuestion", itemId: item.id, text: "1 yes, 2 no", from: "slack" });
    expect(ports.agentRunner.replies).toEqual([{ runId: "run-4", reply: "1 yes, 2 no" }]);
    await vi.waitFor(() => expect(questionMessage()?.text).toContain("*Answered* via Slack: 1 yes, 2 no"));
    expect(questionMessage()?.blocks?.some((block) => block.type === "actions")).toBe(false);
  });

  it("resolves the Slack message when the Question is answered in the UI", async () => {
    const { foreman, item, questionMessage } = await questionAsked();

    await foreman.execute({ type: "AnswerQuestion", itemId: item.id, text: "Yes.", from: "ui" });

    await vi.waitFor(() => expect(questionMessage()?.text).toContain("*Answered* via UI: Yes."));
  });
});

describe("to-spec's seam check in the Order's Slack thread", () => {
  it("is posted with an Answer button, and the modal's answer resumes the to-spec Run", async () => {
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
    await ports.agentRunner.ask("run-2", [{ question: "Header or Settings?", recommendedAnswer: "The header." }]);
    const item = foreman.inbox().find((candidate) => candidate.kind === "SeamCheck")!;
    const seamMessage = () => slack.messages().find((message) => message.text.includes("seam check"));
    await vi.waitFor(() => expect(seamMessage()).toMatchObject({ ...THREAD }));
    expect(blocksText(seamMessage()!.blocks)).toContain("*1.* Header or Settings?");

    await slack.receive(answerClick(item.id, seamMessage()!.ts));
    await slack.receive(answerSubmission(slack.modals()[0]!.view as never, "The header."));

    expect(commands.at(-1)).toEqual({ type: "AnswerQuestion", itemId: item.id, text: "The header.", from: "slack" });
    expect(ports.agentRunner.replies).toEqual([{ runId: "run-2", reply: "The header." }]);
    await vi.waitFor(() => expect(seamMessage()?.text).toContain("*Answered* via Slack: The header."));
  });
});
