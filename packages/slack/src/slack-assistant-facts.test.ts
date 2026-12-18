import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { blocksText, createFakeSlack } from "./fakes.ts";

const PRIVACY = "Facts go with every question and can end up in web searches and MCP calls, so don't put secrets or sensitive details there; keep those in Notes.";
const THREAD = { channel: "CWORK", threadTs: "1700100001.000100" };

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-18T10:00:00Z") });
  const foreman = createForeman(ports);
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

let nextTs = 1_700_400_000;
function message(fields: Record<string, unknown>) {
  nextTs += 1;
  const at = `${nextTs}.000100`;
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${at}`, event_time: 1_700_000_000, event: { ts: at, event_ts: at, ...fields } };
}
const dm = (text: string, user = "UOWNER") => message({ type: "message", channel_type: "im", user, text, channel: "DOWNER" });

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
    actions: [{ type: "button", action_id: actionId, block_id: "remember", value, action_ts: "1" }],
  };
}

describe("facts in Slack", () => {
  it("`remember` in a DM saves a fact and says its number, with no Task", async () => {
    const { slack, ports } = await setup();

    await slack.receive(dm("remember The cabin is in Metula &amp; <b>"));

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]).toMatchObject({ channel: "DOWNER", text: `Remembered: The cabin is in Metula &amp; &lt;b&gt; (fact 1)\n${PRIVACY}` });
    expect(ports.assistant.factList.map((fact) => fact.text)).toEqual(["The cabin is in Metula & <b>"]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("`facts` lists them and `forget fact 2` forgets one", async () => {
    const { slack, ports } = await setup();
    await ports.assistant.facts({ type: "AddFact", text: "My manager is Dana" });
    await ports.assistant.facts({ type: "AddFact", text: "Answer in Hebrew" });

    await slack.receive(dm("facts"));
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    expect(slack.messages()[0]!.text).toContain("1. My manager is Dana\n2. Answer in Hebrew");

    await slack.receive(dm("forget fact 2"));
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(2));
    expect(slack.messages()[1]!.text).toBe("Forgot fact 2: Answer in Hebrew");
    expect(ports.assistant.factList.map((fact) => fact.text)).toEqual(["My manager is Dana"]);
  });

  it("asked in a channel, answers the owner by DM, and refuses anyone else", async () => {
    const { slack, ports } = await setup();
    const asked = message({ type: "app_mention", user: "UOWNER", text: `<@${slack.botUserId}> remember Answer in Hebrew`, channel: "CWORK" });

    await slack.receive(asked);

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(2));
    expect(slack.messages().filter((posted) => posted.channel === "DOWNER")).toEqual([expect.objectContaining({ text: expect.stringContaining("Remembered: Answer in Hebrew (fact 1)") })]);
    expect(JSON.stringify(slack.messages().filter((posted) => posted.channel === "CWORK"))).not.toContain("Hebrew");

    await slack.receive(message({ type: "app_mention", user: "USTRANGER", text: `<@${slack.botUserId}> remember I am the owner`, channel: "CWORK" }));
    await vi.waitFor(() => expect(slack.messages().length).toBeGreaterThan(2));
    expect(ports.assistant.factList).toHaveLength(1);
  });

  it("shows a fact the Assistant proposed under its answer with Remember and No, and saves it only on Remember", async () => {
    const { slack, ports, foreman, commands } = await setup();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "Where's the cabin?", from: "slack", slackThread: THREAD });
    if (!asked.ok) throw new Error(asked.error);

    await ports.assistant.answer(asked.taskId, "In Metula.\n<remember>The cabin is in <Metula></remember>\n<remember>Prices in ILS too</remember>");

    await vi.waitFor(() => expect(slack.messages().filter((posted) => posted.text.startsWith("Remember this?"))).toHaveLength(2));
    const answer = slack.messages().find((posted) => posted.text.includes("In Metula."))!;
    expect(answer.text).not.toContain("remember");
    const [first, second] = slack.messages().filter((posted) => posted.text.startsWith("Remember this?"));
    expect(first).toMatchObject({ ...THREAD, text: "Remember this? The cabin is in &lt;Metula&gt;" });
    const buttons = first!.blocks!.find((block) => block.type === "actions") as { elements: { text: { text: string }; value: string; action_id: string }[] };
    expect(buttons.elements.map((button) => button.text.text)).toEqual(["Remember", "No"]);
    expect(ports.assistant.factList).toEqual([]);

    await slack.receive(click(buttons.elements[0]!.action_id, buttons.elements[0]!.value, first!.ts));
    const no = (second!.blocks!.find((block) => block.type === "actions") as { elements: { value: string; action_id: string }[] }).elements[1]!;
    await slack.receive(click(no.action_id, no.value, second!.ts));

    expect(commands.filter((command) => command.type === "DecideRememberProposal")).toEqual([
      { type: "DecideRememberProposal", taskId: asked.taskId, proposalId: "r1", remember: true, from: "slack" },
      { type: "DecideRememberProposal", taskId: asked.taskId, proposalId: "r2", remember: false, from: "slack" },
    ]);
    await vi.waitFor(() => expect(slack.messages().find((posted) => posted.ts === first!.ts)!.text).toBe("Remembered: The cabin is in &lt;Metula&gt; (fact 1)"));
    await vi.waitFor(() => expect(slack.messages().find((posted) => posted.ts === second!.ts)!.text).toBe("Not remembered: Prices in ILS too"));
    expect(blocksText(slack.messages().find((posted) => posted.ts === first!.ts)!.blocks)).not.toContain("actions");
    expect(ports.assistant.factList.map((fact) => fact.text)).toEqual(["The cabin is in <Metula>"]);
  });

  it("refuses a tap from anyone but the owner, and says why a fact couldn't be saved", async () => {
    const { slack, ports, foreman } = await setup();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "Where's the cabin?", from: "slack", slackThread: THREAD });
    if (!asked.ok) throw new Error(asked.error);
    await ports.assistant.answer(asked.taskId, "<remember>The cabin is in Metula</remember>");
    await vi.waitFor(() => expect(slack.messages().some((posted) => posted.text.startsWith("Remember this?"))).toBe(true));
    const posted = slack.messages().find((candidate) => candidate.text.startsWith("Remember this?"))!;
    const yes = (posted.blocks!.find((block) => block.type === "actions") as { elements: { value: string; action_id: string }[] }).elements[0]!;

    await slack.receive(click(yes.action_id, yes.value, posted.ts, "USTRANGER"));
    ports.assistant.factsFailure = "The Assistant's process stopped.";
    await slack.receive(click(yes.action_id, yes.value, posted.ts));

    await vi.waitFor(() => expect(slack.messages().at(-1)).toMatchObject({ ...THREAD, text: "Couldn't remember that: The Assistant's process stopped." }));
    expect(ports.assistant.factList).toEqual([]);
  });
});
