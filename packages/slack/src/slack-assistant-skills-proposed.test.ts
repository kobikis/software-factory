import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { blocksText, createFakeSlack } from "./fakes.ts";

const THREAD = { channel: "CWORK", threadTs: "1700100001.000100" };
const DRAFT = ["---", "name: flight-check", "description: Checks TLV–BKK fares for June.", "---", "Look up the fares & list the three cheapest."].join("\n");

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman = createForeman(ports, { timeZone: "UTC" });
  await foreman.ready();
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const slack = createFakeSlack({ foreman: recording, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  return { ports, foreman, commands, slack };
}

let nextTs = 1_700_500_000;
function message(fields: Record<string, unknown>) {
  nextTs += 1;
  const at = `${nextTs}.000100`;
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${at}`, event_time: 1_700_000_000, event: { ts: at, event_ts: at, ...fields } };
}
const mention = (text: string, user = "UOWNER", threadTs: string | undefined = THREAD.threadTs) =>
  message({ type: "app_mention", user, text: `<@UFACTORY> ${text}`, channel: THREAD.channel, ...(threadTs !== undefined && { thread_ts: threadTs }) });

function click(actionId: string, value: string, messageTs: string, user = "UOWNER") {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: user },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: THREAD.channel, is_ephemeral: false },
    channel: { id: THREAD.channel },
    message: { type: "message", ts: messageTs, thread_ts: THREAD.threadTs, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: "skill-offer", value, action_ts: "1" }],
  };
}

type Buttons = { elements: { text: { text: string }; value: string; action_id: string }[] };

describe("proposed Skills in Slack", () => {
  it("`save as skill` in a Task's thread drafts a Skill from that thread's latest answer", async () => {
    const { slack, ports, foreman, commands } = await setup();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "Fares to BKK?", from: "slack", slackThread: THREAD });
    if (!asked.ok) throw new Error(asked.error);
    await ports.assistant.answer(asked.taskId, "Cheapest: $612.");

    await slack.receive(mention("save as skill Flight Check"));

    await vi.waitFor(() => expect(commands.filter((command) => command.type === "SaveAsSkill")).toHaveLength(1));
    expect(commands.find((command) => command.type === "SaveAsSkill")).toEqual({ type: "SaveAsSkill", taskId: asked.taskId, name: "flight-check", from: "slack", slackThread: THREAD });
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(2));
    expect(ports.assistant.tasks[1]!.text).toContain('Answer: "Cheapest: $612."');
  });

  it("`save as skill` under a scheduled run's answer posted on its own in the DM saves that run's answer", async () => {
    const { slack, ports, foreman, commands } = await setup();
    expect((await foreman.execute({ type: "CreateSchedule", text: "Daily fares", rule: { kind: "daily", time: "08:00" }, from: "ui", sendTo: "slack" })).ok).toBe(true);
    await ports.clock.advance(4 * 3_600_000);
    const run = ports.assistant.tasks[0]!;
    await ports.assistant.answer(run.taskId, "Cheapest: $612.");
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const posted = slack.messages()[0]!;
    const dm = message({ type: "message", channel_type: "im", user: "UOWNER", text: "save as skill", channel: posted.channel, thread_ts: posted.ts });

    await slack.receive(dm);

    await vi.waitFor(() => expect(commands.filter((command) => command.type === "SaveAsSkill")).toEqual([{ type: "SaveAsSkill", taskId: run.taskId, from: "slack", slackThread: { channel: posted.channel, threadTs: posted.ts } }]));
  });

  it("says plainly when there's no answer to save there, and refuses anyone but the owner", async () => {
    const { slack, ports, commands } = await setup();

    await slack.receive(mention("save as skill"));
    await vi.waitFor(() => expect(slack.messages().at(-1)).toMatchObject({ ...THREAD, text: expect.stringContaining("no answer of the Assistant's here to save") }));

    await slack.receive(mention("save as skill", "USTRANGER"));
    await vi.waitFor(() => expect(slack.messages().length).toBeGreaterThan(1));
    expect(commands.filter((command) => command.type === "SaveAsSkill")).toEqual([]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("posts the Proposed Assistant Skill in the thread with the whole file as text, and Approve adds it", async () => {
    const { slack, ports, foreman } = await setup();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "Fares to BKK?", from: "slack", slackThread: THREAD });
    if (!asked.ok) throw new Error(asked.error);
    await ports.assistant.answer(asked.taskId, "Cheapest: $612.");
    const saved = await foreman.execute({ type: "SaveAsSkill", taskId: asked.taskId, from: "slack", slackThread: THREAD });
    if (!saved.ok) throw new Error(saved.error);

    await ports.assistant.answer(saved.taskId, `Here it is.\n<skill>\n${DRAFT}\n</skill>`);

    await vi.waitFor(() => expect(slack.messages().some((posted) => posted.text.includes("Proposed Assistant Skill: flight-check"))).toBe(true));
    const item = slack.messages().find((posted) => posted.text.includes("Proposed Assistant Skill: flight-check"))!;
    expect(item).toMatchObject(THREAD);
    expect(blocksText(item.blocks)).toContain("Look up the fares &amp; list the three cheapest.");
    expect(blocksText(item.blocks)).toContain("name: flight-check");
    const answer = slack.messages().find((posted) => posted.text.includes("Here it is."))!;
    expect(answer.text).toContain("Drafted the Skill flight-check. It waits for your approval in the Inbox.");
    expect(answer.text).not.toContain("three cheapest");

    const approve = (item.blocks!.find((block) => block.type === "actions") as Buttons).elements[0]!;
    await slack.receive(click(approve.action_id, approve.value, item.ts));

    await vi.waitFor(async () => expect((await foreman.skills.list()).assistant.map((skill) => [skill.name, skill.enabled])).toEqual([["flight-check", true]]));
  });

  it("offers a schedule's suggestion under its 5th answer, with Draft it and No", async () => {
    const { slack, ports, foreman, commands } = await setup();
    const made = await foreman.execute({ type: "ScheduleFromChat", words: "every day at 6 check TLV–BKK fares", from: "slack", slackThread: THREAD });
    if (!made.ok) throw new Error(made.error);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox().find((item) => item.kind === "Schedule")!.id, decision: "approve", from: "slack" });
    for (let run = 0; run < 5; run++) {
      await ports.clock.advance(24 * 3_600_000);
      await ports.assistant.answer(ports.assistant.tasks.at(-1)!.taskId, "Cheapest: $612.");
    }

    await vi.waitFor(() => expect(slack.messages().some((posted) => posted.text === "Save this schedule's request as a Skill?")).toBe(true));
    const offer = slack.messages().find((posted) => posted.text === "Save this schedule's request as a Skill?")!;
    expect(offer).toMatchObject(THREAD);
    const buttons = (offer.blocks!.find((block) => block.type === "actions") as Buttons).elements;
    expect(buttons.map((button) => button.text.text)).toEqual(["Draft it", "No"]);

    await slack.receive(click(buttons[1]!.action_id, buttons[1]!.value, offer.ts));

    expect(commands.filter((command) => command.type === "DecideSkillOffer")).toEqual([
      { type: "DecideSkillOffer", taskId: ports.assistant.tasks.at(-1)!.taskId, accept: false, from: "slack" },
    ]);
    await vi.waitFor(() => expect(slack.messages().find((posted) => posted.ts === offer.ts)!.text).toBe("Not saving schedule #1's request as a Skill."));
  });
});
